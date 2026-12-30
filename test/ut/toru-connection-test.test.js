'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');

const { TorneRequestFailure, classifyTorneRequestFailure } = require('../../dist/model/torne/TorneClient');
const ToruConnectionTestModule = require('../../dist/model/torne/ToruConnectionTestModel');
const { decideToruTestAccess } = require('../../dist/model/service/api/schedules/toru-test');
const { isAdminApiPath } = require('../../dist/model/auth/AuthGuard');

const ToruConnectionTestModel = ToruConnectionTestModule.default;
const MIN_INTERVAL = ToruConnectionTestModule.TORU_CONNECTION_TEST_MIN_INTERVAL_MS;
const MASKED = '********';
const VALID_PAYLOAD = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0]);
const ENV_NAMES = [
    'EPGSTATION_TORNE_USERNAME',
    'EPGSTATION_TORNE_PASSWORD',
    'EPGSTATION_TORNE_MOBILE_ID_AUTH',
    'EPGSTATION_TORNE_USER_ID',
    'EPGSTATION_TORNE_DEVICE_ID',
    'EPGSTATION_TORNE_VERSION',
];

// 保存済みの値 (暗号化されている想定。fakeCrypto で復号する)
const SAVED = {
    username: 'enc:saved-user',
    password: 'enc:saved-pass',
    mobileIdAuth: 'enc:saved-mobile',
    userId: 'enc:saved-uid',
    deviceId: 'enc:saved-device',
    version: 'enc:saved-version',
};
const fakeCrypto = {
    isEncrypted: value => value.startsWith('enc:'),
    decrypt: value => value.slice(4),
};

function withoutEnv(fn) {
    return async () => {
        const saved = ENV_NAMES.map(name => [name, process.env[name]]);
        for (const name of ENV_NAMES) delete process.env[name];
        try {
            await fn();
        } finally {
            for (const [name, value] of saved) {
                if (value === undefined) delete process.env[name];
                else process.env[name] = value;
            }
        }
    };
}

function makeModel({ torne = SAVED, fetchRegion } = {}) {
    const calls = [];
    const model = new ToruConnectionTestModel({ getConfig: () => ({ torne }) }, fakeCrypto);
    model.clientFactory = options => {
        calls.push(options);
        return {
            fetchRegion: async (...args) => {
                calls.push({ fetchArgs: args });
                return fetchRegion ? fetchRegion(...args) : VALID_PAYLOAD;
            },
        };
    };
    return { model, calls };
}

test('伏せ字と未送信の項目は保存済みの値を使い、入力された値はそのまま使う', withoutEnv(async () => {
    const { model, calls } = makeModel();
    const result = await model.test({
        username: 'typed-user',
        password: MASKED,
        mobileIdAuth: MASKED,
        userId: undefined,
    });
    assert.deepEqual(result, { result: 'success', reason: 'ok' });
    const options = calls[0];
    assert.equal(options.credentials.username, 'typed-user');
    assert.equal(options.credentials.password, 'saved-pass');
    assert.equal(options.credentials.mobileIdAuth, 'saved-mobile');
    assert.equal(options.credentials.userId, 'saved-uid');
    assert.equal(options.credentials.deviceId, 'saved-device');
    assert.equal(options.credentials.version, 'saved-version');
}));

test('地域と日数は固定で、利用者が指定した値は使わない', withoutEnv(async () => {
    const { model, calls } = makeModel();
    await model.test({ username: 'x', password: 'x', mobileIdAuth: 'x', userId: 'x', deviceId: 'x', version: 'x', url: 'https://example.invalid' });
    const fetch = calls.find(c => c.fetchArgs !== undefined);
    assert.equal(fetch.fetchArgs[0], 23);
    assert.equal(fetch.fetchArgs[2], 1);
    assert.equal(fetch.fetchArgs[1] instanceof Date, true);
}));

test('空文字の入力と、保存済みも入力もない項目は未入力として試さない', withoutEnv(async () => {
    const { model, calls } = makeModel({ torne: { ...SAVED, password: undefined } });
    await assert.rejects(model.test({ username: '' }), /ToruConnectionTestCredentialsMissing/);
    // 間隔制限を避けるため、次の確認は別のモデルで行う
    const again = makeModel({ torne: { ...SAVED, password: undefined } });
    await assert.rejects(again.model.test({ password: MASKED }), /ToruConnectionTestCredentialsMissing/);
    assert.equal(calls.length + again.calls.length, 0, 'Torne へ要求を送ってはならない');
}));

test('失敗の種類を 成功 / 認証失敗 / 通信失敗 と理由の種類へ写す', withoutEnv(async () => {
    const cases = [
        [new TorneRequestFailure('auth'), { result: 'auth_failed', reason: 'credentials_rejected' }],
        [new TorneRequestFailure('timeout'), { result: 'network_failed', reason: 'timeout' }],
        [new TorneRequestFailure('http'), { result: 'network_failed', reason: 'http_error' }],
        [new TorneRequestFailure('connection'), { result: 'network_failed', reason: 'connection_failed' }],
        [new Error('unexpected'), { result: 'network_failed', reason: 'connection_failed' }],
    ];
    for (const [error, expected] of cases) {
        const { model } = makeModel({ fetchRegion: async () => { throw error; } });
        // 間隔制限を避けるため毎回新しいモデルを使う
        assert.deepEqual(await model.test({}), expected);
    }
}));

