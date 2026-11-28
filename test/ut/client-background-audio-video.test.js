'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/platform/backgroundAudioVideoUtils.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const { nextVideoSuspended, BACKGROUND_AUDIO_PLACEHOLDER_TEXT } = loaded.exports;

test('背景音声へ切り替わると映像は停止状態になる', () => {
    assert.equal(nextVideoSuspended(false, 'audioOnlyStarted'), true);
    assert.equal(nextVideoSuspended(true, 'audioOnlyStarted'), true);
});

test('前面へ戻ると映像は再開状態になる', () => {
    assert.equal(nextVideoSuspended(true, 'resumeVideo'), false);
    assert.equal(nextVideoSuspended(false, 'resumeVideo'), false);
});

test('停止と再開を繰り返しても、最後のイベントどおりの状態になる', () => {
    let suspended = false;
    for (const event of ['audioOnlyStarted', 'resumeVideo', 'audioOnlyStarted', 'audioOnlyStarted', 'resumeVideo']) {
        suspended = nextVideoSuspended(suspended, event);
    }
    assert.equal(suspended, false);
});

test('未知のイベントでは状態を変えない', () => {
    assert.equal(nextVideoSuspended(true, 'unknown'), true);
    assert.equal(nextVideoSuspended(false, 'unknown'), false);
});

test('案内文は空でない', () => {
    assert.equal(typeof BACKGROUND_AUDIO_PLACEHOLDER_TEXT, 'string');
    assert.ok(BACKGROUND_AUDIO_PLACEHOLDER_TEXT.length > 0);
});
