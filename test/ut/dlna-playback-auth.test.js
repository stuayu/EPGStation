'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const ServiceServer = require('../../dist/model/service/ServiceServer').default;
const container = require('../../dist/model/ModelContainer').default;
const { SESSION_COOKIE_NAME } = require('../../dist/model/auth/SessionCookie');

/**
 * 実際の ServiceServer.setAuthGuard() が登録する認証ミドルウェアを取り出す。
 * ポートは開かず、偽の req / res を通して認証判定そのものを検査する。
 */
function buildGuard(anonymousAllowed) {
    const authModel = {
        isEnabled: () => true,
        isAnonymousAllowed: () => anonymousAllowed,
        verify: async token => {
            if (token === 'admin') return { uid: 1, role: 'admin' };
            if (token === 'user') return { uid: 2, role: 'user' };
            return null;
        },
        // 外部プレイヤー用 media token は有効でも DLNA 配信には使わせない
        verifyMediaToken: async token => (token === 'media' ? { uid: 3, role: 'admin' } : null),
    };
    const hadBinding = container.isBound('IAuthModel');
    if (hadBinding) container.unbind('IAuthModel');
    container.bind('IAuthModel').toConstantValue(authModel);
    const handlers = [];
    const fakeServer = {
        app: { use: fn => handlers.push(fn) },
        createUrl: p => p,
        log: { system: { error: () => {} } },
    };
    try {
        ServiceServer.prototype.setAuthGuard.call(fakeServer);
    } finally {
        container.unbind('IAuthModel');
    }
    return handlers[0];
}

async function run(guard, { method = 'GET', url, cookie }) {
    const req = { method, url, headers: cookie ? { cookie: `${SESSION_COOKIE_NAME}=${cookie}` } : {} };
    const res = {
        statusCode: 200,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
    };
    let passed = false;
    await guard(req, res, () => {
        passed = true;
    });
    return { passed, status: passed ? 200 : res.statusCode };
}

const STREAM = '/api/dlna/devices/1/items/2/stream?resource=1';

test('匿名許可の環境でも DLNA 配信の匿名 GET / HEAD は 401 で止まる', async () => {
    const guard = buildGuard(true);
    assert.deepEqual(await run(guard, { url: STREAM }), { passed: false, status: 401 });
    assert.deepEqual(await run(guard, { method: 'HEAD', url: STREAM }), { passed: false, status: 401 });
    // 比較用: 同じ環境で通常の読み取り API は匿名で通る (ガードが全部止めていないこと)
    assert.equal((await run(guard, { url: '/api/programs' })).passed, true);
});

test('media token (クエリ token) では DLNA 配信を開けない', async () => {
    const guard = buildGuard(false);
    assert.deepEqual(await run(guard, { url: `${STREAM}&token=media` }), { passed: false, status: 401 });
    assert.deepEqual(await run(guard, { method: 'HEAD', url: `${STREAM}&token=media` }), {
        passed: false,
        status: 401,
    });
});

test('ログイン済みなら、一般ユーザーも管理者も通る (管理者限定ではない)。不正なトークンは 401', async () => {
    const guard = buildGuard(false);
    assert.deepEqual(await run(guard, { url: STREAM, cookie: 'user' }), { passed: true, status: 200 });
    assert.deepEqual(await run(guard, { url: STREAM, cookie: 'admin' }), { passed: true, status: 200 });
    assert.deepEqual(await run(guard, { url: STREAM, cookie: 'bad' }), { passed: false, status: 401 });
});

test('サーバー圧縮 (m2tsll / hls) とサービス一覧も、一般ユーザーは通り、匿名は匿名許可でも通さない', async () => {
    const guard = buildGuard(true);
    for (const path of ['m2tsll?resource=1', 'hls?resource=1', 'services?resource=1', 'playback']) {
        const url = `/api/dlna/devices/1/items/2/${path}`;
        assert.deepEqual(await run(guard, { url, cookie: 'user' }), { passed: true, status: 200 }, path);
        assert.deepEqual(await run(guard, { url }), { passed: false, status: 401 }, path);
    }
});
