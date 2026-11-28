'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/platform/pictureInPictureUtils.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const { PIP_ACTIVE_CLASS, parsePictureInPictureActive, setPictureInPictureClass } = loaded.exports;

/** classList の最小実装。add / remove の結果を Set で確かめる */
function fakeElement() {
    const names = new Set();

    return {
        names,
        classList: {
            add(name) {
                names.add(name);
            },
            remove(name) {
                names.delete(name);
            },
        },
    };
}

test('PiP のクラス名は app-pip-active', () => {
    assert.equal(PIP_ACTIVE_CLASS, 'app-pip-active');
});

test('{ active: true } だけを PiP 中とみなす', () => {
    assert.equal(parsePictureInPictureActive({ active: true }), true);
    assert.equal(parsePictureInPictureActive({ active: false }), false);
});

test('形式が違うイベント値は PiP 外として扱う (誤って映像を全面化しない)', () => {
    assert.equal(parsePictureInPictureActive(undefined), false);
    assert.equal(parsePictureInPictureActive(null), false);
    assert.equal(parsePictureInPictureActive(true), false);
    assert.equal(parsePictureInPictureActive('true'), false);
    assert.equal(parsePictureInPictureActive({}), false);
    assert.equal(parsePictureInPictureActive({ active: 'true' }), false);
    assert.equal(parsePictureInPictureActive({ active: 1 }), false);
});

test('PiP 中は要素にクラスを付け、PiP を出たら外す (繰り返しても 1 つだけ)', () => {
    const element = fakeElement();

    setPictureInPictureClass(element, true);
    setPictureInPictureClass(element, true);
    assert.deepEqual([...element.names], ['app-pip-active']);

    setPictureInPictureClass(element, false);
    assert.deepEqual([...element.names], []);
});

test('他のクラスを壊さずに付け外しする', () => {
    const element = fakeElement();
    element.classList.add('native-video-active');

    setPictureInPictureClass(element, true);
    setPictureInPictureClass(element, false);
    assert.deepEqual([...element.names], ['native-video-active']);
});
