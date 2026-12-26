'use strict';
// 参照台帳が使えないときは参照管理を無効にし、main と同じに動くことを確認する。
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { RecordingFileReferences, recordingFileReferences } = require('../../dist/model/operator/storage/RecordingFileReferences');
const RecordingManageModel = require('../../dist/model/operator/recording/RecordingManageModel').default;
const IPCServer = require('../../dist/model/ipc/IPCServer').default;

test('台帳を開けないときは、参照中でも削除や移動を止めない', () => {
    const r = new RecordingFileReferences(),
        owner = {};
    r.registerServiceOwner(owner);
    r.failJournal();
    assert.equal(r.acquire(owner, randomUUID(), 10), true);
    for (const scope of [10, null]) {
        const release = r.tryExclusive(scope);
        assert.ok(release);
        release();
    }
    assert.equal(r.isBusy(), false);
    assert.equal(r.retiredStatus().all, false);
});

test('稼働中に台帳へ書けなくなっても、参照の取得と解放を失敗させない', () => {
    const r = new RecordingFileReferences(),
        owner = {};
    let broken = false;
    r.initializeJournal({
        load: () => [],
        grant() { if (broken) throw Error('disk full'); },
        release() { if (broken) throw Error('disk full'); },
    });
    r.registerServiceOwner(owner);
    const token = randomUUID();
    assert.equal(r.acquire(owner, token, 10), true);
    broken = true;
    assert.doesNotThrow(() => r.release(owner, token));
    assert.equal(r.acquire(owner, randomUUID(), 11), true);
    assert.ok(r.tryExclusive(11));
    assert.equal(r.isAvailable(), false);
});

test('台帳が使えないときの自動エンコードは、main と同じく録画完了の通知から積む', async () => {
    recordingFileReferences.failJournal();
    const calls = [];
    const manager = Object.create(RecordingManageModel.prototype);
    const recorded = { id: 11, reserveId: 99, isRecording: true, recordingStatus: null, endReason: null, videoFiles: [] };
    Object.assign(manager, {
        log: { system: { info() {}, warn() {}, error() {}, fatal() {} } },
        config: { concurrentEncodeNum: 1, recorded: [{ name: 'A' }], recording: {} },
        recordingSessionDB: { deleteOrphanSessionsBefore: async () => 0, findByState: async () => [] },
        recordedDB: {
            findAll: async () => [[recorded], 1],
            findId: async () => ({ ...recorded }),
            findRecordingContinuation: async () => null,
            removeRecording: async () => calls.push('remove'),
            updateRecordingResult: async () => {},
            finishWithAutoEncode: async () => calls.push('outbox'),
        },
        reserveDB: { findId: async () => ({ id: 99, ruleId: 1, encodeMode1: 'qa', startAt: 0, endAt: 1 }) },
        recordingEvent: { emitFinishRecording: (_reserve, row) => calls.push(row.directAutoEncode === true) },
        recordingIndex: {},
    });
    await manager.cleanup();
    assert.deepEqual(calls, ['remove', true]);
});

test('Operator から Service への直接投入を送れる', () => {
    const server = new IPCServer(...Array.from({ length: 17 }, () => ({})));
    const sent = [];
    server.child = { send: message => sent.push(message) };
    server.setDirectEncode({ recordedId: 1 });
    assert.deepEqual(sent, [{ type: 'pushEncodeDirect', value: { recordedId: 1 } }]);
});
