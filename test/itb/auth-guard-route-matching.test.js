'use strict';
// 認証ガードの判定が、Express が実際にハンドラへ届けるパスと食い違わないこと
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const container = require('../../dist/model/ModelContainer').default;
const ServiceServer = require('../../dist/model/service/ServiceServer').default;

async function start(t) {
    const authModel = {
        isEnabled: () => true,
        isAnonymousAllowed: () => false,
        verify: async token => (token === 'admin' || token === 'user' ? { role: token, uid: 1 } : null),
        verifyMediaToken: async () => null,
    };
    container.bind('IAuthModel').toConstantValue(authModel);
    t.after(() => container.unbind('IAuthModel'));
    const server = Object.create(ServiceServer.prototype);
    server.app = express();
    server.createUrl = url => url;
    server.setAuthGuard();
    const ok = (req, res) => res.status(200).json({});
    server.app.post('/api/recording-results/:sessionId/continuation-merge', ok);
    server.app.get('/api/recording-results/:sessionId/continuation-merge', ok);
    server.app.get('/api/settings/system', ok);
    server.app.use('/thumbnail', ok);
    const listener = server.app.listen(0, '127.0.0.1');
    await new Promise(resolve => listener.once('listening', resolve));
    t.after(() => listener.close());
    const { SESSION_COOKIE_NAME } = require('../../dist/model/auth/SessionCookie');
    return async (method, path, role) => {
        const headers = role ? { cookie: `${SESSION_COOKIE_NAME}=${role}` } : {};
        return (await fetch(`http://127.0.0.1:${listener.address().port}${path}`, { method, headers })).status;
    };
}

test('分割録画の結合開始は管理者だけ。パスの大文字小文字で認証を抜けられない', async t => {
    const call = await start(t);
    const merge = '/api/recording-results/1/continuation-merge';
    for (const path of [merge, merge + '/', merge.replace('/1/', '/%31/'), '/api/Recording-Results/1/Continuation-Merge', '/API' + merge.slice(4)]) {
        assert.equal(await call('POST', path), 401, path);
        assert.equal(await call('POST', path, 'user'), 403, path);
        assert.equal(await call('POST', path, 'admin'), 200, path);
    }
    // 状態の参照はログイン利用者に残す
    assert.equal(await call('GET', merge, 'user'), 200);
    for (const path of ['/API/settings/system', '/api/Settings/system']) {
        assert.equal(await call('GET', path), 401, path);
        assert.equal(await call('GET', path, 'user'), 403, path);
    }
    for (const path of ['/thumbnail/1.jpg', '/Thumbnail/1.jpg']) {
        assert.equal(await call('GET', path), 401, path);
    }
});
