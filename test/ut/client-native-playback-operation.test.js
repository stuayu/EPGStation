'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { loadClientTs } = require('../support/clientTsLoader');
const { createRequire } = require('node:module');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');

/** TS ソースを CommonJS として評価する。型だけの import は transpile で消える */
const loadTs = relativePath => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util', relativePath), 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const loaded = { exports: {} };
    new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);

    return loaded.exports;
};

const op = loadTs('NativePlaybackOperationUtil.ts');

test('再生ボタンは再生中・バッファリング中 (再生を求めている) なら一時停止になる', () => {
    // 再生中
    assert.equal(op.resolveNativeToggleAction({ isPlaying: true, wantsPlayback: true }), 'pause');
    // バッファリング中: isPlaying は false だが、利用者は再生を求めているので一時停止にする
    assert.equal(op.resolveNativeToggleAction({ isPlaying: false, wantsPlayback: true }), 'pause');
});

test('再生ボタンは一時停止中なら再生になる', () => {
    assert.equal(op.resolveNativeToggleAction({ isPlaying: false, wantsPlayback: false }), 'play');
});

test('再生ボタンのアイコンは、押すと一時停止になる読み込み完了後の状態だけ pause にする', () => {
    assert.equal(op.resolveNativeShowPauseIcon({ ready: true, isPlaying: false, wantsPlayback: true }), true);
    assert.equal(op.resolveNativeShowPauseIcon({ ready: false, isPlaying: false, wantsPlayback: true }), false);
    assert.equal(op.resolveNativeShowPauseIcon({ ready: true, isPlaying: false, wantsPlayback: false }), false);
});

test('clock の報告で再生希望を決める。バッファリング中は意図を変えず、一時停止の意図を取り消さない', () => {
    // 再生中の報告は再生希望
    assert.equal(op.resolveWantsPlaybackAfterClock({ wantsPlayback: false, ready: true, playing: true, buffering: false }), true);
    // 一時停止中にバッファリングが続いても、停止の意図を保つ (旧実装はここで true に戻していた)
    assert.equal(op.resolveWantsPlaybackAfterClock({ wantsPlayback: false, ready: true, playing: false, buffering: true }), false);
    // 再生中にバッファリングが始まっても再生希望のまま
    assert.equal(op.resolveWantsPlaybackAfterClock({ wantsPlayback: true, ready: true, playing: false, buffering: true }), true);
    // 読み込み完了後に再生でもバッファリングでもない報告が来たら停止と見なす
    assert.equal(op.resolveWantsPlaybackAfterClock({ wantsPlayback: true, ready: true, playing: false, buffering: false }), false);
    // 読み込み中は報告で意図を変えない (読み込み時の自動再生の指定を保つ)
    assert.equal(op.resolveWantsPlaybackAfterClock({ wantsPlayback: true, ready: false, playing: false, buffering: false }), true);
    assert.equal(op.resolveWantsPlaybackAfterClock({ wantsPlayback: false, ready: false, playing: false, buffering: false }), false);
});

test('バッファ済みの終端は統計を取った位置 + 先行秒数 (絶対位置) になる', () => {
    // iOS の HLS オフセット (絶対位置 1200 秒から再生) でも二重加算しない: anchor は既に絶対位置
    assert.equal(op.resolveNativeBufferedEnd({ isLive: false, anchor: 1210, bufferedSec: 8 }), 1218);
    assert.equal(op.resolveNativeBufferedEnd({ isLive: false, anchor: 10, bufferedSec: 0 }), 10);
});

test('バッファ済みの終端は未取得・ライブ・不正な先行秒数では 0 か安全な値になる', () => {
    assert.equal(op.resolveNativeBufferedEnd({ isLive: true, anchor: 10, bufferedSec: 8 }), 0);
    assert.equal(op.resolveNativeBufferedEnd({ isLive: false, anchor: null, bufferedSec: 8 }), 0);
    assert.equal(op.resolveNativeBufferedEnd({ isLive: false, anchor: 10, bufferedSec: NaN }), 10);
    assert.equal(op.resolveNativeBufferedEnd({ isLive: false, anchor: 10, bufferedSec: -3 }), 10);
    assert.equal(op.resolveNativeBufferedEnd({ isLive: false, anchor: NaN, bufferedSec: 3 }), 0);
});

test('CM ブロックはシークバーの区間 (start / end) へ変換する', () => {
    assert.deepEqual(op.toNativeCmRanges([{ startAt: 120, endAt: 210 }, { startAt: 900, endAt: 990 }]), [
        { start: 120, end: 210 },
        { start: 900, end: 990 },
    ]);
    assert.deepEqual(op.toNativeCmRanges([]), []);
});

test('録画の再生位置と総時間は有限で 0 以上の値を返す', () => {
    assert.equal(op.resolveNativePlaybackPosition(125.5), 125.5);
    assert.equal(op.resolveNativePlaybackPosition(NaN), 0);
    assert.equal(op.resolveNativePlaybackPosition(-4), 0);
    assert.equal(op.resolveNativePlaybackPosition(Infinity), 0);
    assert.equal(op.resolveNativePlaybackDuration(3600), 3600);
    assert.equal(op.resolveNativePlaybackDuration(NaN), 0);
    assert.equal(op.resolveNativePlaybackDuration(0), 0);
});

test('選択中の画質は親が渡した値を優先し、無ければ再生中の mode を使う', () => {
    assert.equal(op.resolveNativeCurrentQualityMode(3, 1), 3);
    assert.equal(op.resolveNativeCurrentQualityMode(null, 2), 2);
    assert.equal(op.resolveNativeCurrentQualityMode(null, NaN), null);
});

test('画質の選択は今と違う mode のときだけ親へ通知する', () => {
    assert.equal(op.shouldEmitQualityChange(2, 1), true);
    assert.equal(op.shouldEmitQualityChange(1, 1), false);
    assert.equal(op.shouldEmitQualityChange(2, null), true);
    assert.equal(op.shouldEmitQualityChange(1.5, 1), false);
});

test('録画の全長: 変換 HLS の時計の長さ (開始位置からの変換済み分) で全長を上書きしない', () => {
    const { resolveNativeClockTotalDuration: resolve } = loadClientTs(
        require('node:path').resolve(__dirname, '../../client/src/util/NativePlaybackOperationUtil.ts'),
    );
    // 600 秒から開始して 60 秒分だけ変換済みでも、全長は保つ
    assert.equal(resolve({ current: 1800, clockDurationSec: 60, sourceKind: 'hls', os: 'android' }), 1800);
    assert.equal(resolve({ current: 1800, clockDurationSec: 1801, sourceKind: 'file', os: 'android' }), 1801);
    assert.equal(resolve({ current: 1800, clockDurationSec: 60, sourceKind: 'file', os: 'ios' }), 1800);
    assert.equal(resolve({ current: 1800, clockDurationSec: null, sourceKind: 'file', os: 'android' }), 1800);
});
