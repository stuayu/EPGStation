'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { ModelName } = require('../../dist/model/ipc/IPCMessageDefine');
const IPCClient = require('../../dist/model/ipc/IPCClient').default;

// 子プロセスの IPC 経路を偽物で置き換える (process.send の送信と、親からの応答・push を process の message で再現する)
const withFakeChannel = async (fn) => {
    const hadSend = Object.prototype.hasOwnProperty.call(process, 'send');
    const originalSend = process.send;
    const originalConnected = Object.getOwnPropertyDescriptor(process, 'connected');
    const sent = [];
    process.send = (msg, cb) => {
        sent.push(msg);
        if (typeof cb === 'function') cb(null);
        // 親からの応答: 送った id に対して result を返す (要求ごとに結果を変える)
        process.nextTick(() => process.emit('message', { id: msg.id, result: { echoed: msg.func } }));
        return true;
    };
    Object.defineProperty(process, 'connected', { value: true, configurable: true, writable: true });
    try {
        return await fn(sent);
    } finally {
        if (hadSend) process.send = originalSend;
        else delete process.send;
        if (originalConnected) Object.defineProperty(process, 'connected', originalConnected);
        else delete process.connected;
    }
};

const makeClient = () => {
    const pushed = [];
    const socketIO = { notifyTransferProgress: event => pushed.push(event), notifyClient() {}, notifyOnAirProgramUpdated() {}, notifyProgramUpdated() {} };
    const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error() {}, debug() {}, fatal() {} } }) };
    const client = new IPCClient(logger, socketIO, { push() {} });
    return { client, pushed };
};

test('転送の関数は ModelName.transfer 宛てに送り、親の応答をそのまま返す', async () => {
    assert.equal(ModelName.transfer, 'transfer');
    await withFakeChannel(async sent => {
        const { client } = makeClient();
        // 親の応答 (ここでは echoed) がそのまま返ること
        assert.deepEqual(await client.transfer.cancel(3), { echoed: 'cancel' });
        const cancel = sent.at(-1);
        assert.equal(cancel.model, 'transfer');
        assert.equal(cancel.func, 'cancel');
        assert.deepEqual(cancel.args, { jobId: 3 });

        const option = { deviceId: 1, objectIds: ['o'], mode: 'move', acknowledgeWarnings: true };
        await client.transfer.create(option);
        assert.deepEqual(sent.at(-1).args, { option });

        await client.transfer.resolve(4, 'complete');
        assert.deepEqual(sent.at(-1).args, { jobId: 4, action: 'complete' });
        await client.transfer.startReceive('192.168.0.5');
        assert.deepEqual(sent.at(-1).args, { interfaceAddress: '192.168.0.5' });
        await client.transfer.stopReceive();
        assert.equal(sent.at(-1).func, 'stopReceive');
    });
});

test('親からの転送の進捗 push は Socket.IO へ中継し、形の不正な値は捨てる', async () => {
    await withFakeChannel(async () => {
        const { pushed } = makeClient();
        const event = { id: 7, state: 'TRANSFERRING', transferredBytes: 512, totalBytes: 1024, bytesPerSec: 64 };
        process.emit('message', { type: 'notifyTransferProgress', value: event });
        process.emit('message', { type: 'notifyTransferProgress', value: { id: 'x' } });
        process.emit('message', { type: 'notifyTransferProgress' });
        assert.deepEqual(pushed, [event]);
    });
});
