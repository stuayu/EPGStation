'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/LiveStreamRecoveryUtil.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const { shouldRecoverLiveStream, getLiveStreamRetryDelay } = loaded.exports;
const base = { isLive: true, paused: false, leaving: false, changing: false, online: true, trigger: 'mpegts-complete' };

test('再接続は視聴中のオンラインのライブだけで発動する', () => {
    assert.equal(shouldRecoverLiveStream(base), true);
    for (const override of [{ isLive: false }, { paused: true }, { leaving: true }, { changing: true }, { online: false }]) {
        assert.equal(shouldRecoverLiveStream({ ...base, ...override }), false);
    }
    for (const trigger of ['mpegts-fatal-network', 'hls-fatal']) assert.equal(shouldRecoverLiveStream({ ...base, trigger }), true);
});

test('診断は現在の generation の上流終了とエンコーダ終了のみ採用する', () => {
    const diag = { ...base, trigger: 'stream-stopped', currentGeneration: 3, diagnosticGeneration: 3, diagnosticReason: 'upstream-end' };
    assert.equal(shouldRecoverLiveStream(diag), true);
    assert.equal(shouldRecoverLiveStream({ ...diag, diagnosticReason: 'encoder-exit' }), true);
    assert.equal(shouldRecoverLiveStream({ ...diag, diagnosticReason: 'client-close' }), false);
    assert.equal(shouldRecoverLiveStream({ ...diag, diagnosticGeneration: 2 }), false);
    assert.equal(shouldRecoverLiveStream({ ...diag, diagnosticGeneration: undefined, currentGeneration: undefined }), false);
});

test('枯渇は 5 秒継続した場合のみ再接続する', () => {
    const underrun = { ...base, trigger: 'buffer-underrun' };
    assert.equal(shouldRecoverLiveStream({ ...underrun, underrunDurationMs: 4999 }), false);
    assert.equal(shouldRecoverLiveStream({ ...underrun, underrunDurationMs: 5000 }), true);
    assert.equal(shouldRecoverLiveStream(underrun), false);
});

test('再試行間隔は指数増加しジッターと 15 秒上限を保つ', () => {
    assert.deepEqual(Array.from({ length: 8 }, (_, i) => getLiveStreamRetryDelay(i + 1, 0)), [500, 1000, 2000, 4000, 8000, 12500, 12500, 12500]);
    assert.equal(getLiveStreamRetryDelay(1, 1), 600);
    assert.equal(getLiveStreamRetryDelay(5, 0.5), 8800);
    assert.equal(getLiveStreamRetryDelay(6, 1), 15000);
    assert.equal(getLiveStreamRetryDelay(20, 0.5), 13750);
    assert.equal(getLiveStreamRetryDelay(0, -1), 500);
    assert.equal(getLiveStreamRetryDelay(1, 2), 600);
});

test('再接続中に旧 video が内部停止しても再試行を中止しない', () => {
    const vue = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/VideoContainer.vue'), 'utf8');
    const script = vue.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
    const tree = ts.createSourceFile('VideoContainer.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const klass = tree.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'VideoContainer');
    const method = klass.members.find(member => member.name?.getText(tree) === 'onPause').getText(tree);
    const js = ts.transpileModule(`class VideoContainer { ${method} } return VideoContainer;`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
    const Container = new Function(js)();
    const view = new Container();
    Object.assign(view, {
        liveRetryActive: true, liveUserPaused: false, livePauseIntentUntil: 0,
        getVideo: () => ({ getActiveQualitySwitchId: () => null }),
        cancelLiveReconnect() { this.liveRetryActive = false; },
        savePlaybackPosition() {}, emitPlaybackPosition() {}, syncPlaybackState() {},
    });
    view.onPause();
    assert.equal(view.liveRetryActive, true);
    assert.equal(view.liveUserPaused, false);
});

test('再生成できない場合は 8 秒待たず次のバックオフで再試行する', () => {
    const vue = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/VideoContainer.vue'), 'utf8');
    const script = vue.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
    const tree = ts.createSourceFile('VideoContainer.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const klass = tree.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'VideoContainer');
    const methods = ['runLiveReconnect', 'scheduleLiveReconnect'].map(name => klass.members.find(member => member.name?.getText(tree) === name).getText(tree));
    const js = ts.transpileModule(`class VideoContainer { ${methods.join('\n')} } return VideoContainer;`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
    let delay;
    const fakeWindow = { setTimeout(_fn, ms) { delay = ms; return 1; }, clearTimeout() {} };
    const Container = new Function('getLiveStreamRetryDelay', 'window', 'navigator', 'document', js)(getLiveStreamRetryDelay, fakeWindow, { onLine: true }, { visibilityState: 'visible' });
    const view = new Container();
    const oldRandom = Math.random;
    Math.random = () => 0;
    try {
        Object.assign(view, {
            liveRetryActive: true, liveUserPaused: false, liveRetryAttempt: 0,
            videoParam: { type: 'LiveMpegTs' },
            getVideo: () => ({ getActiveQualitySwitchId: () => null, reloadCurrentQuality: () => false }),
            getHtmlVideo: () => null,
        });
        view.runLiveReconnect();
        assert.equal(view.liveRetryAttempt, 1);
        assert.equal(delay, 1000);
    } finally {
        Math.random = oldRandom;
    }
});

test('停止後に遅れて到着した HLS 開始応答は配信を停止し現在の ID にしない', async () => {
    clientRequire('reflect-metadata');
    const stateSource = fs.readFileSync(path.resolve(__dirname, '../../client/src/model/state/onair/LiveHLSVideoState.ts'), 'utf8');
    const js = ts.transpileModule(stateSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true } }).outputText;
    const stateModule = { exports: {} };
    new Function('require', 'module', 'exports', js)(clientRequire, stateModule, stateModule.exports);
    const stopped = [];
    let resolveStart;
    const state = new stateModule.exports.default({
        startLiveHLS: () => new Promise(resolve => { resolveStart = resolve; }),
        stop: async id => { stopped.push(id); },
    });
    const start = state.start(1, 0);
    await state.stop();
    resolveStart(42);
    await start.catch(() => {});
    assert.deepEqual(stopped, [42]);
    assert.equal(state.getStreamId(), null);
    await state.stop();
});

test('旧 HLS 停止の応答待ち中に新規開始しても新しい配信を保持する', async () => {
    clientRequire('reflect-metadata');
    const stateSource = fs.readFileSync(path.resolve(__dirname, '../../client/src/model/state/onair/LiveHLSVideoState.ts'), 'utf8');
    const js = ts.transpileModule(stateSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true } }).outputText;
    const stateModule = { exports: {} };
    new Function('require', 'module', 'exports', js)(clientRequire, stateModule, stateModule.exports);
    let nextId = 40;
    let resolveStop;
    const stopped = [];
    const state = new stateModule.exports.default({
        startLiveHLS: async () => ++nextId,
        stop: id => {
            stopped.push(id);
            return id === 41 ? new Promise(resolve => { resolveStop = resolve; }) : Promise.resolve();
        },
    });
    await state.start(1, 0);
    const stopping = state.stop();
    await state.start(1, 0);
    resolveStop();
    await stopping;
    try {
        assert.equal(state.getStreamId(), 42);
        assert.deepEqual(stopped, [41]);
    } finally {
        await state.stop();
    }
    assert.deepEqual(stopped, [41, 42]);
});