test('応答を解析できない場合は通信失敗 (invalid_response) とする', withoutEnv(async () => {
    const { model } = makeModel({ fetchRegion: async () => Buffer.from([0, 1]) });
    assert.deepEqual(await model.test({}), { result: 'network_failed', reason: 'invalid_response' });
}));

test('連続した試行と並行の試行は間隔制限で止める', withoutEnv(async () => {
    const { model } = makeModel();
    await model.test({});
    await assert.rejects(model.test({}), /ToruConnectionTestRateLimited/);

    let release;
    const hold = new Promise(resolve => { release = resolve; });
    const slow = makeModel({ fetchRegion: async () => { await hold; return VALID_PAYLOAD; } }).model;
    const first = slow.test({});
    await assert.rejects(slow.test({}), /ToruConnectionTestRateLimited/);
    release();
    assert.deepEqual(await first, { result: 'success', reason: 'ok' });
    assert.equal(MIN_INTERVAL >= 30_000, true);
}));

test('資格情報は応答にもログにも出ない (例外の文面も含む)', withoutEnv(async () => {
    const typed = 'TYPED-SECRET-7731';
    const { model } = makeModel({
        fetchRegion: async () => {
            throw new Error(`server echoed ${typed}`);
        },
    });
    const logged = [];
    const originals = ['log', 'info', 'warn', 'error', 'debug'].map(name => [name, console[name]]);
    for (const [name] of originals) console[name] = (...args) => logged.push(args.map(String).join(' '));
    let response;
    try {
        response = await model.test({ password: typed, username: 'u' });
    } finally {
        for (const [name, fn] of originals) console[name] = fn;
    }
    const serialized = JSON.stringify(response);
    assert.equal(serialized.includes(typed), false);
    assert.equal(serialized.includes('saved-pass'), false);
    assert.deepEqual(Object.keys(response).sort(), ['reason', 'result']);
    assert.equal(logged.some(line => line.includes(typed) || line.includes('saved-pass')), false);
}));

test('復号できない保存値は未設定として扱い、例外の文面を出さない', withoutEnv(async () => {
    const throwingCrypto = { isEncrypted: () => true, decrypt: () => { throw new Error('bad key'); } };
    const model = new ToruConnectionTestModel({ getConfig: () => ({ torne: SAVED }) }, throwingCrypto);
    model.clientFactory = () => { throw new Error('must not be called'); };
    await assert.rejects(model.test({}), /ToruConnectionTestCredentialsMissing/);
}));

test('TorneClient の失敗分類は HTTP 状態と通信の種類だけで決める', () => {
    assert.equal(classifyTorneRequestFailure({ isAxiosError: true, response: { status: 401 } }), 'auth');
    assert.equal(classifyTorneRequestFailure({ isAxiosError: true, response: { status: 403 } }), 'auth');
    assert.equal(classifyTorneRequestFailure({ isAxiosError: true, response: { status: 500 } }), 'http');
    assert.equal(classifyTorneRequestFailure({ isAxiosError: true, code: 'ECONNABORTED' }), 'timeout');
    assert.equal(classifyTorneRequestFailure({ isAxiosError: true, code: 'ECONNREFUSED' }), 'connection');
    assert.equal(classifyTorneRequestFailure(new Error('x')), 'connection');
    assert.equal(new TorneRequestFailure('auth').message, 'Torne count request failed');
});

test('接続テストは認証無効なら許可し、認証有効時は管理者だけ、機能無効は 404', () => {
    const admin = { role: 'admin' };
    assert.equal(decideToruTestAccess({ authEnabled: true, user: admin, systemSettingsEnabled: true }), null);
    assert.equal(decideToruTestAccess({ authEnabled: false, user: null, systemSettingsEnabled: true }), null);
    assert.deepEqual(decideToruTestAccess({ authEnabled: true, user: null, systemSettingsEnabled: true }), { code: 401, message: 'Unauthorized' });
    assert.deepEqual(decideToruTestAccess({ authEnabled: true, user: { role: 'user' }, systemSettingsEnabled: true }), { code: 403, message: 'Forbidden' });
    assert.deepEqual(decideToruTestAccess({ authEnabled: true, user: admin, systemSettingsEnabled: false }), { code: 404, message: 'SystemSettingsFeatureIsDisabled' });
    assert.deepEqual(decideToruTestAccess({ authEnabled: false, user: null, systemSettingsEnabled: false }), { code: 404, message: 'SystemSettingsFeatureIsDisabled' });
});

test('接続テストのパスは管理者 API として判定される', () => {
    assert.equal(isAdminApiPath('/schedules/toru-test', 'POST'), true);
    assert.equal(isAdminApiPath('/schedules/toru-status', 'GET'), false);
});
