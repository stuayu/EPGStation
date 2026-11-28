'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const DlnaSyncModel = require('../../dist/model/dlna/sync/DlnaSyncModel').default;

/**
 * 状態の capability だけを見るための最小のスタブ。sidecar は ping だけ応答する
 * @param {{ enabled: boolean, credentialEnv: object | null }} option credentialEnv は認証情報の環境変数 (null = 無い)
 */
function setup({ enabled, credentialEnv }) {
    const sidecar = {
        restartCount: 0,
        running: false,
        start() { this.running = true; },
        async stop() { this.running = false; },
        isRunning() { return this.running; },
        async call(method) {
            if (method === 'ping') return { protocolVersion: 1, pydtcpipVersion: '1' };
            throw Error(method);
        },
    };
    const db = {
        async findDevices() { return []; },
        async markDevicesOfflineExcept() {},
    };
    const credentials = { async getActiveCredentialsEnv() { return credentialEnv; } };

    return new DlnaSyncModel({ getConfig: () => ({ dlna: { enabled } }) }, sidecar, db, credentials);
}

test('無効時は受信も送信も使えず、理由として sidecar 未起動を返す', async () => {
    const model = setup({ enabled: false, credentialEnv: null });
    const status = await model.getStatus();

    assert.equal(status.capability.dtcpSink, false);
    assert.equal(status.capability.dtcpSinkReason.code, 'SIDECAR_NOT_RUNNING');
    assert.equal(status.capability.dtcpSource, false);
    assert.equal(status.capability.dtcpSourceReason.code, 'SOURCE_NOT_IMPLEMENTED');
});

test('sidecar が動いて認証情報があれば受信は使え、送信は未実装の理由を返す', async () => {
    const model = setup({ enabled: true, credentialEnv: { PYDTCPIP_CERTIFICATE: 'test-cert.pem' } });
    await model.start();
    const status = await model.getStatus();

    assert.equal(status.dtcpCredentialsConfigured, true);
    assert.equal(status.capability.dtcpSink, true);
    assert.equal(status.capability.dtcpSinkReason, null);
    assert.equal(status.capability.dtcpSource, false);
    assert.equal(status.capability.dtcpSourceReason.code, 'SOURCE_NOT_IMPLEMENTED');
    await model.stop();
});

test('sidecar は動いていても認証情報が無いと受信は使えず、理由は認証情報の不足', async () => {
    const model = setup({ enabled: true, credentialEnv: null });
    await model.start();
    const status = await model.getStatus();

    assert.equal(status.dtcpCredentialsConfigured, false);
    assert.equal(status.capability.dtcpSink, false);
    assert.equal(status.capability.dtcpSinkReason.code, 'CREDENTIALS_MISSING');
    await model.stop();
});
