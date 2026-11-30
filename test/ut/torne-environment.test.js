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

test('連携の状態は無効 (disabled) と未設定 (unconfigured) を区別する', () => {
    const { getTorneSetupState } = require('../../dist/model/torne/TorneEnvironment');
    assert.equal(getTorneSetupState(completeEnv), 'ready');
    assert.equal(getTorneSetupState({ ...completeEnv, EPGSTATION_TORU_ENABLED: 'false' }), 'disabled');
    assert.equal(getTorneSetupState({}, { enabled: false }), 'disabled');
    // 有効のまま認証情報が無い・一部欠ける場合は未設定 (従来は無効と区別できなかった)
    assert.equal(getTorneSetupState({}, { enabled: true }), 'unconfigured');
    assert.equal(getTorneSetupState({ EPGSTATION_TORNE_USERNAME: 'only-user' }), 'unconfigured');
    // 復号できない保存値も未設定として扱う (サーバーは起動を続ける)
    const crypto = { isEncrypted: () => true, decrypt: () => { throw new Error('invalid key'); } };
    assert.equal(getTorneSetupState({}, { username: 'enc', enabled: true }, crypto), 'unconfigured');
});

test('isTorneEnabled は ready のときだけ true', () => {
    const { isTorneEnabled } = require('../../dist/model/torne/TorneEnvironment');
    assert.equal(isTorneEnabled({}, { enabled: true }), false);
    assert.equal(isTorneEnabled(completeEnv), true);
});
