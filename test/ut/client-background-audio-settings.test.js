'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/platform/backgroundAudioSettingsUtils.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const { normalizeBackgroundAudioSettings, BACKGROUND_AUDIO_BITRATES, DEFAULT_BACKGROUND_AUDIO_SETTINGS } = loaded.exports;

test('既定値は有効・原音 (0) で、音質の選択肢は原音 / 64 / 96 / 128 / 192', () => {
    assert.deepEqual(DEFAULT_BACKGROUND_AUDIO_SETTINGS, { enabled: true, bitrate: 0 });
    assert.deepEqual([...BACKGROUND_AUDIO_BITRATES], [0, 64, 96, 128, 192]);
});

test('保存値が無い (null / undefined / 非オブジェクト) 場合は既定値を返す', () => {
    for (const value of [null, undefined, 'x', 1, true]) {
        assert.deepEqual(normalizeBackgroundAudioSettings(value), { enabled: true, bitrate: 0 });
    }
});

test('正しい保存値はそのまま保持する', () => {
    assert.deepEqual(normalizeBackgroundAudioSettings({ enabled: false, bitrate: 64 }), { enabled: false, bitrate: 64 });
    assert.deepEqual(normalizeBackgroundAudioSettings({ enabled: true, bitrate: 192 }), { enabled: true, bitrate: 192 });
});

test('原音 (0) と既存利用者の保存値 128 は尊重する', () => {
    assert.equal(normalizeBackgroundAudioSettings({ enabled: true, bitrate: 0 }).bitrate, 0);
    assert.equal(normalizeBackgroundAudioSettings({ enabled: true, bitrate: 128 }).bitrate, 128);
});

test('選択肢に無い音質は既定値 (原音 0) に戻す', () => {
    for (const bitrate of [1, 100, 256, -64, NaN, null, undefined, {}]) {
        assert.equal(normalizeBackgroundAudioSettings({ enabled: true, bitrate }).bitrate, 0);
    }
});

test('数値の文字列の音質は数値として受け付け、それ以外の文字列は既定値にする', () => {
    assert.equal(normalizeBackgroundAudioSettings({ enabled: true, bitrate: '96' }).bitrate, 96);
    assert.equal(normalizeBackgroundAudioSettings({ enabled: true, bitrate: '0' }).bitrate, 0);
    assert.equal(normalizeBackgroundAudioSettings({ enabled: true, bitrate: ' ' }).bitrate, 0);
    assert.equal(normalizeBackgroundAudioSettings({ enabled: true, bitrate: 'high' }).bitrate, 0);
});

test('enabled が真偽値でなければ既定値 (有効) にする', () => {
    for (const enabled of ['false', 0, null, undefined]) {
        assert.equal(normalizeBackgroundAudioSettings({ enabled, bitrate: 64 }).enabled, true);
    }
});
