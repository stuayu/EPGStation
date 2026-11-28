'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const TransferApiModel = require('../../dist/model/api/transfer/TransferApiModel').default;
const { isAdminApiPath } = require('../../dist/model/auth/AuthGuard');
const { handleTransferError, parseStateQuery } = require('../../dist/model/api/transfer/TransferHttp');
const MediaTransferJob = require('../../dist/db/entities/MediaTransferJob').default;

const row = (id, state) => Object.assign(new MediaTransferJob(), { id, deviceId: 1, objectId: `o${id}`, resourceIndex: null, title: `t${id}`, mode: 'move', state, totalBytes: '100', transferredBytes: 0, outputPath: '/rec/x.ts', sha256: null, sidecarTransferId: null, finalizeSent: 0, protectionBefore: '{"copyCount":2,"known":true,"source":"metadata"}', protectionAfter: null, meta: null, error: null, recordedId: null, attempts: 1, createdAt: 1, updatedAt: 2, startedAt: null, finishedAt: null });

const make = () => {
    const rows = new Map([[1, row(1, 'QUEUED')], [2, row(2, 'COMPLETED')]]);
    const ipcCalls = [];
    const ipc = { transfer: {
        preview: async option => { ipcCalls.push(['preview', option]); return { canCreate: true, items: [] }; },
        create: async option => { ipcCalls.push(['create', option]); return [1]; },
        cancel: async id => { ipcCalls.push(['cancel', id]); },
        retry: async id => { ipcCalls.push(['retry', id]); },
        resolve: async (id, action) => { ipcCalls.push(['resolve', id, action]); },
        startReceive: async iface => { ipcCalls.push(['startReceive', iface]); return { receiveId: 'rcv-1' }; },
        stopReceive: async () => ({ stopped: true }),
        getReceiveStatus: async () => null,
    } };
    const db = {
        async findById(id) { return rows.get(id) ?? null; },
        async findPage(option) { const items = [...rows.values()].filter(r => !option.states || option.states.includes(r.state)); return { total: items.length, items }; },
        async findEvents(jobId) { return [{ id: 1, jobId, at: '5', state: 'QUEUED', message: 'made' }]; },
    };
    return { model: new TransferApiModel(db, ipc), ipcCalls };
};

test('一覧は状態で絞り込み、詳細は履歴を API 表現で返す。存在しない ID は 404 相当', async () => {
    const { model } = make();
    const list = await model.list({ states: ['QUEUED'], offset: 0, limit: 10 });
    assert.equal(list.total, 1);
    assert.equal(list.items[0].totalBytes, 100);
    assert.deepEqual(list.items[0].protectionBefore, { copyCount: 2, known: true, source: 'metadata' });
    const detail = await model.detail(1);
    assert.equal(detail.job.id, 1);
    assert.equal(detail.events[0].at, 5);
    await assert.rejects(() => model.detail(99), { code: 'TRANSFER_NOT_FOUND', status: 404 });
});

test('操作は IPC へ渡し、結果は DB から読み直した行で返す', async () => {
    const { model, ipcCalls } = make();
    const created = await model.create({ deviceId: 1, objectIds: ['o1'], mode: 'move', acknowledgeWarnings: true });
    assert.equal(created[0].id, 1);
    await model.cancel(1);
    await model.retry(1);
    await model.resolve(1, 'fail');
    assert.deepEqual(ipcCalls.map(call => call[0]), ['create', 'cancel', 'retry', 'resolve']);
    assert.deepEqual(ipcCalls[3], ['resolve', 1, 'fail']);
    assert.equal((await model.startReceive('192.168.0.9')).receiveId, 'rcv-1');
    assert.deepEqual(await model.stopReceive(), { stopped: true });
});

test('転送のルートは管理者限定で、状態の絞り込みは未知の値を無視する', () => {
    assert.equal(isAdminApiPath('/transfers'), true);
    assert.equal(isAdminApiPath('/transfers/12/cancel'), true);
    assert.equal(isAdminApiPath('/transfersx'), false);
    assert.deepEqual(parseStateQuery(['QUEUED', 'bogus']), ['QUEUED']);
    assert.equal(parseStateQuery('nope'), undefined);
    assert.equal(parseStateQuery(undefined), undefined);
});

test('状態の絞り込みは単一値と繰り返し (state=A&state=B) を同じ配列にする', () => {
    assert.deepEqual(parseStateQuery('QUEUED'), ['QUEUED'], '単一値 (state=QUEUED)');
    assert.deepEqual(parseStateQuery(['QUEUED', 'FAILED']), ['QUEUED', 'FAILED'], '繰り返し (state=QUEUED&state=FAILED)');
    assert.equal(parseStateQuery('QUEUED,FAILED'), undefined, 'カンマ区切りは解釈しない (未知の値として無視され全件になる)');
});

test('転送の失敗は既知のコードだけ、対応するステータスで返し、未知の内部エラーは詳細を出さない', () => {
    const captured = [];
    const res = {};
    const api = require('../../dist/model/service/api');
    const original = api.responseError;
    api.responseError = (_res, reason) => { captured.push(reason); return _res; };
    try {
        handleTransferError(res, new Error('FINALIZE_SENT'));
        handleTransferError(res, new Error('IPCTimeout: 10.0.0.1 secret'));
        handleTransferError(res, new Error('Invalid route parameter: id'));
    } finally {
        api.responseError = original;
    }
    assert.deepEqual(captured[0], { code: 409, message: 'FINALIZE_SENT' });
    assert.deepEqual(captured[1], { code: 500, message: 'TransferOperationFailed' });
    assert.deepEqual(captured[2], { code: 400, message: 'Invalid route parameter: id' });
});
