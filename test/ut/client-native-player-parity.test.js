'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');

/** TS を CommonJS として評価する。相対 import は import 元のファイルの場所から解決する */
const loadedModules = new Map();
const loadTs = (relativeFile) => {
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
const cmSkip = loadTs('src/util/NativeCmAutoSkipUtil.ts');
const rect = loadTs('src/components/video/native/NativeRectTracker.ts');
const quality = loadTs('src/util/PlayerQualityOptionsUtil.ts');

/** KeyboardEvent の項目。各テストで差分だけ上書きする */
const key = (k, extra = {}) => ({ key: k, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false, ...extra });

test('矢印キーは録画のシーク (素 5 秒 / Ctrl 15 秒 / Shift 30 秒)、ライブでは何もしない', () => {
    assert.deepEqual(hotkey.resolveNativeHotkey(key('ArrowRight'), false), { kind: 'seek', deltaSec: 5 });
    assert.deepEqual(hotkey.resolveNativeHotkey(key('ArrowLeft', { ctrlKey: true }), false), { kind: 'seek', deltaSec: -15 });
    assert.deepEqual(hotkey.resolveNativeHotkey(key('ArrowRight', { shiftKey: true }), false), { kind: 'seek', deltaSec: 30 });
    assert.equal(hotkey.resolveNativeHotkey(key('ArrowRight'), true), null);
    assert.equal(hotkey.resolveNativeHotkey(key('ArrowLeft', { ctrlKey: true, shiftKey: true }), false), null);
});

test('Ctrl + 上下は音量、素の上下は対象外', () => {
    assert.deepEqual(hotkey.resolveNativeHotkey(key('ArrowUp', { ctrlKey: true }), true), { kind: 'volume', delta: 0.05 });
    assert.deepEqual(hotkey.resolveNativeHotkey(key('ArrowDown', { ctrlKey: true }), false), { kind: 'volume', delta: -0.05 });
    assert.equal(hotkey.resolveNativeHotkey(key('ArrowUp'), false), null);
});

test('文字キーと記号は DPlayer の対応どおり。Shift は C (キャプチャ) だけ許す', () => {
    assert.deepEqual(hotkey.resolveNativeHotkey(key(' '), false), { kind: 'togglePlay' });
    assert.deepEqual(hotkey.resolveNativeHotkey(key('q'), false), { kind: 'mute' });
    assert.deepEqual(hotkey.resolveNativeHotkey(key('F'), false), { kind: 'fullscreen' });
    assert.deepEqual(hotkey.resolveNativeHotkey(key('e'), true), { kind: 'pip' });
    assert.deepEqual(hotkey.resolveNativeHotkey(key('d'), true), { kind: 'comments' });
    assert.deepEqual(hotkey.resolveNativeHotkey(key('i'), true), { kind: 'stats' });
    assert.deepEqual(hotkey.resolveNativeHotkey(key('C', { shiftKey: true }), true), { kind: 'capture' });
    assert.deepEqual(hotkey.resolveNativeHotkey(key('+'), true), { kind: 'rate', direction: 1 });
    assert.deepEqual(hotkey.resolveNativeHotkey(key('-'), true), { kind: 'rate', direction: -1 });
    assert.equal(hotkey.resolveNativeHotkey(key('c'), false), null, '字幕はネイティブでは扱わない');
    assert.equal(hotkey.resolveNativeHotkey(key('q', { shiftKey: true }), false), null);
    assert.equal(hotkey.resolveNativeHotkey(key('q', { ctrlKey: true }), false), null);
    assert.equal(hotkey.resolveNativeHotkey(key('q', { metaKey: true }), false), null);
});

test('コマ送りとチャプター移動は録画のみ。トグル系は押しっぱなしで繰り返さない', () => {
    assert.deepEqual(hotkey.resolveNativeHotkey(key('.'), false), { kind: 'frameStep', direction: 1 });
    assert.deepEqual(hotkey.resolveNativeHotkey(key(','), false), { kind: 'frameStep', direction: -1 });
    assert.equal(hotkey.resolveNativeHotkey(key('.'), true), null);
    assert.deepEqual(hotkey.resolveNativeHotkey(key(']'), false), { kind: 'chapter', direction: 1 });
    assert.equal(hotkey.resolveNativeHotkey(key('['), true), null);
    assert.equal(hotkey.resolveNativeHotkey(key('q', { repeat: true }), false), null);
    assert.deepEqual(hotkey.resolveNativeHotkey(key('ArrowRight', { repeat: true }), false), { kind: 'seek', deltaSec: 5 }, '連続してよい操作は通す');
});

test('速度は DPlayer と同じ段で上下し、端では動かさない', () => {
    assert.equal(hotkey.nextPlaybackRate(1, 1), 1.1);
    assert.equal(hotkey.nextPlaybackRate(1, -1), 0.9);
    assert.equal(hotkey.nextPlaybackRate(4, 1), 4);
    assert.equal(hotkey.nextPlaybackRate(0.25, -1), 0.25);
    assert.equal(hotkey.nextPlaybackRate(1.2, 1), 1.5, '段に無い値は最も近い段 (1.25) から 1 段動かす');
});

test('チャプター移動: 次は現在位置より後、前は 2 秒以上進んでいればその先頭へ戻る', () => {
    const chapters = [{ startAt: 0 }, { startAt: 60 }, { startAt: 120 }];
    assert.equal(hotkey.findChapterJumpTarget(chapters, 10, 1), 60);
    assert.equal(hotkey.findChapterJumpTarget(chapters, 60.2, 1), 120, '開始直後はすぐ次へ');
    assert.equal(hotkey.findChapterJumpTarget(chapters, 130, 1), null);
    assert.equal(hotkey.findChapterJumpTarget(chapters, 130, -1), 120, '先頭から 2 秒以上進んでいれば現在の先頭へ戻る');
    assert.equal(hotkey.findChapterJumpTarget(chapters, 121, -1), 60, '開始から 2 秒以内は前のチャプターへ');
    assert.equal(hotkey.findChapterJumpTarget(chapters, 120.5, -1), 60, '先頭付近なら一つ前へ');
    assert.equal(hotkey.findChapterJumpTarget([], 10, 1), null);
});

test('CM 区間の中では末尾へ飛ばし、同じ区間は二度飛ばさない', () => {
    const ranges = [{ start: 100, end: 190 }];
    assert.deepEqual(cmSkip.findCmSkipTarget(ranges, 120, null), { target: 190, start: 100 });
    assert.equal(cmSkip.findCmSkipTarget(ranges, 120, 100), null, '飛ばした区間は消費済み');
    assert.equal(cmSkip.findCmSkipTarget(ranges, 99.9, null), null);
    assert.equal(cmSkip.findCmSkipTarget(ranges, 189.5, null), null, '末尾 1 秒以内は通常の再生として扱う');
    assert.equal(cmSkip.findCmSkipTarget([{ start: 5, end: 5 }], 5, null), null, '空の区間は対象外');
    assert.equal(cmSkip.findCmSkipTarget(ranges, Number.NaN, null), null);
});

test('矩形の比較は 0.5px 未満の揺れを同じとみなす', () => {
    const a = { x: 10, y: 20, width: 300, height: 169 };
    assert.equal(rect.isSameNativeRect(null, a), false);
    assert.equal(rect.isSameNativeRect(a, { ...a }), true);
    assert.equal(rect.isSameNativeRect(a, { ...a, y: 20.3 }), true);
    assert.equal(rect.isSameNativeRect(a, { ...a, y: 21 }), false, '位置だけの変化も検出する');
    assert.equal(rect.NATIVE_RECT_POLL_INTERVAL_MS, 250);
});

test('画質一覧はコンテナごとの mode を使う (Android のライブは m2tsll の番号)', () => {
    const profiles = [
        { id: 'live-hls-1080p', available: true, role: '1080p', modes: { hls: 4, m2tsll: 11 } },
        { id: 'live-m2tsll-720p', available: true, role: '720p', modes: { m2tsll: 12 } },
        { id: 'off', available: false, role: 'data-saver', modes: { hls: 9, m2tsll: 19 } },
    ];
    assert.deepEqual(quality.buildNativeQualityOptions(profiles).map(option => option.mode), [4]);
    assert.deepEqual(quality.buildNativeQualityOptions(profiles, undefined, undefined, 'm2tsll').map(option => option.mode), [11, 12]);
});
