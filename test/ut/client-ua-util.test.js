'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');

function load(userAgent) {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/UaUtil.ts'), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
    const module = { exports: {} };
    Object.defineProperty(global, 'navigator', { value: { userAgent }, configurable: true, writable: true });
    global.document = {};
    new Function('require', 'module', 'exports', outputText)(clientRequire, module, module.exports);
    return module.exports.default ?? module.exports.UaUtil ?? module.exports;
}

const WKWEBVIEW = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const IOS_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1';
const IOS_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1';
const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const ANDROID_WEBVIEW = 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36';

test('iOS アプリの WKWebView (UA に Safari の語が無い) も Safari 相当として扱い、ネイティブ HLS を使えるようにする', () => {
    const ua = load(WKWEBVIEW);
    assert.equal(ua.isiOSWebView(), true);
    assert.equal(ua.isSafari(), true);
    assert.equal(ua.isiOS(), true);
});

test('通常の Safari は従来どおり。iOS の Chrome (CriOS) は WebView ではなく、従来どおり Safari 扱い (UA に Safari を含み Chrome の語が無い)', () => {
    assert.equal(load(IOS_SAFARI).isiOSWebView(), false);
    assert.equal(load(IOS_SAFARI).isSafari(), true);
    assert.equal(load(MAC_SAFARI).isSafari(), true);
    assert.equal(load(MAC_SAFARI).isiOSWebView(), false);
    assert.equal(load(IOS_CHROME).isiOSWebView(), false);
    assert.equal(load(IOS_CHROME).isSafari(), true);
});

test('Android の WebView・Chrome は Safari 扱いにしない', () => {
    const ua = load(ANDROID_WEBVIEW);
    assert.equal(ua.isiOSWebView(), false);
    assert.equal(ua.isSafari(), false);
});
