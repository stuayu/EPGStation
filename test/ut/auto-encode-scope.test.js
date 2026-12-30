'use strict';
// 自動エンコードの依頼が残っていても全体の処理は止まらず、該当録画だけが保護されることを確認する。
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
const RecordingManageModel = require('../../dist/model/operator/recording/RecordingManageModel').default;
const Handoff = require('../../dist/model/service/encode/AutoEncodeHandoff');

const log = { system: { info() {}, warn() {}, error() {}, fatal() {} } };

async function database(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-encode-scope-'));
    const ds = await new DataSource({
        type: 'better-sqlite3',
        database: path.join(dir, 'app.db'),
        synchronize: true,
        entities: [path.join(__dirname, '../../dist/db/entities/*.js')],
    }).initialize();
    t.after(async () => {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const db = new RecordedDB({ getConnection: async () => ds }, { run: fn => fn() }, {}, {}, { getLogger: () => log });
    const row = (recordedId, state, extra = {}) =>
        ds.getRepository('AutoEncodeOutbox').insert({
            recordedId, state, owner: null, ledger: null, delivery: randomUUID(), digest: '0'.repeat(64), payload: '{}', ...extra,
        });
    return { ds, db, row, dir };
}

test('要確認の依頼は実行中として扱わず、電源管理などを止め続けない', async t => {
    const h = await database(t);
    await h.row(1, 'review', { ledger: randomUUID() });
    assert.equal(await h.db.autoEncodeBusy(), false);
    assert.equal(await h.db.autoEncodeHold(1), true, '該当録画の元ファイルは保護する');
    await h.row(2, 'pending');
    assert.equal(await h.db.autoEncodeBusy(), true);
});

test('他の録画の依頼があってもファイル整理を実行できる', async t => {
    const h = await database(t);
    await h.row(1, 'pending');
    const orphan = path.join(h.dir, 'orphan.ts');
    fs.writeFileSync(orphan, 'x');
    const model = Object.create(RecordedManageModel.prototype);
    Object.assign(model, { log, recordedDB: h.db });
    model.scanOrphanVideoFiles = async () => ({ orphanFiles: [orphan], orphanDirectories: [], missingDBVideoFiles: [] });
    model.cleanupStagedFiles = async () => {};
    await model.videoFileCleanupInner();
    assert.equal(fs.existsSync(orphan), false);
});

for (const [concurrentEncodeNum, expected] of [[0, 'remove'], [1, 'outbox']]) {
    test(`concurrentEncodeNum: ${concurrentEncodeNum} の起動時確定は ${expected}`, async () => {
        const calls = [];
        const manager = Object.create(RecordingManageModel.prototype);
        const recorded = { id: 11, reserveId: 99, isRecording: true, recordingStatus: null, endReason: null, videoFiles: [] };
        const reserve = { id: 99, ruleId: 1, encodeMode1: 'qa', startAt: 0, endAt: 1 };
        Object.assign(manager, {
            log,
            config: { concurrentEncodeNum, recorded: [{ name: 'A' }], recording: {} },
            recordingSessionDB: { deleteOrphanSessionsBefore: async () => 0, findByState: async () => [] },
            recordedDB: {
                findAll: async () => [[recorded], 1],
                findId: async () => ({ ...recorded }),
                findRecordingContinuation: async () => null,
                removeRecording: async () => calls.push('remove'),
                updateRecordingResult: async () => {},
                finishWithAutoEncode: async () => calls.push('outbox'),
            },
            reserveDB: { findId: async () => reserve },
            recordingEvent: { emitFinishRecording() {} },
            recordingIndex: {},
        });
        await manager.cleanup();
        assert.deepEqual(calls, [expected]);
    });
}

test('エンコードを無効にした場合は、残っている依頼を捨てる', async t => {
    const h = await database(t);
    const owner = randomUUID();
    await h.row(1, 'pending', { owner });
    await h.row(2, 'review', { owner });
    await h.row(3, 'pending', { owner: randomUUID() });
    await Handoff.drainAutoEncode(h.ds, owner, { disabled: () => true, identity: () => null }, () => true);
    assert.equal(await h.db.autoEncodeHold(1), false);
    assert.equal(await h.db.autoEncodeHold(2), false);
    assert.equal(await h.db.autoEncodeHold(3), true, '別の設置の依頼には触れない');
});
