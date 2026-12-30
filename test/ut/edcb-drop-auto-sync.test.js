'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
require('reflect-metadata');

const EdcbDropAutoSyncModel = require('../../dist/model/operator/edcb/EdcbDropAutoSyncModel').default;
const { resolveDropSyncIntervalMin } = require('../../dist/model/operator/edcb/EdcbDropAutoSyncModel');

const createModel = (edcb, syncImpl) => {
    const logs = { info: [], error: [] };
    const calls = { sync: 0 };
    const model = new EdcbDropAutoSyncModel(
        { getLogger: () => ({ system: { info: m => logs.info.push(m), error: m => logs.error.push(m) } }) },
        { getConfig: () => ({ edcb }) },
        {
            syncDrops: async () => {
                calls.sync++;
                return syncImpl ? syncImpl() : { results: [] };
            },
        },
    );
    // タイマーは実際には待たない: 次の予約の待ち時間だけを記録する
    const delays = [];
    model.schedule = delayMs => delays.push(delayMs);
    return { model, logs, calls, delays };
};

test('間隔: 無効 (未設定・0・負・数値でない) は null、1 以上は 5〜1440 に丸める', () => {
    for (const v of [undefined, null, 0, -3, 0.5, NaN, Infinity, '60']) {
        assert.equal(resolveDropSyncIntervalMin(v), null, String(v));
    }
    assert.equal(resolveDropSyncIntervalMin(1), 5);
    assert.equal(resolveDropSyncIntervalMin(30), 30);
    assert.equal(resolveDropSyncIntervalMin(60.9), 60);
    assert.equal(resolveDropSyncIntervalMin(99999), 1440);
});

test('無効なあいだは同期せず、設定を見に来る間隔で入れ直す', async () => {
    for (const edcb of [undefined, { url: 'http://x' }, { url: 'http://x', dropSyncIntervalMin: 0 }, { url: '', dropSyncIntervalMin: 60 }]) {
        const { model, calls, delays } = createModel(edcb);
        await model.tick();
        assert.equal(calls.sync, 0);
        assert.deepEqual(delays, [EdcbDropAutoSyncModel.IDLE_CHECK_MS]);
    }
});

test('有効なら同期を呼び、設定した間隔で次を入れる。何か同期したときだけログに出す', async () => {
    const { model, calls, delays, logs } = createModel({ url: 'http://x', dropSyncIntervalMin: 30 }, () => ({
        results: [
            { recordedId: 1, synced: true, dropLogFileId: 9 },
            { recordedId: 2, synced: false, reason: 'DropLogFileAlreadyExists' },
            { recordedId: 3, synced: false, reason: 'boom' },
        ],
    }));
    await model.tick();
    assert.equal(calls.sync, 1);
    assert.deepEqual(delays, [30 * 60 * 1000]);
    assert.deepEqual(logs.info, ['edcb drop auto sync: synced=1 failed=1']);

    const quiet = createModel({ url: 'http://x', dropSyncIntervalMin: 30 }, () => ({ results: [{ recordedId: 2, synced: false, reason: 'DropLogFileAlreadyExists' }] }));
    await quiet.model.tick();
    assert.deepEqual(quiet.logs.info, []);
});

test('同期が例外でも止まらず、エラーをログに出して次の周期を入れる', async () => {
    const { model, delays, logs } = createModel({ url: 'http://x', dropSyncIntervalMin: 10 }, () => {
        throw new Error('EdcbRequestFailed');
    });
    await model.tick();
    assert.deepEqual(delays, [10 * 60 * 1000]);
    assert.equal(logs.error.length, 1);
    assert.match(logs.error[0], /EdcbRequestFailed/);
});

test('start は最初の同期を 1 分後に入れ、stop で止まる', () => {
    const { model, delays } = createModel({ url: 'http://x', dropSyncIntervalMin: 10 });
    model.start();
    model.start(); // 二重起動しない
    assert.deepEqual(delays, [EdcbDropAutoSyncModel.FIRST_DELAY_MS]);
    model.stop();
});
