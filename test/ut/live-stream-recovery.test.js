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
const keepSource = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/HlsKeepAlive.ts'), 'utf8');
const keepJs = ts.transpileModule(keepSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const keepModule = { exports: {} };
new Function('require', 'module', 'exports', keepJs)(clientRequire, keepModule, keepModule.exports);
const requireLiveState = id => id.endsWith('/HlsKeepAlive') ? keepModule.exports : clientRequire(id);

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
    new Function('require', 'module', 'exports', js)(requireLiveState, stateModule, stateModule.exports);
    const stopped = [];
    let resolveStart;
    const state = new stateModule.exports.default({
        startLiveHLS: () => new Promise(resolve => { resolveStart = resolve; }),
        stop: async id => { stopped.push(id); },
    });
    const start = state.start(1, 0);
    await state.stop();
    resolveStart({ streamId: 42, liveTimeshiftEnabled: false });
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
    new Function('require', 'module', 'exports', js)(requireLiveState, stateModule, stateModule.exports);
    let nextId = 40;
    let resolveStop;
    const stopped = [];
    const state = new stateModule.exports.default({
        startLiveHLS: async () => ({ streamId: ++nextId, liveTimeshiftEnabled: false }),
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

/** VideoContainer.vue から指定したメソッドだけを取り出したクラスを作る。 */
function loadContainer(names, globals) {
    const vue = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/VideoContainer.vue'), 'utf8');
    const script = vue.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
    const tree = ts.createSourceFile('VideoContainer.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const klass = tree.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'VideoContainer');
    const methods = klass.members.filter(member => names.includes(member.name?.getText(tree))).map(member => member.getText(tree));
    const js = ts.transpileModule(`class VideoContainer { ${methods.join('\n')} } return VideoContainer;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    return new Function(...Object.keys(globals), js)(...Object.values(globals));
}

test('受信停止の診断は現在の generation だけで再接続する', () => {
    const stalled = { ...base, trigger: 'source-stalled', currentGeneration: 2, diagnosticGeneration: 2 };
    assert.equal(shouldRecoverLiveStream(stalled), true);
    assert.equal(shouldRecoverLiveStream({ ...stalled, diagnosticGeneration: 1 }), false);
    assert.equal(shouldRecoverLiveStream({ ...stalled, currentGeneration: undefined, diagnosticGeneration: undefined }), false);
});

test('準備中の再接続を、切替前の配信のエラーで取り消さない', () => {
    const View = loadContainer(['requestLiveReconnect'], {});
    const view = new View();
    const oldVideo = {};
    let video = oldVideo;
    let scheduled = 0;
    Object.assign(view, { liveRetryActive: true, liveRetryAttempt: 1, liveRetryOldVideo: oldVideo, getHtmlVideo: () => video, scheduleLiveReconnect: () => scheduled++ });
    view.requestLiveReconnect('hls-fatal');
    view.requestLiveReconnect('mpegts-complete');
    assert.equal(scheduled, 0);
    view.requestLiveReconnect('source-stalled');
    assert.equal(scheduled, 0);
    video = {};
    view.requestLiveReconnect('hls-fatal');
    assert.equal(scheduled, 1);
});

test('破棄済みプレイヤーの off が例外でも監視の付け替えを続ける', () => {
    const View = loadContainer(['bindLivePluginEvents', 'unbindLivePluginEvents'], { markRaw: value => value });
    const view = new View();
    const bound = [];
    const next = { on: name => bound.push(name) };
    Object.assign(view, { livePlugin: { off() { throw new TypeError('destroyed'); } }, livePluginKind: 'mpegts', videoParam: { type: 'LiveMpegTs' }, isLiveWebPlayback: () => true });
    view.bindLivePluginEvents({ mpegts: next });
    assert.equal(view.livePlugin, next);
    assert.deepEqual(bound, ['loading_complete', 'error']);
});

test('受信停止が猶予内に解消したら再接続しない', () => {
    const timers = new Map();
    let id = 0;
    const View = loadContainer(['onLiveSourceStalled', 'clearLiveSourceStalled', 'LIVE_SOURCE_STALLED_GRACE_MS'], {
        window: { setTimeout: fn => (timers.set(++id, fn), id), clearTimeout: key => timers.delete(key) },
    });
    const view = new View();
    const requested = [];
    view.requestLiveReconnect = trigger => requested.push(trigger);
    view.onLiveSourceStalled({ resolved: false });
    view.onLiveSourceStalled({ resolved: true });
    assert.equal(timers.size, 0);
    view.onLiveSourceStalled({ resolved: false });
    [...timers.values()][0]();
    assert.deepEqual(requested, ['source-stalled']);
});

test('M2TS-LL の試行打ち切りではプレイヤーの作り直しだけを行い二重に要求しない', () => {
    const View = loadContainer(['runLiveReconnect', 'LIVE_HLS_ATTEMPT_LIMIT_MS', 'LIVE_MPEGTS_ATTEMPT_LIMIT_MS'], {
        getLiveStreamRetryDelay, window: { setTimeout: () => 1 }, navigator: { onLine: true }, document: { visibilityState: 'visible' },
    });
    for (const [type, expected] of [['LiveMpegTs', 0], ['LiveHLS', 1]]) {
        const view = new View();
        let video = {};
        let reloads = 0;
        const player = { getActiveQualitySwitchId: () => 3, cancelQualitySwitch: () => { video = {}; return true; }, reloadCurrentQuality: () => { reloads++; return true; } };
        Object.assign(view, { liveRetryActive: true, liveRetryAttempt: 1, liveRetrySwitchId: 3, videoParam: { type }, getVideo: () => player, getHtmlVideo: () => video });
        view.runLiveReconnect();
        assert.equal(reloads, expected, type);
        assert.equal(view.liveRetryOldVideo === video, type === 'LiveHLS');
    }
});

test('テンプレートで使うコンポーネントは全て components へ登録されている', () => {
    const missing = [];
    const root = path.resolve(__dirname, '../../client/src');
    for (const name of fs.readdirSync(root, { recursive: true })) {
        if (!String(name).endsWith('.vue')) continue;
        const source = fs.readFileSync(path.join(root, String(name)), 'utf8');
        const script = source.match(/<script[^>]*>([\s\S]*?)<\/script>/);
        if (script === null) continue;
        const template = source.slice(0, script.index);
        const registered = new Set(script[1].match(/components:\s*\{([^}]*)\}/)?.[1].match(/\w+/g) ?? []);
        for (const [, imported] of script[1].matchAll(/import (\w+) from ['"][^'"]+\.vue['"]/g)) {
            const kebab = imported.replace(/\B([A-Z])/g, '-$1').toLowerCase();
            if (new RegExp(`<(${imported}|${kebab})[\\s>/]`).test(template) && !registered.has(imported)) missing.push(`${name}: ${imported}`);
        }
    }
    assert.deepEqual(missing, []);
});

function pauseView(t) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
    const document = { visibilityState: 'visible' };
    const sent = [];
    const video = { paused: true };
    const Container = loadContainer([
        'onPause', 'onPlayerPlay', 'onLiveReconnectAvailable', 'isPausedByUser', 'LIVE_SYSTEM_PAUSE_WINDOW_MS',
        'scheduleWebPlayerPause', 'cancelWebPlayerPause', 'resetWebPlayerPause',
    ], {
        document, navigator: { onLine: true }, window: globalThis, isNativeApp: () => true,
        backgroundAudioSession: { setPlaybackPaused: paused => sent.push(paused) },
    });
    const view = new Container();
    const requested = [];
    Object.assign(view, {
        liveRetryActive: false, liveUserPaused: false, liveSystemPaused: false, liveUnmarkedPauseAt: null,
        livePauseIntentUntil: 0, livePendingTrigger: null, isWebPlayer: () => true, getHtmlVideo: () => video,
        cancelLiveReconnect() {}, savePlaybackPosition() {}, emitPlaybackPosition() {}, syncPlaybackState() {},
        requestLiveReconnect: trigger => requested.push(trigger), scheduleLiveReconnect() {},
    });
    return { view, document, requested, sent, video };
}

for (const pauseFirst of [true, false]) {
    test(`画面が隠れたときの停止は利用者の操作にせず、戻ったら作り直す (pause が${pauseFirst ? '先' : '後'})`, t => {
        const { view, document, requested, sent } = pauseView(t);
        if (pauseFirst) view.onPause();
        document.visibilityState = 'hidden';
        if (!pauseFirst) view.onPause();
        view.onLiveReconnectAvailable();
        assert.equal(view.liveUserPaused, false);
        document.visibilityState = 'visible';
        view.onLiveReconnectAvailable();
        t.mock.timers.tick(500);
        assert.deepEqual(sent, []);
        assert.deepEqual(requested, ['background-resume']);
    });
}

test('利用者が止めた配信は、画面から戻っても作り直さない', t => {
    const { view, document, requested } = pauseView(t);
    view.livePauseIntentUntil = Date.now() + 1000;
    view.onPause();
    document.visibilityState = 'hidden';
    view.onLiveReconnectAvailable();
    document.visibilityState = 'visible';
    view.onLiveReconnectAvailable();
    assert.equal(view.liveUserPaused, true);
    assert.deepEqual(requested, []);
});

test('WebView で 500ms 続いた停止は背景音声へ伝え、映像を破棄せず戻っても停止を保つ', t => {
    const { view, document, requested, sent } = pauseView(t);
    view.onPause();
    t.mock.timers.tick(499);
    assert.deepEqual(sent, []);
    t.mock.timers.tick(1);
    assert.deepEqual(sent, [true]);
    document.visibilityState = 'hidden';
    view.onLiveReconnectAvailable();
    assert.equal(view.isPausedByUser(), true);
    document.visibilityState = 'visible';
    view.onLiveReconnectAvailable();
    assert.deepEqual(requested, []);
    assert.deepEqual(sent, [true]);
    view.onPlayerPlay();
    assert.deepEqual(sent, [true, false]);
});

test('停止を引き継いだ映像は pause イベントが無くても、次の退避へ停止を伝える', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const sent = [];
    const Container = loadContainer(['applyResumeIntent', 'scheduleWebPlayerPause', 'cancelWebPlayerPause'], {
        consumeWebResumeIntent: () => 'pause', document: { visibilityState: 'visible' }, window: globalThis,
        isNativeApp: () => true, backgroundAudioSession: { setPlaybackPaused: paused => sent.push(paused) },
    });
    const view = new Container();
    const video = { paused: true };
    Object.assign(view, { getVideo: () => ({ pause() {} }), getHtmlVideo: () => video, isWebPlayer: () => true });
    view.applyResumeIntent();
    t.mock.timers.tick(500);
    assert.equal(view.liveUserPaused, true);
    assert.deepEqual(sent, [true]);
});

test('再生・映像の切替・非表示で停止通知を取り消し、発火時にも表示状態と停止を確認する', t => {
    const { view, document, sent, video } = pauseView(t);
    view.onPause();
    view.onPlayerPlay();
    t.mock.timers.tick(500);
    view.onPause();
    view.resetWebPlayerPause();
    t.mock.timers.tick(500);
    assert.deepEqual(sent, [false, false]);
    view.onPause();
    document.visibilityState = 'hidden';
    t.mock.timers.tick(500);
    document.visibilityState = 'visible';
    view.onPause();
    video.paused = false;
    t.mock.timers.tick(500);
    video.paused = true;
    view.onPause();
    view.getHtmlVideo = () => ({ paused: true });
    t.mock.timers.tick(500);
    assert.deepEqual(sent, [false, false]);
});

test('背景音声から作り直した WebView の映像は再生・停止の指示を一度だけ適用する', () => {
    const { loadClientTs } = require('../support/clientTsLoader');
    const intent = loadClientTs(path.resolve(__dirname, '../../client/src/components/video/native/NativeResumeIntent.ts'));
    const Container = loadContainer(['applyResumeIntent'], { consumeWebResumeIntent: intent.consumeWebResumeIntent });
    const view = new Container();
    const actions = [];
    view.scheduleWebPlayerPause = () => {};
    view.getVideo = () => ({ pause: () => actions.push('pause'), resumeAutomatically: () => actions.push('play') });
    for (const paused of [false, true]) {
        intent.setResumePaused(paused);
        view.applyResumeIntent();
        view.applyResumeIntent();
    }
    assert.deepEqual(actions, ['play', 'pause']);
});

test('ネイティブ再生・内部の再接続・非表示中の停止は背景音声へ送らない', t => {
    const { view, document, sent } = pauseView(t);
    view.isWebPlayer = () => false;
    view.onPause();
    t.mock.timers.tick(500);
    view.isWebPlayer = () => true;
    view.liveRetryActive = true;
    view.onPause();
    t.mock.timers.tick(500);
    view.livePauseIntentUntil = Date.now() + 1000;
    document.visibilityState = 'hidden';
    view.onPause();
    document.visibilityState = 'visible';
    t.mock.timers.tick(500);
    assert.deepEqual(sent, []);
});

test('canplay が来なくても診断 tick で再生ボタン待ちを解除し、データ未着の待機と固まり検知は保つ', () => {
    const Container = loadContainer(['onPlaybackDiagnosticTick', 'observeDiagnosticProgress', 'markWaiting'], {});
    const view = new Container();
    let checks = 0;
    Object.assign(view, {
        checkClientFreezeRecovered() { checks++; },
        flushClientHealth() {}, bindLivePluginEvents() {}, syncControlsObservation() {},
    });
    for (const [paused, readyState, currentTime, start, waiting] of [
        [true, 2, 0, null, false], [true, 1, 0, 3, false], [true, 1, 3, 3, false],
        [true, 1, 3, 2, true], [true, 1, 0, null, true], [true, 0, 0, null, true],
        [false, 2, 0, 3, true], [false, 3, 1, null, false],
    ]) {
        const buffered = { length: start === null ? 0 : 1, start: () => start };
        view.getHtmlVideo = () => ({ paused, readyState, currentTime, buffered });
        view.waitingSince = 100;
        view.onPlaybackDiagnosticTick();
        assert.equal(view.waitingSince, waiting ? 100 : null);
    }
    assert.equal(checks, 8);
});

test('枯渇時間は直近の無進行だけを数え、過去30秒の正常再生を含めない', () => {
    const { updateLiveUnderrunSince } = loaded.exports;
    const observation = { at: 30000, currentTime: 25, previousCurrentTime: 25, bufferedAhead: 0, paused: false, readyState: 2 };
    let since = updateLiveUnderrunSince(null, observation);
    assert.equal(since, 30000);
    since = updateLiveUnderrunSince(since, { ...observation, at: 34000 });
    assert.equal(shouldRecoverLiveStream({ ...base, trigger: 'buffer-underrun', underrunDurationMs: 34000 - since }), false);
    assert.equal(updateLiveUnderrunSince(since, { ...observation, at: 35000, currentTime: 25.5 }), null);
    assert.equal(updateLiveUnderrunSince(since, { ...observation, at: 35000, bufferedAhead: 2 }), null);
    assert.equal(updateLiveUnderrunSince(since, { ...observation, at: 35000, paused: true }), null);
    assert.equal(updateLiveUnderrunSince(since, { ...observation, at: 35000, readyState: 3 }), null);
    assert.equal(shouldRecoverLiveStream({ ...base, trigger: 'buffer-underrun', underrunDurationMs: 35000 - since }), true);
});

test('直接配信のライブは終了時の pause を利用者の操作にせず、video を作り直す', () => {
    const View = loadContainer(['onPause', 'onEnded', 'isLiveDirectPlayback'], {});
    const view = new View();
    const requested = [];
    Object.assign(view, {
        videoParam: { type: 'Normal', isLive: true }, liveUserPaused: false,
        getHtmlVideo: () => ({ ended: true }), requestLiveReconnect: trigger => requested.push(trigger),
    });
    view.onPause();
    view.onEnded();
    assert.equal(view.liveUserPaused, false);
    assert.deepEqual(requested, ['stream-ended']);
});

test('直接配信のライブの再接続は reloadDirectPlayback で作り直す', () => {
    const View = loadContainer(['runLiveReconnect', 'LIVE_HLS_ATTEMPT_LIMIT_MS', 'LIVE_MPEGTS_ATTEMPT_LIMIT_MS'], {
        getLiveStreamRetryDelay, window: { setTimeout: () => 1 }, navigator: { onLine: true }, document: { visibilityState: 'visible' },
    });
    const view = new View();
    let reloads = 0;
    const player = { getActiveQualitySwitchId: () => null, reloadCurrentQuality: () => false, reloadDirectPlayback: async () => { reloads++; return true; } };
    Object.assign(view, { liveRetryActive: true, liveRetryAttempt: 0, videoParam: { type: 'Normal', isLive: true }, getVideo: () => player, getHtmlVideo: () => null });
    view.runLiveReconnect();
    assert.equal(reloads, 1);
});

test('再生ボタンを待つ映像は、pause イベントが無くても停止としてネイティブへ伝える', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const sent = [];
    const Container = loadContainer(['onCanplay', 'scheduleWebPlayerPause', 'cancelWebPlayerPause'], {
        document: { visibilityState: 'visible' }, window: globalThis,
        isNativeApp: () => true, backgroundAudioSession: { setPlaybackPaused: paused => sent.push(paused) },
    });
    const view = new Container();
    const video = { paused: true };
    Object.assign(view, {
        getHtmlVideo: () => video, getVideo: () => null, isWebPlayer: () => true,
        bindLivePluginEvents() {}, applyResumeIntent() {}, observeDiagnosticProgress() {}, observePlaybackStall() {},
        applyDataBroadcastingControl() {}, closeDocumentPipIfPlayerChanged() {}, applyResumePosition() {}, $emit() {},
    });
    view.onCanplay();
    t.mock.timers.tick(500);
    assert.deepEqual(sent, [true]);

    // 自動再生が始まる映像は、停止を伝えない
    sent.length = 0;
    view.onCanplay();
    video.paused = false;
    t.mock.timers.tick(500);
    assert.deepEqual(sent, []);
});
