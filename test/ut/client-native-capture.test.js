'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/NativeDanmakuRenderer.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);

test('映像の上下に余白があるとき弾幕キャンバスの映像領域だけを切り出す', () => {
    assert.deepEqual(loaded.exports.getNativeCaptureSourceRect(800, 800, 1920, 1080), { x: 0, y: 175, width: 800, height: 450 });
});

test('映像の左右に余白があるとき弾幕キャンバスの映像領域だけを切り出す', () => {
    assert.deepEqual(loaded.exports.getNativeCaptureSourceRect(800, 450, 400, 400), { x: 175, y: 0, width: 450, height: 450 });
});

test('指定した再生時刻に表示中のコメントだけを選ぶ', () => {
    const items = [{ startedAt: 10 }, { startedAt: 12 }, { startedAt: 14 }];
    assert.deepEqual(loaded.exports.commentsVisibleAt(items, 14, 4), [items[1], items[2]]);
    assert.deepEqual(loaded.exports.commentsVisibleAt(items, 9, 4), []);
});
