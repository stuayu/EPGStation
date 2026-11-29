'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/LiveStreamRecoveryUtil.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const { shouldRecoverLiveStream, getLiveStreamRetryDelay } = loaded.exports;
const base = { isLive: true, paused: false, leaving: false, changing: false, online: true, trigger: 'mpegts-complete' };

test('再接続は視聴中のオンラインのライブだけで発動する', () => {
    assert.equal(shouldRecoverLiveStream(base), true);
    for (const override of [{ isLive: false }, { paused: true }, { leaving: true }, { changing: true }, { online: false }]) {
        assert.equal(shouldRecoverLiveStream({ ...base, ...override }), false);
    }
    for (const trigger of ['mpegts-fatal-network', 'hls-fatal']) assert.equal(shouldRecoverLiveStream({ ...base, trigger }), true);
});

test('診断は現在の generation の上流終了とエンコーダ終了のみ採用する', () => {
    const diag = { ...base, trigger: 'stream-stopped', currentGeneration: 3, diagnosticGeneration: 3, diagnosticReason: 'upstream-end' };
    assert.equal(shouldRecoverLiveStream(diag), true);
    assert.equal(shouldRecoverLiveStream({ ...diag, diagnosticReason: 'encoder-exit' }), true);
    assert.equal(shouldRecoverLiveStream({ ...diag, diagnosticReason: 'client-close' }), false);
    assert.equal(shouldRecoverLiveStream({ ...diag, diagnosticGeneration: 2 }), false);
    assert.equal(shouldRecoverLiveStream({ ...diag, diagnosticGeneration: undefined, currentGeneration: undefined }), false);
});

test('枯渇は 5 秒継続した場合のみ再接続する', () => {
    const underrun = { ...base, trigger: 'buffer-underrun' };
    assert.equal(shouldRecoverLiveStream({ ...underrun, underrunDurationMs: 4999 }), false);
    assert.equal(shouldRecoverLiveStream({ ...underrun, underrunDurationMs: 5000 }), true);
    assert.equal(shouldRecoverLiveStream(underrun), false);
});

test('再試行間隔は指数増加しジッターと 15 秒上限を保つ', () => {
    assert.deepEqual(Array.from({ length: 8 }, (_, i) => getLiveStreamRetryDelay(i + 1, 0)), [500, 1000, 2000, 4000, 8000, 12500, 12500, 12500]);
    assert.equal(getLiveStreamRetryDelay(1, 1), 600);
    assert.equal(getLiveStreamRetryDelay(5, 0.5), 8800);
    assert.equal(getLiveStreamRetryDelay(6, 1), 15000);
    assert.equal(getLiveStreamRetryDelay(20, 0.5), 13750);
    assert.equal(getLiveStreamRetryDelay(0, -1), 500);
    assert.equal(getLiveStreamRetryDelay(1, 2), 600);
});
