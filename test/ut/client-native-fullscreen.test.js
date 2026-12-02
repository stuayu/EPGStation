'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');

function load(name, native, plugins = {}) {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/platform', `${name}.ts`), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
    const mod = { exports: {} };
    const mockRequire = id => id === '@capacitor/core' ? {
        Capacitor: { isNativePlatform: () => native },
        registerPlugin: pluginName => plugins[pluginName],
    } : clientRequire(id);
    new Function('require', 'module', 'exports', outputText)(mockRequire, mod, mod.exports);
    return mod.exports;
}

test('全画面の出入りをネイティブへ渡し、未対応の古いアプリでは例外にせず何もしない', async () => {
    const calls = [];
    const supported = load('NativePlayer', true, { EpgsNativePlayer: { setFullscreen: async value => { calls.push(value); } } });
    await supported.setNativeFullscreen(true);
    await supported.setNativeFullscreen(false);
    assert.deepEqual(calls, [{ enabled: true }, { enabled: false }]);

    // 古いアプリのプラグインには setFullscreen が無い (呼ぶと TypeError / reject)
    const legacy = load('NativePlayer', true, { EpgsNativePlayer: {} });
    await legacy.setNativeFullscreen(true);
    const rejecting = load('NativePlayer', true, { EpgsNativePlayer: { setFullscreen: async () => { throw new Error('not implemented'); } } });
    await rejecting.setNativeFullscreen(true);

    // Web では何もしない
    await load('NativePlayer', false).setNativeFullscreen(true);
});
