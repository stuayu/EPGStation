'use strict';
// 自動削除を実 SQLite と実ファイルで通し、1 回の確認で 1 件だけ削除することと、
// 使用中の録画だけを飛ばすことを確認する。
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const RecordedDB = require('../../dist/model/db/RecordedDB').default;
const RecordedManageModel = require('../../dist/model/operator/recorded/RecordedManageModel').default;
const StorageManageModel = require('../../dist/model/operator/storage/StorageManageModel').default;
const { recordingFileReferences } = require('../../dist/model/operator/storage/RecordingFileReferences');

const MB = 1024 * 1024;
const log = { system: { info() {}, warn() {}, error() {}, fatal() {} } };

async function fixture(t, options = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-auto-delete-'));
    const dirs = { A: path.join(root, 'A'), B: path.join(root, 'B') };
    for (const dir of Object.values(dirs)) fs.mkdirSync(dir);
    const ds = await new DataSource({
        type: 'better-sqlite3',
        database: path.join(root, 'app.db'),
        synchronize: true,
        entities: [path.join(__dirname, '../../dist/db/entities/**/*.js')],
    }).initialize();
    t.after(async () => {
        await ds.destroy();
        fs.rmSync(root, { recursive: true, force: true });
    });
    const recordedDB = new RecordedDB({ getConnection: async () => ds }, { run: fn => fn() }, {}, {}, { getLogger: () => log });
    const videos = ds.getRepository('VideoFile');
    const fileOf = v => path.join(dirs[v.parentDirectoryName], v.filePath);
    const add = async (id, opts = {}, parents = ['A']) => {
        await ds.getRepository('Recorded').save({
            id, reserveId: id, ruleId: null, programId: null, channelId: 1, isProtected: false, isRecording: false,
            startAt: (100 - id) * 1000, endAt: (100 - id) * 1000 + 1000, duration: 1000, name: 't', halfWidthName: 't',
            recordingStatus: 'completed', ...opts,
        });
        for (const [index, parent] of parents.entries()) {
            const video = { recordedId: id, parentDirectoryName: parent, filePath: `${id}-${index}.ts`, type: 'ts', name: 'TS', size: 188, isExternalFile: false };
            await videos.save(video);
            fs.writeFileSync(fileOf(video), 'x');
        }
    };
    const config = { recording: {}, thumbnail: root, dropLog: root, recorded: [] };
    const manage = Object.create(RecordedManageModel.prototype);
    Object.assign(manage, {
        log, recordedDB, config, configuration: { getConfig: () => config }, mutationInProgress: false,
        videoFileDB: { findId: id => videos.findOneBy({ id }), findAll: () => videos.find(), deleteOnce: id => videos.delete(id) },
        videoUtil: {
            getFullFilePathFromId: async id => fileOf(await videos.findOneBy({ id })),
            getFullFilePathFromVideoFile: fileOf,
        },
        recordedEvent: { emitDeleteRecorded() {} },
        recordingManageModel: { hasReserve: () => false },
    });
    const activity = { updatedAt: Date.now(), encodeRunningCount: 1, encodeWaitingCount: 1, liveStreamCount: 1, recordedStreamCount: 1, encodeRecordedIds: options.encoding ?? [] };
    const storage = new StorageManageModel(
        { getLogger: () => log }, { getConfig: () => config }, manage, recordedDB, { dispatch: async () => {} },
        { getPowerActivity: () => activity }, { findByStates: options.transfers ?? (async () => []) },
    );
    const count = () => fs.readdirSync(dirs.A).length;
    // A の空きは、残っているファイル 1 個につき 10MB 減る
    storage.getFreeSize = async () => (100 - count() * 10) * MB;
    const remaining = async () => (await ds.getRepository('Recorded').find({ order: { id: 'ASC' } })).map(r => r.id);
    const run = threshold => storage.check([{ name: 'A', path: dirs.A, limitThreshold: threshold, action: 'remove', ...options.dir }]);
    return { add, run, remaining, ds, storage };
}

test('他の録画が録画中・視聴中・エンコード中でも、確認のたびに ID 順で 1 件ずつ削除する', async t => {
    const h = await fixture(t);
    await h.add(1, { isRecording: true });
    for (const id of [2, 3, 4, 5]) await h.add(id);
    const viewer = {};
    assert.equal(recordingFileReferences.acquire(viewer, randomUUID(), 1), true);
    try {
        await h.run(75);
        assert.deepEqual(await h.remaining(), [1, 3, 4, 5]);
        await h.run(75);
        await h.run(75);
    } finally {
        recordingFileReferences.releaseOwner(viewer);
    }
    assert.deepEqual(await h.remaining(), [1, 5]);
});

test('使用中・エンコード待ち・転送中・保全中・保護の録画だけを飛ばす', async t => {
    const h = await fixture(t, { encoding: [3], transfers: async () => [{ recordedId: 4 }] });
    await h.add(1, { isProtected: true });
    await h.add(2);
    await h.add(3);
    await h.add(4);
    await h.add(5, { endReason: 'storage-segmented' });
    await h.add(6);
    await h.ds.getRepository('AutoEncodeOutbox').insert({ recordedId: 6, state: 'pending', owner: null, ledger: null, delivery: randomUUID(), digest: '0'.repeat(64), payload: '{}' });
    await h.add(7);
    const viewer = {};
    assert.equal(recordingFileReferences.acquire(viewer, randomUUID(), 2), true);
    try {
        await h.run(1000);
        await h.run(1000);
    } finally {
        recordingFileReferences.releaseOwner(viewer);
    }
    assert.deepEqual(await h.remaining(), [1, 2, 3, 4, 5, 6]);
});

test('部分録画と、別の保存先にまたがる録画も候補にする', async t => {
    const h = await fixture(t);
    await h.add(1, { recordingStatus: 'partial' });
    await h.add(2, {}, ['B']);
    await h.add(3, {}, ['A', 'B']);
    await h.add(4);
    for (const rest of [[2, 3, 4], [3, 4], [4]]) {
        await h.run(85);
        assert.deepEqual(await h.remaining(), rest);
    }
});

test('削除しても空きが増えない保存先があっても、1 回の確認で消すのは 1 件だけ', async t => {
    const h = await fixture(t);
    await h.add(1);
    for (const id of [2, 3, 4]) await h.add(id, {}, ['B']);
    h.storage.getFreeSize = async () => 0;
    await h.run(1000);
    assert.deepEqual(await h.remaining(), [2, 3, 4]);
});

test('転送ジョブの照会に失敗しても削除は止めない', async t => {
    const h = await fixture(t, { transfers: async () => { throw Error('DB'); } });
    await h.add(1);
    await h.add(2);
    await h.run(85);
    assert.deepEqual(await h.remaining(), [2]);
});

test('limitCmd は他の録画中でも毎回実行する', async t => {
    const marker = path.join(os.tmpdir(), `epg-limit-${randomUUID()}`);
    t.after(() => fs.rmSync(marker, { force: true }));
    const h = await fixture(t, { dir: { action: 'none', limitCmd: `%NODE% -e require('fs').appendFileSync(process.argv[1],'x') ${marker}` } });
    await h.add(1);
    await h.run(1000);
    await h.run(1000);
    for (let i = 0; i < 200 && !(fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === 'xx'); i++)
        await new Promise(r => setTimeout(r, 25));
    assert.equal(fs.readFileSync(marker, 'utf8'), 'xx');
});
