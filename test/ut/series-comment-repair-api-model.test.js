'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const SeriesCommentRepairApiModel = require('../../dist/model/api/series/SeriesCommentRepairApiModel').default;
const { commentRepairErrorStatus } = require('../../dist/model/api/series/SeriesCommentRepairErrors');

const makeAuth = (enabled = true) => ({
    isEnabled: () => enabled,
    verify: async token => {
        if (token === 'admin-token') return { uid: 1, role: 'admin' };
        if (token === 'user-token') return { uid: 2, role: 'user' };
        return null;
    },
});

const makeIpc = () => {
    const calls = [];
    const record =
        name =>
        async (...args) => {
            calls.push({ name, args });
            return { name };
        };
    return {
        calls,
        series: {
            startCommentRepair: record('start'),
            getCommentRepairStatus: record('status'),
            cancelCommentRepair: record('cancel'),
            rollbackCommentRepair: record('rollback'),
        },
    };
};

const makeConfig = (featureFlags = {}) => ({ getConfig: () => ({ featureFlags }) });

test('assertAdmin: 認証が無効なら誰でも通す', async () => {
    const model = new SeriesCommentRepairApiModel(makeConfig(), makeIpc(), makeAuth(false));
    await model.assertAdmin(undefined);
});

test('assertAdmin: 未ログインは Unauthorized、一般ユーザーは Forbidden、管理者だけ通す', async () => {
    const model = new SeriesCommentRepairApiModel(makeConfig(), makeIpc(), makeAuth(true));
    await assert.rejects(model.assertAdmin(undefined), /Unauthorized/u);
    await assert.rejects(model.assertAdmin('epgstation_session=user-token'), /Forbidden/u);
    await model.assertAdmin('epgstation_session=admin-token');
});

test('start: 指定したオプションを IPC へ渡す (作品指定が無ければ undefined、dryRun は真偽値に正規化)', async () => {
    const ipc = makeIpc();
    const model = new SeriesCommentRepairApiModel(makeConfig(), ipc, makeAuth(true));

    await model.start({ dryRun: true, seriesIds: [3, 4], restart: undefined });
    await model.start({});

    assert.deepEqual(ipc.calls[0].args[0], { dryRun: true, seriesIds: [3, 4], restart: false });
    assert.deepEqual(ipc.calls[1].args[0], { dryRun: false, seriesIds: undefined, restart: false });
});

test('getStatus / cancel / rollback は IPC へ渡す', async () => {
    const ipc = makeIpc();
    const model = new SeriesCommentRepairApiModel(makeConfig(), ipc, makeAuth(true));

    assert.deepEqual(await model.getStatus(), { name: 'status' });
    await model.cancel();
    assert.deepEqual(await model.rollback('run-abc'), { name: 'rollback' });
    assert.deepEqual(
        ipc.calls.map(c => c.name),
        ['status', 'cancel', 'rollback'],
    );
    assert.equal(ipc.calls[2].args[0], 'run-abc');
});

test('機能が無効 (featureFlags.seriesLibrary: false) なら、どの操作も拒否する', async () => {
    const model = new SeriesCommentRepairApiModel(makeConfig({ seriesLibrary: false }), makeIpc(), makeAuth(true));
    await assert.rejects(model.start({}), /SeriesLibraryFeatureIsDisabled/u);
    await assert.rejects(model.getStatus(), /SeriesLibraryFeatureIsDisabled/u);
    await assert.rejects(model.cancel(), /SeriesLibraryFeatureIsDisabled/u);
    await assert.rejects(model.rollback('run-x'), /SeriesLibraryFeatureIsDisabled/u);
});

test('業務エラーは HTTP ステータスへ対応づけ、未知のエラーは null (500 扱い)', () => {
    assert.equal(commentRepairErrorStatus('Unauthorized'), 401);
    assert.equal(commentRepairErrorStatus('Forbidden'), 403);
    assert.equal(commentRepairErrorStatus('CommentRepairRunIsNotFound'), 404);
    assert.equal(commentRepairErrorStatus('InvalidRequestBody'), 400);
    assert.equal(commentRepairErrorStatus('CommentRepairIsRunning'), 409);
    assert.equal(commentRepairErrorStatus('SeriesBackfillIsRunning'), 409);
    assert.equal(commentRepairErrorStatus('SomethingElse'), null);
});
