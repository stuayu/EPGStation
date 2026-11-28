'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/platform/nativePlayerSettingsUtils.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const { normalizeNativePlayerSettings, shouldUseNativePlayer, DEFAULT_NATIVE_PLAYER_SETTINGS, NATIVE_PLAYER_SETTINGS_KEY } = loaded.exports;

test('既定値は無効 (実験的機能は利用者が明示的に有効にする)', () => {
    assert.deepEqual(DEFAULT_NATIVE_PLAYER_SETTINGS, { enabled: false });
    assert.equal(NATIVE_PLAYER_SETTINGS_KEY, 'epgstation.platform.nativePlayer');
});

test('保存値が不正・欠落のときは無効に戻す', () => {
    for (const value of [null, undefined, 'x', 1, true, [], {}, { enabled: 'yes' }]) {
        assert.deepEqual(normalizeNativePlayerSettings(value), { enabled: false });
    }
    assert.deepEqual(normalizeNativePlayerSettings({ enabled: true }), { enabled: true });
});

test('ネイティブプレイヤーはアプリ内・設定 ON・ライブのときだけ使う', () => {
    const on = { isNativeApp: true, enabled: true, isLive: true };
    assert.equal(shouldUseNativePlayer(on), true);
    assert.equal(shouldUseNativePlayer({ ...on, isNativeApp: false }), false);
    assert.equal(shouldUseNativePlayer({ ...on, enabled: false }), false);
    assert.equal(shouldUseNativePlayer({ ...on, isLive: false }), false);
});
