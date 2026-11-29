'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { isTorneEnabled, resolveTorneClientOptions } = require('../../dist/model/torne/TorneEnvironment');

const completeEnv = {
    EPGSTATION_TORU_ENABLED: 'true',
    EPGSTATION_TORNE_USERNAME: 'fixture-user',
    EPGSTATION_TORNE_PASSWORD: 'fixture-password',
    EPGSTATION_TORNE_MOBILE_ID_AUTH: 'fixture-mobile-auth',
    EPGSTATION_TORNE_USER_ID: 'fixture-user-id',
    EPGSTATION_TORNE_DEVICE_ID: 'fixture-device-id',
    EPGSTATION_TORNE_VERSION: 'fixture-version',
};

test('明示的な有効化が無ければ資格情報が揃っていてもクライアント設定を作らない', () => {
    assert.equal(resolveTorneClientOptions({ ...completeEnv, EPGSTATION_TORU_ENABLED: 'false' }), null);
    assert.equal(isTorneEnabled({ ...completeEnv, EPGSTATION_TORU_ENABLED: undefined }), false);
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
