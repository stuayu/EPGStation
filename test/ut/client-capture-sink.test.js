'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const CLIENT_SRC = path.resolve(__dirname, '../../client/src');

const cache = new Map();
function loadTs(file) {
    const abs = path.resolve(file);
    if (cache.has(abs)) return cache.get(abs).exports;
    const source = fs.readFileSync(abs, 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const mod = { exports: {} };
    cache.set(abs, mod);
    const resolveModule = id => {
        const base = id.startsWith('@/') ? path.join(CLIENT_SRC, id.slice(2)) : path.resolve(path.dirname(abs), id);
        for (const candidate of [`${base}.ts`, path.join(base, 'index.ts')]) {
            if (fs.existsSync(candidate)) return candidate;
        }
        throw new Error(`cannot resolve ${id} from ${abs}`);
    };
    const req = id => (id.startsWith('.') || id.startsWith('@/') ? loadTs(resolveModule(id)) : clientRequire(id));
    new Function('require', 'module', 'exports', outputText)(req, mod, mod.exports);
    return mod.exports;
}

const { CaptureManager } = loadTs(path.resolve(__dirname, '../../client/src/util/capture/CaptureManager.ts'));
const { CaptureServerSink } = loadTs(path.resolve(__dirname, '../../client/src/model/api/captures/CaptureServerSink.ts'));

// SOF0 を持つ最小の JPEG (再圧縮せず EXIF だけを挿入する経路に入る)
const jpegBytes = () => Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x20, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);

const snapshot = {
    source: 'live',
    capturedAtMs: Date.parse('2026-11-28T12:00:00Z'),
    playbackPositionSec: null,
    program: null,
    channelName: 'テスト局',
};

const request = () => ({
    frame: new Blob([jpegBytes()], { type: 'image/jpeg' }),
    layers: [],
    snapshot,
    output: { format: 'jpeg', embedMetadata: true, software: 'EPGStation test' },
});

test('sink が無い CaptureManager は保存せず、serverSave も付けない', async () => {
    const result = await new CaptureManager().capture(request());
    assert.equal(result.serverSave, undefined);
    assert.equal(result.mimeType, 'image/jpeg');
});

test('sink を渡すと撮影結果を渡して保存し、保存の成功を serverSave に残す', async () => {
    const saved = [];
    const sink = { save: async result => saved.push(result) };
    const result = await new CaptureManager(undefined, { sink }).capture(request());
    assert.equal(saved.length, 1);
    assert.equal(saved[0], result);
    assert.deepEqual(result.serverSave, { saved: true, error: null });
});

test('保存に失敗しても撮影結果は返し、理由を serverSave に残す', async () => {
    const originalWarn = console.warn;
    console.warn = () => undefined;
    try {
        const sink = { save: async () => Promise.reject(new Error('offline')) };
        const result = await new CaptureManager(undefined, { sink }).capture(request());
        assert.equal(result.mimeType, 'image/jpeg');
        assert.deepEqual(result.serverSave, { saved: false, error: 'offline' });
    } finally {
        console.warn = originalWarn;
    }
});

test('CaptureServerSink は撮影結果を EXIF 付きの画像ファイルとして登録 API へ渡す', async () => {
    const uploads = [];
    const apiModel = {
        upload: async (file, captionText) => {
            uploads.push({ name: file.name, type: file.type, size: file.size, captionText });
            return { capture: {}, isNew: true };
        },
    };
    const result = await new CaptureManager().capture(request());
    await new CaptureServerSink(apiModel).save(result);
    assert.deepEqual(uploads, [{ name: 'capture.jpg', type: 'image/jpeg', size: result.blob.size, captionText: null }]);
});
