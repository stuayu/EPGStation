'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/platform/backgroundAudioUtils.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const { buildAudioPath, normalizePosition, shouldSendPosition } = loaded.exports;

test('ライブ音声のパスに音声トラックとビットレートを指定する', () => {
    assert.equal(buildAudioPath('live', 123, 'main', 128), '/api/streams/live/123/aac?audioTrack=main&bitrate=128');
});

test('原音 (bitrate 0) のパスは bitrate パラメータを付けない', () => {
    assert.equal(buildAudioPath('live', 123, 'main', 0), '/api/streams/live/123/aac?audioTrack=main');
    assert.equal(buildAudioPath('recorded', 456, 'sub', 0), '/api/streams/recorded/456/aac?audioTrack=sub');
});

test('録画音声のパスは音声トラックを URL エンコードし位置を含めない', () => {
    assert.equal(buildAudioPath('recorded', 456, 'sub & 1', 64), '/api/streams/recorded/456/aac?audioTrack=sub%20%26%201&bitrate=64');
});

test('再生位置は有限の正数をそのまま保持する', () => {
    assert.equal(normalizePosition(12.75), 12.75);
});

test('不正または負の再生位置は 0 にする', () => {
    for (const value of [0, -1, NaN, Infinity, -Infinity]) assert.equal(normalizePosition(value), 0);
});

test('位置更新は初回と 5 秒経過後だけ送る', () => {
    assert.equal(shouldSendPosition(null, 1000), true);
    assert.equal(shouldSendPosition(1000, 5999), false);
    assert.equal(shouldSendPosition(1000, 6000), true);
});
