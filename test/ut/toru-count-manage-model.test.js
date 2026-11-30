'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
require('reflect-metadata');

const ENV_KEYS = [
    'EPGSTATION_TORU_ENABLED',
    'EPGSTATION_TORNE_USERNAME',
    'EPGSTATION_TORNE_PASSWORD',
    'EPGSTATION_TORNE_MOBILE_ID_AUTH',
    'EPGSTATION_TORNE_USER_ID',
    'EPGSTATION_TORNE_DEVICE_ID',
    'EPGSTATION_TORNE_VERSION',
];
const previousEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
Object.assign(process.env, {
    EPGSTATION_TORU_ENABLED: 'true',
    EPGSTATION_TORNE_USERNAME: 'fixture-user',
    EPGSTATION_TORNE_PASSWORD: 'fixture-password',
    EPGSTATION_TORNE_MOBILE_ID_AUTH: 'fixture-mobile-auth',
    EPGSTATION_TORNE_USER_ID: 'fixture-user-id',
    EPGSTATION_TORNE_DEVICE_ID: 'fixture-device-id',
    EPGSTATION_TORNE_VERSION: 'fixture-version',
});
const ToruCountManageModel = require('../../dist/model/torne/ToruCountManageModel').default;

test.after(() => {
    for (const key of ENV_KEYS) {
        if (previousEnv[key] === undefined) delete process.env[key];
        else process.env[key] = previousEnv[key];
    }
});

test('同時の手動更新は一つの fixture 更新を共有し、次の要求は15分制限になる', async () => {
    let resolveRefresh;
    let refreshCalls = 0;
    let resolveCalled;
    const called = new Promise(resolve => { resolveCalled = resolve; });
    const model = {
        refresh: async () => true,
        refreshManually: () => {
            refreshCalls += 1;
            resolveCalled();
            return new Promise(resolve => { resolveRefresh = resolve; });
        },
        snapshot: () => null,
        serializeCache: () => null,
        restoreCache: () => false,
        rematch: () => undefined,
    };
    const event = { setUpdated: () => undefined, setUpdatedOnce: () => undefined };
    const db = { findAll: async () => [] };
    const manager = new ToruCountManageModel(model, db, db, event);
    const first = manager.refreshManually();
    const second = manager.refreshManually();
    await called;
    assert.equal(refreshCalls, 1);
    resolveRefresh(true);
    assert.deepEqual(await Promise.all([first, second]), [true, true]);
    await assert.rejects(manager.refreshManually(), /ToruRefreshRateLimited/);
});

test('Torne fixture の失敗はエラー詳細を状態やログへ含めない', async () => {
    const model = {
        refresh: async () => false,
        refreshManually: async () => false,
        snapshot: () => null,
        serializeCache: () => null,
        restoreCache: () => false,
        rematch: () => undefined,
    };
    const event = { setUpdated: () => undefined, setUpdatedOnce: () => undefined };
    const db = { findAll: async () => [] };
    const manager = new ToruCountManageModel(model, db, db, event);
    assert.equal(await manager.refreshManually(), false);
    assert.equal(manager.status().lastError, 'refresh failed');
});

test('status は無効と未設定を setupState で区別し、enabled は ready のときだけ true', () => {
    const model = {
        refresh: async () => false,
        refreshManually: async () => false,
        snapshot: () => null,
        serializeCache: () => null,
        restoreCache: () => false,
        rematch: () => undefined,
    };
    const event = { setUpdated: () => undefined, setUpdatedOnce: () => undefined };
    const db = { findAll: async () => [] };
    const configWith = torne => ({ getConfig: () => ({ torne }), getFileConfig: () => ({}) });
    const saved = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
    try {
        // 環境変数を退避し、GUI 側の設定だけで判定させる (EPGSTATION_TORU_ENABLED も含む)
        for (const key of ENV_KEYS) delete process.env[key];

        const ready = new ToruCountManageModel(model, db, db, event, configWith({ enabled: true }), undefined).status();
        assert.equal(ready.setupState, 'unconfigured');
        assert.equal(ready.enabled, false);

        const disabled = new ToruCountManageModel(model, db, db, event, configWith({ enabled: false }), undefined).status();
        assert.equal(disabled.setupState, 'disabled');
        assert.equal(disabled.enabled, false);
    } finally {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }

    const complete = new ToruCountManageModel(model, db, db, event, configWith({ enabled: true }), undefined).status();
    assert.equal(complete.setupState, 'ready');
    assert.equal(complete.enabled, true);
});
