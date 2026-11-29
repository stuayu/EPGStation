'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');

/** TS ソースを CommonJS として評価する。相対 import は与えた解決先から読む */
const loadTs = (file, resolveRequire) => {
    const source = fs.readFileSync(file, 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const loaded = { exports: {} };
    new Function('require', 'module', 'exports', outputText)(resolveRequire, loaded, loaded.exports);

    return loaded.exports;
};

// NativeReloadIntentUtil は ../../../src/util/PlaybackPauseIntentUtil を import するため、その 1 本だけを差し替える
const pauseIntentPath = path.resolve(__dirname, '../../src/util/PlaybackPauseIntentUtil.ts');
const pauseIntent = loadTs(pauseIntentPath, clientRequire);
const reloadRequire = (id) => {
    if (id.endsWith('PlaybackPauseIntentUtil')) return pauseIntent;

    return clientRequire(id);
};
const intent = loadTs(path.resolve(__dirname, '../../client/src/util/NativeReloadIntentUtil.ts'), reloadRequire);
const { resolveNativeAutoplay, resolveRetryPosition, shouldAcceptRetry } = intent;

test('初回の読み込みは利用者の操作が無くても再生を始める', () => {
    assert.equal(resolveNativeAutoplay({ initial: true, wantsPlayback: false, reason: 'quality-switch' }), true);
    assert.equal(resolveNativeAutoplay({ initial: true, wantsPlayback: true, reason: 'quality-switch' }), true);
});

test('一時停止中の読み直しは一時停止のまま (配信先変更・再試行・シーク・停止復旧)', () => {
    for (const reason of ['quality-switch', 'live-stall']) {
        assert.equal(resolveNativeAutoplay({ initial: false, wantsPlayback: false, reason }), false);
    }
});

test('再生中の読み直しは再生を続ける', () => {
    for (const reason of ['quality-switch', 'live-stall']) {
        assert.equal(resolveNativeAutoplay({ initial: false, wantsPlayback: true, reason }), true);
    }
});

test('バッファリング中でも再生を希望していれば読み直し後に再生する (isPlaying だけで判定しない)', () => {
    // バッファリング中は isPlaying が false でも wantsPlayback は true のまま
    assert.equal(resolveNativeAutoplay({ initial: false, wantsPlayback: true, reason: 'quality-switch' }), true);
});

test('停止からの復旧で一時停止していた利用者の意図を尊重する', () => {
    // 一時停止の後に止まりを検知しても、読み直しで勝手に再生しない
    assert.equal(resolveNativeAutoplay({ initial: false, wantsPlayback: false, reason: 'live-stall' }), false);
});

test('media-error の読み直しは既存の判定どおり一時停止を保たず再生を試みる (本体の読み直しでは使わない)', () => {
    assert.equal(resolveNativeAutoplay({ initial: false, wantsPlayback: false, reason: 'media-error' }), true);
    assert.equal(resolveNativeAutoplay({ initial: false, wantsPlayback: true, reason: 'media-error' }), true);
});

test('録画の再試行: シーク中は確定済みのシーク位置を優先し、古い時計で上書きしない', () => {
    assert.equal(resolveRetryPosition(true, 1200, 300), 1200);
    assert.equal(resolveRetryPosition(false, 1200, 300), 300);
});

test('録画の再試行の位置: 有限かつ非負のときだけ使い、それ以外は 0', () => {
    assert.equal(resolveRetryPosition(false, 0, NaN), 0);
    assert.equal(resolveRetryPosition(false, 0, -5), 0);
    assert.equal(resolveRetryPosition(true, Infinity, 10), 0);
    assert.equal(resolveRetryPosition(false, 0, 0), 0);
});

test('連打ガード: 読み直しが進行中の再試行は捨て、進行中でなければ受け付ける', () => {
    assert.equal(shouldAcceptRetry(false), true);
    assert.equal(shouldAcceptRetry(true), false);
});

test('連打ガード後の再試行は、読み直しが終われば再び受け付ける (finally 相当の解除)', () => {
    // 読み直しが終わった状態 (進行中フラグが false) に戻れば次の再試行は通る
    let inFlight = true;
    assert.equal(shouldAcceptRetry(inFlight), false);
    inFlight = false;
    assert.equal(shouldAcceptRetry(inFlight), true);
});
