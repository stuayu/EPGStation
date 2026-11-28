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

test('ネイティブ撮影と保存・共有の引数と結果をそのまま渡す', async () => {
    const options = { format: 'jpeg', maxWidth: 1920 };
    const result = { dataUrl: 'data:image/jpeg;base64,AA==', width: 1920, height: 1080, positionSec: 10, scaled: false };
    const frame = load('NativePlayer', true, { EpgsNativePlayer: { captureFrame: async value => { assert.deepEqual(value, options); return result; } } });
    assert.equal(await frame.captureNativeFrame(options), result);
    const image = { dataUrl: result.dataUrl, fileName: 'capture.jpg' };
    const share = load('EpgsShare', true, { EpgsShare: {
        saveImage: async value => { assert.deepEqual(value, image); return { uri: 'content://image' }; },
        shareImage: async value => { assert.deepEqual(value, image); return { completed: true }; },
    } });
    assert.deepEqual(await share.EpgsShare.saveImage(image), { uri: 'content://image' });
    assert.deepEqual(await share.EpgsShare.shareImage(image), { completed: true });
});

test('Web ではネイティブ撮影・保存・共有が失敗として返る', async () => {
    const frame = load('NativePlayer', false);
    const share = load('EpgsShare', false).EpgsShare;
    await assert.rejects(frame.captureNativeFrame(), /unavailable/);
    await assert.rejects(share.saveImage({ dataUrl: '', fileName: '' }), /unavailable/);
    await assert.rejects(share.shareImage({ dataUrl: '', fileName: '' }), /unavailable/);
});
