'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');

const loadTs = relativePath => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util', relativePath), 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const loaded = { exports: {} };
    new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);

    return loaded.exports;
};

const vis = loadTs('NativeControlsVisibilityUtil.ts');

/** 再生中 (隠してよい状態) の入力。各テストで 1 項目だけ変える */
const playing = {
    ready: true,
    ended: false,
    hasError: false,
    wantsPlayback: true,
    isBuffering: false,
    interacting: false,
};

test('自動非表示までの時間は DPlayer の既定と同じ 3000ms', () => {
    assert.equal(vis.NATIVE_CONTROLS_AUTO_HIDE_MS, 3000);
});

test('再生中で操作していなければ隠してよい', () => {
    assert.equal(vis.canAutoHideNativeControls(playing), true);
});

test('一時停止中は隠さない (DPlayer と同じく再生中だけ自動非表示)', () => {
    assert.equal(vis.canAutoHideNativeControls({ ...playing, wantsPlayback: false }), false);
});

test('バッファリング中は隠さない', () => {
    assert.equal(vis.canAutoHideNativeControls({ ...playing, isBuffering: true }), false);
});

test('操作中 (押下・フォーカス・画質メニュー) は隠さない', () => {
    assert.equal(vis.canAutoHideNativeControls({ ...playing, interacting: true }), false);
});

test('読み込み中・終了・エラーでは隠さない', () => {
    assert.equal(vis.canAutoHideNativeControls({ ...playing, ready: false }), false);
    assert.equal(vis.canAutoHideNativeControls({ ...playing, ended: true }), false);
    assert.equal(vis.canAutoHideNativeControls({ ...playing, hasError: true }), false);
});
