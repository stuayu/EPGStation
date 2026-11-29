'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const SeriesRepairApiModel = require('../../dist/model/api/series/SeriesRepairApiModel').default;
const { seriesRepairErrorStatus } = require('../../dist/model/api/series/SeriesRepairErrors');

function buildModel({ enabled, ipc }) {
    return new SeriesRepairApiModel({ getConfig: () => ({ featureFlags: { seriesLibrary: enabled } }) }, ipc);
}

test('修復 API は機能フラグが無効なら開始・状態・キャンセルを拒否する', async () => {
    const model = buildModel({ enabled: false, ipc: {} });
    await assert.rejects(() => model.start({}), /SeriesLibraryFeatureIsDisabled/);
    await assert.rejects(() => model.getStatus(), /SeriesLibraryFeatureIsDisabled/);
    await assert.rejects(() => model.cancel(), /SeriesLibraryFeatureIsDisabled/);
});

test('start() は範囲の指定を IPC へそのまま渡し、未指定の配列は省く', async () => {
    let sent;
    const ipc = {
        series: {
            startRepair: async option => {
                sent = option;
                return { state: 'running' };
            },
        },
    };
    const model = buildModel({ enabled: true, ipc });
    const status = await model.start({ scope: 'series', seriesIds: [3, 4], recordedIds: 'bogus' });
    assert.equal(status.state, 'running');
    assert.deepEqual(sent, { scope: 'series', seriesIds: [3, 4], recordedIds: undefined });
});

test('getStatus() と cancel() は IPC へ委譲する', async () => {
    const calls = [];
    const ipc = {
        series: {
            getRepairStatus: async () => {
                calls.push('status');
                return { state: 'idle' };
            },
            cancelRepair: async () => {
                calls.push('cancel');
            },
        },
    };
    const model = buildModel({ enabled: true, ipc });
    assert.equal((await model.getStatus()).state, 'idle');
    await model.cancel();
    assert.deepEqual(calls, ['status', 'cancel']);
});

test('業務エラーを HTTP ステータスへ対応づける (未知のものは null)', () => {
    assert.equal(seriesRepairErrorStatus('SeriesLibraryFeatureIsDisabled'), 404);
    assert.equal(seriesRepairErrorStatus('InvalidRequestBody'), 400);
    assert.equal(seriesRepairErrorStatus('SeriesMaintenanceIsBusy'), 409);
    assert.equal(seriesRepairErrorStatus('Something'), null);
});

test('保守ジョブが他で実行中の要求は、修復・放送回コメント修復のどちらの API でも 409 にする', () => {
    const { commentRepairErrorStatus } = require('../../dist/model/api/series/SeriesCommentRepairErrors');
    assert.equal(commentRepairErrorStatus('SeriesMaintenanceIsBusy'), 409);
    assert.equal(seriesRepairErrorStatus('SeriesMaintenanceIsBusy'), 409);
});
