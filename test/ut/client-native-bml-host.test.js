'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');

function load() {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/native/NativeBmlHost.ts'), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
    const module = { exports: {} };
    new Function('require', 'module', 'exports', outputText)(clientRequire, module, module.exports);
    return module.exports;
}

test('NativeBmlHost は on / off / emit で再生状態の通知を配る。off した購読は呼ばない', () => {
    const { default: NativeBmlHost } = load();
    const host = new NativeBmlHost({ id: 'wrap' }, { id: 'media' });
    assert.equal(host.template.videoWrap.id, 'wrap');
    assert.equal(host.template.videoWrapAspect.id, 'media');
    const calls = [];
    const a = () => calls.push('a');
    const b = () => calls.push('b');
    host.on('timeupdate', a);
    host.on('timeupdate', b);
    host.emit('timeupdate');
    host.off('timeupdate', a);
    host.emit('timeupdate');
    host.emit('play');
    assert.deepEqual(calls, ['a', 'b', 'b']);
    host.dispose();
    host.emit('timeupdate');
    assert.deepEqual(calls, ['a', 'b', 'b']);
});

test('ネイティブのデータ放送 (実験的) は既定でオフ。明示的に true にした端末だけで有効。localStorage が使えなくてもオフ', () => {
    const { isNativeDataBroadcastingEnabled, NATIVE_DATA_BROADCASTING_STORAGE_KEY } = load();
    const store = new Map();
    global.localStorage = { getItem: key => (store.has(key) ? store.get(key) : null) };
    assert.equal(isNativeDataBroadcastingEnabled(), false);
    store.set(NATIVE_DATA_BROADCASTING_STORAGE_KEY, 'false');
    assert.equal(isNativeDataBroadcastingEnabled(), false);
    store.set(NATIVE_DATA_BROADCASTING_STORAGE_KEY, 'true');
    assert.equal(isNativeDataBroadcastingEnabled(), true);
    global.localStorage = { getItem: () => { throw new Error('blocked'); } };
    assert.equal(isNativeDataBroadcastingEnabled(), false);
    delete global.localStorage;
});
