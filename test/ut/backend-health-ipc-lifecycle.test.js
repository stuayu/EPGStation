'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const container = require('../../dist/model/ModelContainer').default;
const IPCServer = require('../../dist/model/ipc/IPCServer').default;
const IPCClient = require('../../dist/model/ipc/IPCClient').default;
const Monitor = require('../../dist/model/backend/BackendHealthMonitor').default;

const logger = { getLogger: () => ({ system: { debug() {}, warn() {}, fatal() {} } }) };
const child = () => {
    const c = new EventEmitter();
    c.connected = true;
    c.sent = [];
    c.send = message => c.sent.push(message);
    return c;
};

test('Service 終了時に共有状態を消し再登録後は新しい child へ送る', () => {
    const entries = ['default', 'other'].map(id => ({ provider: { id }, policy: { isDefault: id === 'default' } }));
    const monitor = new Monitor({ getEntries: () => entries }, logger);
    container.bind('IBackendHealthMonitor').toConstantValue(monitor);
    try {
        const server = new IPCServer(...Array.from({ length: 15 }, () => ({})));
        const old = child();
        server.register(old);
        const state = {
            origin: 'service',
            instanceId: 'old',
            backendId: 'default',
            breakerState: 'open',
            openedAt: Date.now(),
            streamFailedAt: Date.now(),
            streamSucceededAt: null,
            activeUpstreams: 2,
            sequence: 1,
            at: Date.now(),
        };
        old.emit('message', { type: 'notifyBackendHealth', value: state });
        assert.equal(monitor.isRemoteOpen('default'), true);
        assert.equal(monitor.getActiveUpstreams('default'), 2);
        old.emit('exit');
        assert.equal(monitor.isRemoteOpen('default'), false);
        assert.equal(monitor.getActiveUpstreams('default'), 0);
        const fresh = child();
        server.register(fresh);
        const oldCount = old.sent.length;
        const freshCount = fresh.sent.length;
        monitor.reportStreamFailure('default', 'test');
        assert.equal(old.sent.length, oldCount);
        assert.equal(fresh.sent.length, freshCount + 1);
        old.emit('message', { type: 'notifyBackendHealth', value: { ...state, sequence: 2 } });
        assert.equal(monitor.getActiveUpstreams('default'), 0);
        old.emit('exit');
        fresh.emit('message', { type: 'notifyBackendHealth', value: { ...state, instanceId: 'new' } });
        assert.equal(monitor.getActiveUpstreams('default'), 2);
    } finally {
        monitor.stop();
        container.unbind('IBackendHealthMonitor');
    }
});

test('health 通知は応答 id が付いていても待機中の IPC を解決しない', async () => {
    const beforeMessage = process.listeners('message');
    const beforeDisconnect = process.listeners('disconnect');
    const originalSend = process.send;
    const originalConnected = Object.getOwnPropertyDescriptor(process, 'connected');
    Object.defineProperty(process, 'connected', { value: true, configurable: true });
    let request;
    process.send = (message, cb) => {
        request = message;
        cb?.(null);
        return true;
    };
    try {
        const client = new IPCClient(logger, {}, {});
        let settled = false;
        const result = client.power.cancel().then(value => {
            settled = true;
            return value;
        });
        await new Promise(resolve => process.nextTick(resolve));
        process.emit('message', { type: 'notifyBackendHealth', id: request.id, value: {} });
        await Promise.resolve();
        assert.equal(settled, false);
        process.emit('message', { id: request.id, result: 'ok' });
        assert.equal(await result, 'ok');
    } finally {
        process.send = originalSend;
        if (originalConnected) Object.defineProperty(process, 'connected', originalConnected);
        else delete process.connected;
        for (const listener of process.listeners('message'))
            if (!beforeMessage.includes(listener)) process.removeListener('message', listener);
        for (const listener of process.listeners('disconnect'))
            if (!beforeDisconnect.includes(listener)) process.removeListener('disconnect', listener);
    }
});
