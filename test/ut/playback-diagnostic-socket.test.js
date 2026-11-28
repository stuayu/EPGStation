'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const container = require('../../dist/model/ModelContainer').default;
const SocketIOManageModel = require('../../dist/model/service/socketio/SocketIOManageModel').default;

test('再生診断は認証時に所有者だけへ、認証無効時に全接続へ通知する', () => {
    let enabled = true;
    container.bind('IAuthModel').toConstantValue({ isEnabled: () => enabled });
    try {
        const model = new SocketIOManageModel({ getLogger: () => ({}) }, { getConfig: () => ({}) });
        const delivered = [];
        const socket = userId => ({ data: { userId }, emit: (...args) => delivered.push([userId, ...args]) });
        const sockets = new Map([[1, socket(1)], [2, socket(2)], [3, socket(undefined)]]);
        model.ios = [{ sockets: { sockets, emit: (...args) => delivered.push(['all', ...args]) } }];
        const event = { sequence: 1 };
        model.notifyPlaybackDiagnostic(event, 1);
        assert.deepEqual(delivered, [[1, 'playbackDiagnostic', event]]);
        delivered.length = 0;
        model.notifyPlaybackDiagnostic(event, null);
        assert.deepEqual(delivered, []);
        delivered.length = 0;
        enabled = false;
        model.notifyPlaybackDiagnostic(event, 1);
        assert.deepEqual(delivered, [['all', 'playbackDiagnostic', event]]);
    } finally {
        container.unbind('IAuthModel');
    }
});
