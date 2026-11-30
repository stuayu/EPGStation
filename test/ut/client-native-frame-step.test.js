'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');

/** TS を CommonJS として評価する (native-player-parity と同じ方式) */
const loadedModules = new Map();
const loadTs = relativeFile => {
    const file = path.resolve(__dirname, '../../client', relativeFile);
    if (loadedModules.has(file)) return loadedModules.get(file);
    const source = fs.readFileSync(file, 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const loaded = { exports: {} };
    loadedModules.set(file, loaded.exports);
    const req = id => {
        if (id.startsWith('.')) return loadTs(path.relative(path.resolve(__dirname, '../../client'), path.resolve(path.dirname(file), id) + '.ts'));
        return clientRequire(id);
    };
    new Function('require', 'module', 'exports', outputText)(req, loaded, loaded.exports);
    return loaded.exports;
};

const hotkey = loadTs('src/util/NativeHotkeyUtil.ts');

test('コマ送りは HLS の開始位置より後ろではネイティブのシークで動かす (再読み込みで位置が動かない不具合の回帰防止)', () => {
    // iOS の録画 HLS: 開始位置 145 秒から読み込み、時計は相対値。1/30 秒先へはネイティブのシーク
    const step = hotkey.resolveNativeFrameStep({ position: 145, deltaSec: 1 / 30, hlsOffset: 145, durationSec: 1800 });
    assert.ok(step !== null);
    assert.ok(Math.abs(step.target - (145 + 1 / 30)) < 1e-9);
    assert.ok(Math.abs(step.playerPositionSec - 1 / 30) < 1e-9);
});

test('戻すコマ送りも小数のままネイティブのシークへ渡し、整数秒へ丸めない', () => {
    const step = hotkey.resolveNativeFrameStep({ position: 146, deltaSec: -1 / 30, hlsOffset: 145, durationSec: 1800 });
    assert.ok(step !== null);
    assert.ok(Math.abs(step.target - (146 - 1 / 30)) < 1e-9);
    assert.ok(Math.abs(step.playerPositionSec - (1 - 1 / 30)) < 1e-9);
});

test('開始位置の手前へは行かず、開始位置で止める (読み直すと 1 秒ぶん戻ってしまうため)', () => {
    // 開始位置ちょうど (145) から 1 コマ戻すと 144.967 だが、ネイティブの時計は開始位置より前を持たない
    assert.equal(hotkey.resolveNativeFrameStep({ position: 145, deltaSec: -1 / 30, hlsOffset: 145, durationSec: 1800 }), null);
    const step = hotkey.resolveNativeFrameStep({ position: 145.02, deltaSec: -1 / 30, hlsOffset: 145, durationSec: 1800 });
    assert.ok(step !== null);
    assert.equal(step.target, 145);
    assert.equal(step.playerPositionSec, 0);
});

test('開始位置 0 の再生 (Android・ファイル直接) はそのまま絶対位置でシークする', () => {
    const step = hotkey.resolveNativeFrameStep({ position: 10, deltaSec: -1 / 30, hlsOffset: 0, durationSec: 0 });
    assert.ok(step !== null);
    assert.equal(step.playerPositionSec, step.target);
});

test('先頭 0 と動画の終端では移動しない', () => {
    assert.equal(hotkey.resolveNativeFrameStep({ position: 0, deltaSec: -1 / 30, hlsOffset: 0, durationSec: 100 }), null);
    assert.equal(hotkey.resolveNativeFrameStep({ position: 100, deltaSec: 1 / 30, hlsOffset: 0, durationSec: 100 }), null);
});

test('動画の長さが不明なら終端では止めない', () => {
    const step = hotkey.resolveNativeFrameStep({ position: 100, deltaSec: 1 / 30, hlsOffset: 0, durationSec: 0 });
    assert.ok(step !== null);
});
