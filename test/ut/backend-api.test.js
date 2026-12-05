'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const BackendApiModel = require('../../dist/model/api/backend/BackendApiModel').default;
const BackendRegistry = require('../../dist/model/backend/BackendRegistry').default;
const { isAdminApiPath, isAnonymousApiRequestAllowed } = require('../../dist/model/auth/AuthGuard');

test('バックエンド一覧は接続先の認証情報を伏せ、監視状態を返す', () => {
    const config = { mirakurunPath: 'http://alice:secret@localhost:40772/', backends: [] };
    const registry = new BackendRegistry([{ id: 'default', kind: 'mirakurun' }], { getConfig: () => config });
    const monitor = { getSnapshot: id => ({ backendId: id, health: 'healthy' }) };
    const result = new BackendApiModel(registry, monitor).getBackends();
    assert.equal(result.length, 1);
    assert.equal(result[0].runtime.backendId, 'default');
    assert.doesNotMatch(JSON.stringify(result), /alice|secret/);
});

test('バックエンド一覧は管理者以外の匿名アクセスを許さない', () => {
    assert.equal(isAdminApiPath('/backends'), true);
    assert.equal(isAdminApiPath('/backends/other'), true);
    assert.equal(isAdminApiPath('/backends-extra'), false);
    assert.equal(isAnonymousApiRequestAllowed('GET', true, isAdminApiPath('/backends')), false);
});

test('転送・DTCP 認証情報の API は管理者限定。DLNA は管理者限定ではなくログイン必須', () => {
    const { isAdminApiPath: check, isLoginRequiredApiPath } = require('../../dist/model/auth/AuthGuard');
    for (const p of ['/transfers', '/transfers/1/cancel', '/dtcp/credentials', '/backends', '/captures/rebuild']) {
        assert.equal(check(p), true, p);
    }
    for (const p of ['/dlna/devices', '/dlna/status']) {
        assert.equal(check(p), false, p);
        assert.equal(isLoginRequiredApiPath(p), true, p);
    }
    assert.equal(check('/captures'), false);
});
