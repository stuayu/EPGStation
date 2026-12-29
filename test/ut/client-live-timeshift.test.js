'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');
require('reflect-metadata');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/LiveTimeshiftUtil.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);

const loadedModules = new Map();
const loadClientTs = relativeFile => {
    const file = path.resolve(__dirname, '../../client', relativeFile);
    if (loadedModules.has(file)) return loadedModules.get(file);
    const sourceText = fs.readFileSync(file, 'utf8');
    const { outputText: compiled } = ts.transpileModule(sourceText, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const module = { exports: {} };
    loadedModules.set(file, module.exports);
    const requireFromClient = id => {
        if (id.startsWith('.')) {
            const resolved = path.resolve(path.dirname(file), id);
            return loadClientTs(path.relative(path.resolve(__dirname, '../../client'), `${resolved}.ts`));
        }
        return clientRequire(id);
    };
    new Function('require', 'module', 'exports', compiled)(requireFromClient, module, module.exports);
    return module.exports;
};
const LiveHLSVideoState = loadClientTs('src/model/state/onair/LiveHLSVideoState.ts').default;

const {
    getLiveSeekableWindow,
    getLiveTimeshiftPercent,
    isLiveTimeshiftEnabled,
    resolveLiveHlsUiMode,
    resolveLiveTimeshiftPosition,
    rewindLiveTimeshift,
} = loaded.exports;

const ranges = (...items) => ({
    length: items.length,
    start: index => items[index][0],
    end: index => items[index][1],
});

test('設定が無効または開始応答がない場合は従来のライブ UI を使う', () => {
    assert.equal(isLiveTimeshiftEnabled(false), false);
    assert.equal(isLiveTimeshiftEnabled(undefined), false);
    assert.equal(isLiveTimeshiftEnabled(null), false);
    assert.equal(isLiveTimeshiftEnabled(true), true);
    assert.deepEqual(resolveLiveHlsUiMode(false), {
        timeshiftControls: false,
        subtitleControlVisible: true,
        audioTrackSwitch: true,
    });
    assert.deepEqual(resolveLiveHlsUiMode(true), {
        timeshiftControls: true,
        subtitleControlVisible: false,
        audioTrackSwitch: false,
    });
});

test('HLS の最新 seekable 範囲を使い、範囲が無ければシークを無効にできる', () => {
    assert.deepEqual(getLiveSeekableWindow(ranges([0, 20], [25, 90])), { start: 25, end: 90 });
    assert.equal(getLiveSeekableWindow(ranges()), null);
    assert.equal(getLiveSeekableWindow({ length: 1, start: () => 10, end: () => 10 }), null);
    assert.equal(
        getLiveSeekableWindow({
            length: 1,
            start: () => {
                throw new Error('range changed');
            },
            end: () => 20,
        }),
        null,
    );
});

test('保持窓のスライダーは先頭からライブ端の手前までをシークし、範囲外を丸める', () => {
    const window = { start: 100, end: 220 };
    assert.equal(resolveLiveTimeshiftPosition(0, window), 100);
    assert.equal(resolveLiveTimeshiftPosition(0.5, window), 159.5);
    assert.equal(resolveLiveTimeshiftPosition(1, window), 219);
    assert.equal(resolveLiveTimeshiftPosition(Number.NaN, window), 219);
    assert.equal(getLiveTimeshiftPercent(100, window), 0);
    assert.equal(getLiveTimeshiftPercent(219, window), 119 / 120);
    assert.equal(getLiveTimeshiftPercent(500, window), 1);
});

test('巻き戻しは保持窓の先頭を越えず、現在位置が未定義ならライブ端から戻る', () => {
    const window = { start: 100, end: 220 };
    assert.equal(rewindLiveTimeshift(180, window), 150);
    assert.equal(rewindLiveTimeshift(105, window), 100);
    assert.equal(rewindLiveTimeshift(Number.NaN, window, 30), 189);
    assert.equal(rewindLiveTimeshift(180, window, Number.NaN), 180);
});

test('品質切替で戻った stream の保持設定を復元し、終了時に全状態を解放する', async () => {
    const stopped = [];
    const starts = [
        { streamId: 11, liveTimeshiftEnabled: true },
        { streamId: 12, liveTimeshiftEnabled: false },
    ];
    const streamApi = {
        startLiveHLS: async () => starts.shift(),
        stop: async streamId => {
            stopped.push(streamId);
        },
        keep: async () => {},
    };
    const state = new LiveHLSVideoState(streamApi);

    await state.start(100, 0);
    assert.equal(state.isTimeshiftEnabled(), true);
    await state.start(100, 1);
    assert.equal(state.isTimeshiftEnabled(), false);

    await state.stopCurrentStream();
    assert.equal(state.getStreamId(), 11);
    assert.equal(state.isTimeshiftEnabled(), true);

    await state.stop();
    assert.deepEqual(stopped, [12, 11]);
    assert.equal(state.getStreamId(), null);
    assert.equal(state.isTimeshiftEnabled(), false);
});
