'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const DlnaApiModel = require('../../dist/model/api/dlna/DlnaApiModel').default;
const { isAdminApiPath, isLoginRequiredApiPath } = require('../../dist/model/auth/AuthGuard');

const device = { id: 1, capabilities: '{"source":false}' };
const item = { id: 2, metadata: '{"name":"test"}', protection: null, resources: '[]' };
const make = enabled => {
    const calls = [];
    const model = new DlnaApiModel({ getConfig: () => ({ dlna: { enabled } }) }, {
        findDevices: async () => [device],
        findDeviceById: async id => id === 1 ? device : null,
        findItemPage: async (...args) => { calls.push(args); return { total: 1, items: [item] }; },
    }, { dlna: {
        getStatus: async () => ({ state: enabled ? 'running' : 'disabled' }),
        discoverNow: async () => ({ foundCount: 1 }),
        syncDevice: async deviceId => ({ deviceId }),
    } });
    return { model, calls };
};

test('無効時は状態を返し、他の API は 409 相当のエラーを返す', async () => {
    const { model } = make(false);
    assert.equal((await model.getStatus()).state, 'disabled');
    for (const call of [() => model.devices(), () => model.items(1, '0', 0, 50), () => model.discover(), () => model.sync(1)]) {
        await assert.rejects(call, { message: 'DlnaDisabled' });
    }
    // 管理者限定ではないが、匿名アクセスは許可せずログインを要求する
    assert.equal(isAdminApiPath('/dlna/devices'), false);
    assert.equal(isLoginRequiredApiPath('/dlna/devices'), true);
    assert.equal(isLoginRequiredApiPath('/dlna/status'), true);
    assert.equal(isLoginRequiredApiPath('/dlnax'), false);
    assert.equal(isLoginRequiredApiPath('/recorded'), false);
    assert.equal(isLoginRequiredApiPath(''), false);
});

test('機器・コンテンツの JSON を復元し、探索と同期を IPC に渡す', async () => {
    const { model, calls } = make(true);
    assert.deepEqual((await model.devices())[0].capabilities, { source: false });
    const page = await model.items(1, 'folder', 10, 25);
    assert.deepEqual(calls[0], [1, 'folder', 10, 25]);
    assert.deepEqual(page.items[0].metadata, { name: 'test' });
    assert.deepEqual(page.items[0].resources, []);
    assert.equal((await model.discover()).foundCount, 1);
    assert.equal((await model.sync(1)).deviceId, 1);
    await assert.rejects(() => model.items(9, '0', 0, 50), { message: 'DlnaDeviceNotFound' });
    await assert.rejects(() => model.sync(9), { message: 'DlnaDeviceNotFound' });
});

test('DLNA ルートは無効時 409、機器未検出時 404 を返す', async () => {
    const container = require('../../dist/model/ModelContainer').default;
    const devices = require('../../dist/model/service/api/dlna/devices/index');
    const items = require('../../dist/model/service/api/dlna/devices/{deviceId}/items');
    const response = () => ({ statusCode: 0, body: null, status(code) { this.statusCode = code; return this; }, header() { return this; }, json(body) { this.body = body; return this; } });
    container.bind('IDlnaApiModel').toConstantValue(make(false).model);
    let res = response();
    await devices.get({ query: {}, params: {} }, res);
    assert.equal(res.statusCode, 409);
    container.unbind('IDlnaApiModel');
    container.bind('IDlnaApiModel').toConstantValue(make(true).model);
    res = response();
    await items.get({ query: {}, params: { deviceId: '9' } }, res);
    assert.equal(res.statusCode, 404);
    container.unbind('IDlnaApiModel');
});

test('Operator の DLNA IPC は 3 操作と機器 ID を転送する', async () => {
    const container = require('../../dist/model/ModelContainer').default;
    const IPCServer = require('../../dist/model/ipc/IPCServer').default;
    const EventEmitter = require('node:events');
    const seen = [];
    container.bind('IDlnaSyncModel').toConstantValue({
        getStatus: async () => { seen.push('status'); return 'running'; },
        discoverNow: async () => { seen.push('discover'); return 4; },
        syncDevice: async id => { seen.push(id); return id; },
    });
    const server = new IPCServer(...Array(15).fill({}));
    const child = new EventEmitter();
    child.connected = true;
    const replies = [];
    child.send = reply => replies.push(reply);
    server.register(child);
    for (const msg of [
        { id: 1, model: 'dlna', func: 'getStatus' },
        { id: 2, model: 'dlna', func: 'discoverNow' },
        { id: 3, model: 'dlna', func: 'syncDevice', args: { deviceId: 7 } },
    ]) child.emit('message', msg);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(seen, ['status', 'discover', 7]);
    assert.deepEqual(replies.map(x => x.result), ['running', 4, 7]);
    container.unbind('IDlnaSyncModel');
});

test('Service の DLNA IPC は操作名と機器 ID を Operator へ渡す', async () => {
    const IPCClient = require('../../dist/model/ipc/IPCClient').default;
    const original = IPCClient.prototype.send;
    const beforeMessage = process.listeners('message');
    const beforeDisconnect = process.listeners('disconnect');
    const calls = [];
    IPCClient.prototype.send = async (message, timeout) => { calls.push({ message, timeout }); return true; };
    try {
        const logger = { getLogger: () => ({ system: { fatal() {} } }) };
        const client = new IPCClient(logger, {}, {});
        await client.dlna.getStatus();
        await client.dlna.discoverNow();
        await client.dlna.syncDevice(42);
        assert.deepEqual(calls.map(x => x.message), [
            { model: 'dlna', func: 'getStatus' },
            { model: 'dlna', func: 'discoverNow' },
            { model: 'dlna', func: 'syncDevice', args: { deviceId: 42 } },
        ]);
        assert.equal(calls[1].timeout, 0);
        assert.equal(calls[2].timeout, 0);
    } finally {
        IPCClient.prototype.send = original;
        for (const listener of process.listeners('message')) if (!beforeMessage.includes(listener)) process.removeListener('message', listener);
        for (const listener of process.listeners('disconnect')) if (!beforeDisconnect.includes(listener)) process.removeListener('disconnect', listener);
    }
});
