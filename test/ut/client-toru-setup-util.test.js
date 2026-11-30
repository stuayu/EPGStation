'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');

const SETTINGS_LINK = { path: '/settings/system', query: { tab: 'config', keyword: 'トル数' } };

test('未設定は管理者にだけ設定画面への導線を出し、一般ユーザーには出さない', async () => {
    const u = await import('../../client/src/util/ToruSetupUtil.mjs');
    const admin = u.resolveToruSetupGuide({ enabled: false, setupState: 'unconfigured' }, true);
    assert.equal(admin.linkText, 'サーバー設定を開く');
    assert.deepEqual(admin.linkTo, SETTINGS_LINK);
    assert.match(admin.message, /未設定/);

    const user = u.resolveToruSetupGuide({ enabled: false, setupState: 'unconfigured' }, false);
    assert.equal(user.linkText, null);
    assert.equal(user.linkTo, null);
    assert.match(user.message, /管理者/);
});

test('無効は「未設定」と文言を分け、準備の済んだ状態では案内を出さない', async () => {
    const u = await import('../../client/src/util/ToruSetupUtil.mjs');
    const disabled = u.resolveToruSetupGuide({ enabled: false, setupState: 'disabled' }, true);
    assert.equal(disabled.message, 'トル数機能は無効になっています。');
    assert.deepEqual(disabled.linkTo, SETTINGS_LINK);
    assert.equal(u.resolveToruSetupGuide({ enabled: true, setupState: 'ready' }, true), null);
    assert.equal(u.resolveToruSetupGuide(null, true), null);
});

test('setupState が無い古い応答は enabled で判定する', async () => {
    const u = await import('../../client/src/util/ToruSetupUtil.mjs');
    assert.equal(u.resolveToruSetupGuide({ enabled: false }, true).message, 'トル数機能は無効になっています。');
    assert.equal(u.resolveToruSetupGuide({ enabled: true }, true), null);
});

test('取得失敗の導線は権限がある人にだけ出す', async () => {
    const u = await import('../../client/src/util/ToruSetupUtil.mjs');
    assert.deepEqual(u.resolveToruErrorLink(true), { linkText: 'トル数の設定を確認', linkTo: SETTINGS_LINK });
    assert.equal(u.resolveToruErrorLink(false), null);
});

test('サーバー設定を開けるのは機能が有効で、認証無効または管理者のときだけ', async () => {
    const a = await import('../../client/src/util/ServerSettingsAccess.mjs');
    const on = { featureFlags: {} };
    assert.equal(a.isServerSettingsOpenable(null, { enabled: false }), false);
    assert.equal(a.isServerSettingsOpenable({ featureFlags: { systemSettings: false } }, { enabled: false }), false);
    assert.equal(a.isServerSettingsOpenable(on, { enabled: false }), true);
    assert.equal(a.isServerSettingsOpenable(on, { enabled: true, user: { role: 'admin' } }), true);
    assert.equal(a.isServerSettingsOpenable(on, { enabled: true, user: { role: 'user' } }), false);
    assert.equal(a.isServerSettingsOpenable(on, null), false);
});

test('設定の検索はセクション名に一致したら入力欄をすべて残し、欄単体の一致は欄ごとに絞る', async () => {
    const s = await import('../../client/src/util/ConfigSearchUtil.mjs');
    const section = { key: 'torne', label: 'トル数 (Torne)' };
    const fields = [
        { path: 'torne.enabled', label: 'トル数連携を有効にする' },
        { path: 'torne.username', label: 'ユーザー名' },
        { path: 'torne.password', label: 'パスワード' },
    ];
    // 「トル数」はセクション名に一致するので、認証情報の欄も隠れない
    assert.equal(s.fieldsMatchingKeyword(section, fields, 'トル数').length, 3);
    assert.equal(s.fieldsMatchingKeyword(section, fields, 'torne').length, 3);
    // 無関係な語では欄単位で絞る
    assert.deepEqual(s.fieldsMatchingKeyword({ key: 'power', label: '省電力' }, fields, 'ユーザー').map(f => f.path), ['torne.username']);
    assert.equal(s.fieldsMatchingKeyword(section, fields, '  ').length, 3);
    assert.equal(s.fieldsMatchingKeyword({ key: 'power', label: '省電力' }, fields, '存在しない語').length, 0);
});
