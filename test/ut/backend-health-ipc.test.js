'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const container = require('../../dist/model/ModelContainer').default;
const IPCServer = require('../../dist/model/ipc/IPCServer').default;

test('Operator はバックエンド通知を Service と双方向に渡す', () => {
    let sendHealth;
    const received = [];
    container.bind('IBackendHealthMonitor').toConstantValue({
        configureSharing(origin, send) {
            assert.equal(origin, 'operator');
            sendHealth = send;
        },
        receiveSharedHealth(value) {
            received.push(value);
        },
    });
    try {
        const server = new IPCServer(...Array.from({ length: 14 }, () => ({})));
        const child = new EventEmitter();
        const sent = [];
        child.connected = true;
        child.send = message => sent.push(message);
        server.register(child);
        const state = { origin: 'operator', backendId: 'default' };
        sendHealth(state);
        assert.deepEqual(sent, [{ type: 'notifyBackendHealth', value: state }]);
        const incoming = { origin: 'service', backendId: 'default' };
        child.emit('message', { type: 'notifyBackendHealth', value: incoming });
        assert.deepEqual(received, [incoming]);
        child.connected = false;
        sendHealth(state);
        assert.equal(sent.length, 1);
    } finally {
        container.unbind('IBackendHealthMonitor');
    }
});
