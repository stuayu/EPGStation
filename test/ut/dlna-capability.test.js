'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { resolveDlnaCapability } = require('../../dist/model/dlna/capability/DlnaCapability');

const availableProvider = {
    providerName: 'test-provider',
    isAvailable: () => true,
    sendProtectedContent: async () => ({ bytes: 0 }),
};

const unavailableProvider = {
    providerName: 'test-provider',
    isAvailable: () => false,
    sendProtectedContent: async () => ({ bytes: 0 }),
};

test('現時点の入力 (送信用実装なし) では保護コンテンツの送信は不可で、理由は SOURCE_NOT_IMPLEMENTED', () => {
    const capability = resolveDlnaCapability({
        sidecarRunning: true,
        dtcpCredentialsConfigured: true,
        dtcpSourceProvider: null,
    });

    assert.equal(capability.dtcpSource, false);
    assert.equal(capability.dtcpSourceReason.code, 'SOURCE_NOT_IMPLEMENTED');
    assert.ok(capability.dtcpSourceReason.message.length > 0);
});

test('送信用実装があっても利用できなければ SOURCE_PROVIDER_UNAVAILABLE で不可', () => {
    const capability = resolveDlnaCapability({
        sidecarRunning: true,
        dtcpCredentialsConfigured: true,
        dtcpSourceProvider: unavailableProvider,
    });

    assert.equal(capability.dtcpSource, false);
    assert.equal(capability.dtcpSourceReason.code, 'SOURCE_PROVIDER_UNAVAILABLE');
});

test('送信用実装が利用可能なら dtcpSource は true で理由は null', () => {
    const capability = resolveDlnaCapability({
        sidecarRunning: true,
        dtcpCredentialsConfigured: true,
        dtcpSourceProvider: availableProvider,
    });

    assert.equal(capability.dtcpSource, true);
    assert.equal(capability.dtcpSourceReason, null);
});

test('受信 (dtcpSink) は sidecar が起動していて認証情報があるときだけ true', () => {
    const ready = resolveDlnaCapability({ sidecarRunning: true, dtcpCredentialsConfigured: true, dtcpSourceProvider: null });
    assert.equal(ready.dtcpSink, true);
    assert.equal(ready.dtcpSinkReason, null);

    const notRunning = resolveDlnaCapability({ sidecarRunning: false, dtcpCredentialsConfigured: true, dtcpSourceProvider: null });
    assert.equal(notRunning.dtcpSink, false);
    assert.equal(notRunning.dtcpSinkReason.code, 'SIDECAR_NOT_RUNNING');

    const noCredentials = resolveDlnaCapability({ sidecarRunning: true, dtcpCredentialsConfigured: false, dtcpSourceProvider: null });
    assert.equal(noCredentials.dtcpSink, false);
    assert.equal(noCredentials.dtcpSinkReason.code, 'CREDENTIALS_MISSING');
});

test('受信と送信は独立に判定される (受信が可能でも送信は不可)', () => {
    const capability = resolveDlnaCapability({ sidecarRunning: true, dtcpCredentialsConfigured: true, dtcpSourceProvider: null });

    assert.equal(capability.dtcpSink, true);
    assert.equal(capability.dtcpSource, false);
});
