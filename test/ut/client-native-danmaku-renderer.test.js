'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/NativeDanmakuRenderer.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const { boundedEnqueue, calculateDanmakuX, chooseDanmakuLane } = loaded.exports;

test('待ち行列は上限を超えると古いコメントから捨てる', () => {
    assert.deepEqual(boundedEnqueue([1, 2, 3], 4, 3), [2, 3, 4]);
    assert.deepEqual(boundedEnqueue([1], 2, 0), []);
});

test('流れるコメントは右端から左端の外へ等速で進む', () => {
    assert.equal(calculateDanmakuX('right', 400, 100, 0, 4), 400);
    assert.equal(calculateDanmakuX('right', 400, 100, 2, 4), 150);
    assert.equal(calculateDanmakuX('right', 400, 100, 4, 4), -100);
    assert.equal(calculateDanmakuX('top', 400, 100, 2, 4), 150);
});

test('行は未使用を優先し埋まったら最も早く解放される行を使う', () => {
    assert.equal(chooseDanmakuLane([5, 0, 8], 1), 1);
    assert.equal(chooseDanmakuLane([5, 3, 8], 1), 1);
    assert.equal(chooseDanmakuLane([], 1), 0);
});

test('再生・非表示・破棄に応じて描画フレームを管理する', () => {
    const Renderer = loaded.exports.default;
    const oldDocument = global.document;
    const oldWindow = global.window;
    const oldRequest = global.requestAnimationFrame;
    const oldCancel = global.cancelAnimationFrame;
    const frames = new Map();
    let nextFrame = 0;
    let visibilityChanged;
    global.document = {
        hidden: false,
        addEventListener: (_, callback) => { visibilityChanged = callback; },
        removeEventListener: (_, callback) => { assert.equal(callback, visibilityChanged); },
    };
    global.window = { devicePixelRatio: 1 };
    global.requestAnimationFrame = callback => { const id = ++nextFrame; frames.set(id, callback); return id; };
    global.cancelAnimationFrame = id => frames.delete(id);
    const drawn = [];
    const context = {
        setTransform() {}, clearRect() {}, measureText: () => ({ width: 50 }),
        strokeText() {}, fillText: (...args) => drawn.push(args),
    };
    const canvas = { width: 0, height: 0, getContext: () => context, getBoundingClientRect: () => ({ width: 400, height: 200 }) };
    try {
        const renderer = new Renderer(canvas, () => 10);
        renderer.enqueue({ text: 'test', color: '#fff', type: 'right', size: 'medium' });
        assert.equal(frames.size, 0);
        renderer.setPlaying(true);
        assert.equal(frames.size, 1);
        const [id, callback] = frames.entries().next().value;
        frames.delete(id);
        callback();
        assert.equal(drawn.length, 1);
        assert.equal(frames.size, 1);
        global.document.hidden = true;
        visibilityChanged();
        assert.equal(frames.size, 0);
        global.document.hidden = false;
        visibilityChanged();
        assert.equal(frames.size, 1);
        renderer.setPlaying(false);
        assert.equal(frames.size, 0);
        renderer.dispose();
    } finally {
        global.document = oldDocument;
        global.window = oldWindow;
        global.requestAnimationFrame = oldRequest;
        global.cancelAnimationFrame = oldCancel;
    }
});
