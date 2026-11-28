'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const load = (relativePath) => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util', relativePath), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const loaded = { exports: {} };
    new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
    return loaded.exports;
};
const { formatNativeTime } = load('NativeTimeFormat.ts');
const { describeCaptureError } = load('NativeCaptureErrorUtil.ts');

test('操作バーの時刻は 1 時間未満を m:ss で出す', () => {
    assert.equal(formatNativeTime(0), '0:00');
    assert.equal(formatNativeTime(65.9), '1:05');
    assert.equal(formatNativeTime(59 * 60 + 59), '59:59');
});

test('1 時間以上は h:mm:ss で出す', () => {
    assert.equal(formatNativeTime(3600), '1:00:00');
    assert.equal(formatNativeTime(3725), '1:02:05');
});

test('負の値・NaN・Infinity は 0 として扱う', () => {
    assert.equal(formatNativeTime(-5), '0:00');
    assert.equal(formatNativeTime(Number.NaN), '0:00');
    assert.equal(formatNativeTime(Number.POSITIVE_INFINITY), '0:00');
});

test('キャプチャ失敗の理由は既知の文言へ置き換え、それ以外は内容をそのまま出す', () => {
    assert.equal(describeCaptureError({ code: 'NOT_READY', message: 'x' }), '映像の準備ができていません');
    assert.equal(describeCaptureError(new Error('Photo permission denied')), '写真へのアクセスが許可されていません');
    assert.equal(describeCaptureError(new Error('PixelCopy failed')), '映像フレームの取得に失敗しました');
    assert.equal(describeCaptureError(new Error('other')), 'other');
    assert.equal(describeCaptureError('plain'), 'plain');
});
