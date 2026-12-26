'use strict';
// 参照の保護は録画単位で働き、他の録画の削除・tmp からの移動・起動時の復旧を止めないことを確認する。
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter, once } = require('node:events');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const DB = require('better-sqlite3');
const {
    RecordingFileReferences,
    recordingFileReferences,
} = require('../../dist/model/operator/storage/RecordingFileReferences');
const { RecordingReferenceJournal } = require('../../dist/model/operator/storage/RecordingReferenceJournal');
const { runReferenceMaintenance } = require('../../dist/RecordingReferenceMaintenance');
const registry = require('../../dist/util/ChildProcessRegistry');
const IPCServer = require('../../dist/model/ipc/IPCServer').default;

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-reference-scope-'));
const journalFile = path.join(directory, 'recording-reference-journal.db');
test.after(() => fs.rmSync(directory, { recursive: true, force: true }));
recordingFileReferences.initializeJournal(new RecordingReferenceJournal(journalFile));
const rows = () => {
    const db = new DB(journalFile, { readonly: true });
    try {
        return db.prepare('SELECT scope FROM recording_reference_v1 ORDER BY scope').all().map(r => r.scope);
    } finally {
        db.close();
    }
};
const server = () => new IPCServer(...Array.from({ length: 17 }, () => ({})));
const serviceThatAcquires = (scopeArgs, status) =>
    spawn(
        process.execPath,
        [
            '-e',
            `process.send({id:1,model:'recordingFileReference',func:'acquire',args:{token:process.argv[1]}});
             process.once('message',m=>process.exit(m.result?${status}:2));`,
            randomUUID(),
            ...scopeArgs,
        ],
        { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
    );

test('録画IDの無い参照は録画単位の削除を止めず、全体cleanupだけを止める', () => {
    const r = new RecordingFileReferences(),
        owner = {};
    assert.equal(r.acquire(owner, randomUUID()), true);
    const one = r.tryExclusive(10);
    assert.ok(one, '他の録画の削除ができる');
    assert.equal(r.acquire(owner, randomUUID()), true, '録画単位の削除中も所属不明の参照を取れる');
    one();
    assert.equal(r.tryExclusive(), null);
    r.retireServiceOwner(owner);
    const global = r.tryExclusive();
    assert.ok(global, '所属不明の保留は cleanup を止め続けない');
    global();
});

test('異常終了で残った保留は自動処理だけを止め、利用者の削除は通す', () => {
    const r = new RecordingFileReferences(),
        owner = {};
    assert.equal(r.acquire(owner, randomUUID(), 10), true);
    assert.equal(r.tryExclusive(10, { userRequest: true }), null, '生きている参照は利用者の削除も止める');
    r.retireServiceOwner(owner);
    assert.equal(r.tryExclusive(10), null);
    const manual = r.tryExclusive(10, { userRequest: true });
    assert.ok(manual);
    manual();
    const other = r.tryExclusive(11);
    assert.ok(other);
    other();
});

test('外部コマンドの参照は自動処理を止め、コマンドからの削除要求は通す', () => {
    const r = new RecordingFileReferences(),
        owner = {};
    assert.equal(r.acquire(owner, randomUUID(), 10, { advisory: true }), true);
    assert.equal(r.tryExclusive(10), null);
    const release = r.tryExclusive(10, { userRequest: true });
    assert.ok(release);
    release();
});

test('Service の正常終了では参照を解放し、台帳にも残さない', async () => {
    const service = serviceThatAcquires([], 0);
    server().register(service);
    const [status] = await once(service, 'exit');
    assert.equal(status, 0);
    assert.deepEqual(rows(), []);
    assert.deepEqual(recordingFileReferences.retiredStatus(), { all: false, recordedIds: [] });
});

test('Operator が自分で子プロセスを止めるときは、先に参照を解放する', async () => {
    const child = new EventEmitter();
    child.connected = true;
    child.send = () => {};
    server().register(child);
    child.emit('message', { id: 1, model: 'recordingFileReference', func: 'acquire', args: { token: randomUUID() } });
    assert.equal(rows().length, 1);
    registry.killAllChildProcesses();
    assert.deepEqual(rows(), []);
    child.emit('exit', null, 'SIGTERM');
    assert.deepEqual(recordingFileReferences.retiredStatus(), { all: false, recordedIds: [] });
});

test('起動識別子の無い OS でも、Operator 停止中の明示操作で台帳を解除できる', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-reference-force-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const journal = new RecordingReferenceJournal(path.join(dir, 'recording-reference-journal.db'));
    journal.grant('owner', 'first', 22);
    journal.grant('owner', 'second', null);
    journal.close();
    const review = runReferenceMaintenance(dir, ['--force-review'], undefined).review;
    assert.equal(review.eligible, 2);
    assert.deepEqual(review.recordedIds, [22]);
    assert.throws(() => runReferenceMaintenance(dir, ['--force-resolve', review.digest], undefined), /Use --/);
    assert.throws(
        () =>
            runReferenceMaintenance(
                dir,
                ['--force-resolve', 'f'.repeat(64), '--confirm-operator-and-all-resources-stopped'],
                undefined,
            ),
        /ReviewChanged/,
    );
    assert.deepEqual(
        runReferenceMaintenance(
            dir,
            ['--force-resolve', review.digest, '--confirm-operator-and-all-resources-stopped'],
            undefined,
        ),
        { action: 'resolve', removed: 2 },
    );
    assert.equal(runReferenceMaintenance(dir, ['--force-review'], undefined).review.eligible, 0);
});

test('録画中の番組を視聴していても tmp からの移動は失敗しない', async () => {
    const RecordingUtilModel = require('../../dist/model/operator/recording/RecordingUtilModel').default;
    const model = Object.create(RecordingUtilModel.prototype);
    const row = { id: 7, recordedId: 30, parentDirectoryName: 'tmp', filePath: 'original.ts' };
    model.videoFileDB = { findId: async () => row };
    const viewer = {},
        token = randomUUID();
    let during;
    model.movingFromTmpInner = async () => {
        during = recordingFileReferences.tryExclusive(30, { userRequest: true });
        return '/new.ts';
    };
    assert.equal(recordingFileReferences.acquire(viewer, token, 30), true);
    try {
        assert.equal(await model.movingFromTmp({}, 7), '/new.ts');
        assert.equal(during, null, '移動中の録画は削除できない');
    } finally {
        recordingFileReferences.releaseOwner(viewer);
    }
});
