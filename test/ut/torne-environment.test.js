'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { isTorneEnabled, resolveTorneClientOptions } = require('../../dist/model/torne/TorneEnvironment');

const completeEnv = {
    EPGSTATION_TORNE_USERNAME: 'fixture-user',
    EPGSTATION_TORNE_PASSWORD: 'fixture-password',
    EPGSTATION_TORNE_MOBILE_ID_AUTH: 'fixture-mobile-auth',
    EPGSTATION_TORNE_USER_ID: 'fixture-user-id',
    EPGSTATION_TORNE_DEVICE_ID: 'fixture-device-id',
    EPGSTATION_TORNE_VERSION: 'fixture-version',
};

test('資格情報が揃っていれば既定で有効にし、明示的に停止できる', () => {
    assert.equal(resolveTorneClientOptions({ ...completeEnv, EPGSTATION_TORU_ENABLED: 'false' }), null);
    assert.equal(isTorneEnabled(completeEnv), true);
    assert.equal(isTorneEnabled({ ...completeEnv, EPGSTATION_TORU_ENABLED: 'true' }), true);
    assert.equal(isTorneEnabled({ ...completeEnv, EPGSTATION_TORU_ENABLED: 'invalid' }), false);
});

test('6項目のいずれかが欠ける場合は無効のままにする', () => {
    const env = { ...completeEnv };
    delete env.EPGSTATION_TORNE_DEVICE_ID;
    assert.equal(resolveTorneClientOptions(env), null);
});

test('完全な管理者環境変数だけからタイムアウト付きクライアント設定を作る', () => {
    assert.deepEqual(resolveTorneClientOptions(completeEnv), {
        credentials: {
            username: 'fixture-user',
            password: 'fixture-password',
            mobileIdAuth: 'fixture-mobile-auth',
            userId: 'fixture-user-id',
            deviceId: 'fixture-device-id',
            version: 'fixture-version',
        },
        timeoutMs: 10_000,
    });
});

test('GUI の暗号化認証情報を解決し、環境変数を優先する', () => {
    const config = { username: 'cipher:user', password: 'cipher:pass', mobileIdAuth: 'cipher:auth', userId: 'cipher:id', deviceId: 'cipher:device', version: 'cipher:version' };
    const crypto = { isEncrypted: value => value.startsWith('cipher:'), decrypt: value => value.slice(7) };
    assert.equal(resolveTorneClientOptions({}, config, crypto)?.credentials.password, 'pass');
    assert.equal(resolveTorneClientOptions({ EPGSTATION_TORNE_USERNAME: 'env' }, config, crypto)?.credentials.username, 'env');
    assert.equal(resolveTorneClientOptions({}, { ...config, enabled: false }, crypto), null);
    assert.equal(resolveTorneClientOptions({}, config, { ...crypto, decrypt: () => { throw new Error('invalid key'); } }), null);
});
