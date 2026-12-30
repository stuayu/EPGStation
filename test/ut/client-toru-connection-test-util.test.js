'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');

test('接続テストの入力は torne の 6 項目だけを、表示値のまま作る', async () => {
    const u = await import('../../client/src/util/ToruConnectionTestUtil.mjs');
    const fields = [
        { path: 'torne.enabled' },
        { path: 'torne.username' },
        { path: 'torne.password' },
        { path: 'torne.mobileIdAuth' },
        { path: 'torne.userId' },
        { path: 'torne.deviceId' },
        { path: 'torne.version' },
    ];
    const shown = { 'torne.enabled': true, 'torne.username': 'typed', 'torne.password': '********', 'torne.mobileIdAuth': undefined };
    const body = u.buildToruTestCredentials(fields, field => shown[field.path]);
    // 伏せ字は送る (サーバーが保存済みの値へ置き換える)。未設定の項目は送らない
    assert.deepEqual(body, { username: 'typed', password: '********' });
});

test('接続テストの結果は種類と理由だけの文言になり、値を含まない', async () => {
    const u = await import('../../client/src/util/ToruConnectionTestUtil.mjs');
    assert.deepEqual(u.describeToruTestResult({ result: 'success', reason: 'ok' }), { type: 'success', text: '接続できました。' });
    assert.equal(u.describeToruTestResult({ result: 'auth_failed', reason: 'credentials_rejected' }).type, 'error');
    assert.match(u.describeToruTestResult({ result: 'auth_failed', reason: 'credentials_rejected' }).text, /認証に失敗/);
    assert.match(u.describeToruTestResult({ result: 'network_failed', reason: 'timeout' }).text, /応答がありません/);
    // 未知の理由は通信失敗として扱う
    assert.match(u.describeToruTestResult({ result: 'network_failed', reason: 'something' }).text, /接続できません/);
});

test('API のエラーは HTTP 状態だけで文言を決め、例外の文面は使わない', async () => {
    const u = await import('../../client/src/util/ToruConnectionTestUtil.mjs');
    assert.match(u.describeToruTestError(400).text, /認証情報を入力/);
    assert.match(u.describeToruTestError(403).text, /管理者だけ/);
    assert.doesNotMatch(u.describeToruTestError(403).text, /認証が無効な環境では実行できません/);
    assert.match(u.describeToruTestError(429).text, /少し待って/);
    assert.equal(u.describeToruTestError(null).text, '接続テストを実行できませんでした。');
});
