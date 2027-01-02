'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
clientRequire('reflect-metadata');

function loadState() {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/model/state/onair/LiveHLSVideoState.ts'), 'utf8');
    const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true } }).outputText;
    const keeps = new Map();
    const module = { exports: {} };
    const req = id => id.endsWith('/HlsKeepAlive') ? { startHlsKeepAlive: (_api, stream, onLost) => {
        keeps.set(stream, onLost);
        return () => keeps.delete(stream);
    } } : clientRequire(id);
    new Function('require', 'module', 'exports', js)(req, module, module.exports);
    return { State: module.exports.default, keeps };
}

test('画質切替中は旧配信と候補の両方を維持し、失敗時は候補だけ回収する', async () => {
    const { State, keeps } = loadState();
    let id = 0;
    const stopped = [];
    const state = new State({ startLiveHLS: async () => ({ streamId: ++id }), stop: async value => stopped.push(value) });
    await state.start(1, 0);
    await state.start(1, 1);
    assert.deepEqual([...keeps.keys()], [1, 2]);
    await state.stopStream(2);
    assert.deepEqual(stopped, [2]);
    assert.deepEqual([...keeps.keys()], [1]);
    assert.equal(state.getStreamId(), 1);
    await state.stop();
    assert.deepEqual(stopped, [2, 1]);
    assert.equal(keeps.size, 0);
});

test('旧配信の失効は通知せず、現在の配信の失効を一度通知する', async () => {
    const { State, keeps } = loadState();
    let id = 0;
    let lost = 0;
    const state = new State({ startLiveHLS: async () => ({ streamId: ++id }), stop: async () => {} });
    state.setOnStreamLost(() => lost++);
    await state.start(1, 0);
    await state.start(1, 1);
    keeps.get(1)();
    assert.equal(lost, 0);
    keeps.get(2)();
    assert.equal(lost, 1);
    assert.equal(state.getStreamId(), null);
    await state.stop();
});

function loadLiveMethods(names, globals = {}) {
    const vue = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/LiveHLSVideo.vue'), 'utf8');
    const script = vue.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
    const tree = ts.createSourceFile('LiveHLSVideo.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const klass = tree.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'LiveHLSVideo');
    const methods = klass.members.filter(member => names.includes(member.name?.getText(tree))).map(member => member.getText(tree));
    const js = ts.transpileModule(`class LiveHLSVideo { ${methods.join('\n')} } LiveHLSVideo.WAIT_ENABLED_LIMIT=0.02; LiveHLSVideo.WAIT_ENABLED_INTERVAL_MS=1; return LiveHLSVideo;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    return new Function(...Object.keys(globals), js)(...Object.values(globals));
}

test('有効化照会が応答しなくても期限で終了し、遅い成功を採用しない', async () => {
    const Live = loadLiveMethods(['waitForEnabled']);
    const view = new Live();
    let reply;
    let signal;
    view.videoState = { getStreamId: () => 4, isEnabled: s => { signal = s; return new Promise(resolve => { reply = resolve; }); } };
    const waiting = view.waitForEnabled(4);
    await assert.rejects(waiting, /StreamIsNotEnabled/);
    assert.equal(signal.aborted, true);
    reply(true);
});

test('取消しは保留中の照会を中断する', async () => {
    const Live = loadLiveMethods(['waitForEnabled', 'invalidateLiveStart']);
    const view = new Live();
    let signal;
    view.liveStartGeneration = 0;
    view.videoState = { getStreamId: () => 4, isEnabled: s => { signal = s; return new Promise(() => {}); }, invalidatePendingStart() {} };
    const waiting = view.waitForEnabled(4);
    view.invalidateLiveStart();
    await assert.rejects(waiting, /LiveHLSStartSuperseded/);
    assert.equal(signal.aborted, true);
});

test('音声情報の取得中に画面を離れた場合は配信を開始しない', async () => {
    const Live = loadLiveMethods(['mounted']);
    const view = new Live();
    let starts = 0;
    const lifetime = new AbortController();
    Object.assign(view, {
        lifetime, liveStartGeneration: 0, audioTrackUpdateGeneration: 0,
        $refs: { container: {} }, channelId: 1, mode: 0,
        startAutoBufferTimer() {},
        socketIoModel: { onUpdateOnAirProgram() {} },
        videoState: { setOnStreamLost() {} },
        channelsApiModel: { getLiveAudioTrackInfo: () => new Promise(() => {}) },
        retryLiveStart: async () => { starts++; },
    });
    // mounted の画質初期化が参照する共通 util を注入する。
    const vue = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/LiveHLSVideo.vue'), 'utf8');
    const script = vue.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
    const tree = ts.createSourceFile('LiveHLSVideo.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const klass = tree.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'LiveHLSVideo');
    const method = klass.members.find(member => member.name?.getText(tree) === 'mounted').getText(tree);
    const js = ts.transpileModule(`class LiveHLSVideo { ${method} } LiveHLSVideo.AUDIO_INFO_TIMEOUT_MS=3000; return LiveHLSVideo;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const Mounted = new Function('StreamQualityUtil', js)({ getLiveModeNames: () => [], normalizeMode: () => 0 });
    Object.setPrototypeOf(view, Mounted.prototype);
    const promise = view.mounted();
    lifetime.abort();
    await promise;
    assert.equal(starts, 0);
});

test('準備失敗を通知し配信停止の応答を待たずに回収する', async () => {
    const vue = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/LiveHLSVideo.vue'), 'utf8');
    const script = vue.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
    const tree = ts.createSourceFile('LiveHLSVideo.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const klass = tree.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'LiveHLSVideo');
    const method = klass.members.find(member => member.name?.getText(tree) === 'retryLiveStart').getText(tree);
    const js = ts.transpileModule(`class LiveHLSVideo { ${method} } return LiveHLSVideo;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const Live = new Function('isLiveTimeshiftEnabled', js)(Boolean);
    const view = new Live();
    const stopped = [];
    const errors = [];
    Object.assign(view, {
        lifetime: new AbortController(), liveStartGeneration: 0, channelId: 1, currentMode: 0,
        resolveStreamAudioTrack: () => 'all',
        videoState: { start: async () => 7, isTimeshiftEnabled: () => false, stopStream: id => { stopped.push(id); return new Promise(() => {}); } },
        waitForEnabled: async () => { throw new Error('failed'); },
        $emit: (name, err) => errors.push([name, err.message]),
    });
    const oldError = console.error;
    console.error = () => {};
    try { await view.retryLiveStart(); } finally { console.error = oldError; }
    assert.deepEqual(stopped, [7]);
    assert.deepEqual(errors, [['error', 'failed']]);
});

test('番組情報が欠落中は音声を維持し、単音声が確定して初めて主音声へ切り替える', async () => {
    const vue = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/LiveHLSVideo.vue'), 'utf8');
    const script = vue.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
    const tree = ts.createSourceFile('LiveHLSVideo.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const klass = tree.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'LiveHLSVideo');
    const method = klass.members.find(member => member.name?.getText(tree) === 'onUpdateOnAirProgram').getText(tree);
    const js = ts.transpileModule(`class LiveHLSVideo { ${method} } LiveHLSVideo.AUDIO_INFO_RETRY_MS=5000; return LiveHLSVideo;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const Live = new Function('ProgramAudioTrackUtil', js)({ resolveCurrentTrack: () => 'main' });
    const view = new Live();
    let known = false;
    const switches = [];
    Object.assign(view, {
        channelId: 1, audioTrackUpdateGeneration: 0, currentAudioTrack: 'sub', lifetime: new AbortController(), dp: {},
        channelsApiModel: { getLiveAudioTrackInfo: async () => ({ tracks: [], known }) },
        setupLiveAudioTrackSwitch() {},
        switchLiveAudioTrack: async track => { switches.push([view.currentAudioTrack, track]); view.currentAudioTrack = track; },
    });
    await view.onUpdateOnAirProgram({ channelIds: [1] });
    assert.deepEqual(switches, []);
    assert.equal(view.currentAudioTrack, 'sub');
    known = true;
    await view.onUpdateOnAirProgram({ channelIds: [1] });
    assert.deepEqual(switches, [['sub', 'main']]);
    assert.equal(view.currentAudioTrack, 'main');
});

function audioSwitchView(videoState) {
    const vue = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/LiveHLSVideo.vue'), 'utf8');
    const script = vue.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
    const tree = ts.createSourceFile('LiveHLSVideo.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const klass = tree.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'LiveHLSVideo');
    const method = klass.members.find(member => member.name?.getText(tree) === 'switchLiveAudioTrack').getText(tree);
    const js = ts.transpileModule(`class LiveHLSVideo { ${method} } return LiveHLSVideo;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const Live = new Function('decideAudioTrackSwitch', 'isLiveTimeshiftEnabled', js)((from, to) => (from === to ? 'noop' : 'reconnect'), Boolean);
    const view = new Live();
    const errors = [];
    Object.assign(view, {
        lifetime: new AbortController(), liveStartGeneration: 0, currentAudioTrack: 'main', pendingAudioTrack: null, currentMode: 0,
        invalidateLiveStart() { this.liveStartGeneration++; }, isEmbeddedAudioSwitchMode: () => false,
        resolveStreamAudioTrack: x => x, waitForEnabled: async () => {}, initVideoSetting() {}, reapplyEmbeddedAudioTrack: async () => {},
        $emit: name => errors.push(name), videoState,
    });
    return { view, errors };
}

test('音声再接続中に離脱した場合は、遅れて成功した配信だけを回収する', async () => {
    let finishStart;
    const stopped = [];
    const { view } = audioSwitchView({
        start: () => new Promise(resolve => { finishStart = resolve; }),
        getStreamId: () => 1, stopStream: async id => stopped.push(id),
    });
    const switching = view.switchLiveAudioTrack('sub');
    view.lifetime.abort();
    finishStart(2);
    await assert.rejects(switching, /Superseded/);
    assert.deepEqual(stopped, [2]);
});

test('音声再接続は新配信の準備ができるまで旧配信を止めない', async () => {
    const calls = [];
    const { view } = audioSwitchView({
        start: async () => { calls.push('start'); return 2; },
        stop: async () => calls.push('stop'),
        isTimeshiftEnabled: () => false, getStreamId: () => 1,
        stopPreviousStream: async () => calls.push('stopPrevious'),
    });
    await view.switchLiveAudioTrack('sub');
    assert.deepEqual(calls, ['start', 'stopPrevious']);
    assert.equal(view.currentAudioTrack, 'sub');
});

test('音声再接続の準備に失敗した場合は旧配信と音声の選択を維持する', async () => {
    const stopped = [];
    const { view, errors } = audioSwitchView({
        start: async () => 2, isTimeshiftEnabled: () => false, getStreamId: () => 1,
        stopStream: async id => stopped.push(id),
    });
    view.waitForEnabled = async () => { throw new Error('not enabled'); };
    await assert.rejects(view.switchLiveAudioTrack('sub'), /not enabled/);
    assert.deepEqual(stopped, [2]);
    assert.equal(view.currentAudioTrack, 'main');
    assert.equal(view.pendingAudioTrack, null);
    assert.deepEqual(errors, []);
});

test('切替中に元の音声へ戻す操作は、候補を取り消して再生中の配信を使う', async () => {
    let finishStart;
    const calls = [];
    const { view } = audioSwitchView({
        start: () => new Promise(resolve => { finishStart = resolve; }),
        getStreamId: () => 1,
        stopCandidateStream: async () => calls.push('stopCandidate'),
        stopStream: async id => calls.push(id),
    });
    const toSub = view.switchLiveAudioTrack('sub');
    await view.switchLiveAudioTrack('main');
    finishStart(2);
    await assert.rejects(toSub, /Superseded/);
    assert.deepEqual(calls, ['stopCandidate', 2]);
    assert.equal(view.currentAudioTrack, 'main');
    assert.equal(view.pendingAudioTrack, null);
});


test('音声情報が遅くても配信開始を待たせず、遅い情報はメニューへ反映する', async () => {
    const Live = loadLiveMethods(['mounted'], { StreamQualityUtil: { getLiveModeNames: () => [], normalizeMode: () => 0 } });
    const view = new Live();
    let reply;
    let starts = 0;
    let menus = 0;
    Object.assign(view, {
        lifetime: new AbortController(), liveStartGeneration: 0, audioTrackUpdateGeneration: 0,
        $refs: { container: {} }, channelId: 1, mode: 0, dp: {},
        startAutoBufferTimer() {}, socketIoModel: { onUpdateOnAirProgram() {} },
        videoState: { setOnStreamLost() {} },
        channelsApiModel: { getLiveAudioTrackInfo: () => new Promise(resolve => { reply = resolve; }) },
        retryLiveStart: async () => { starts++; }, setupLiveAudioTrackSwitch: () => menus++,
    });
    const mounting = view.mounted();
    await Promise.resolve();
    assert.equal(starts, 1);
    assert.equal(menus, 0);
    reply({ tracks: [{ name: '主音声' }], known: true });
    await mounting;
    assert.equal(menus, 1);
    assert.equal(view.audioTracksKnown, true);
});

test('auto は既存 hls.js の秒指定を更新し、初回 playing 前の waiting は昇格しない', () => {
    const profileSource = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/LiveBufferProfileUtil.ts'), 'utf8');
    const js = ts.transpileModule(profileSource, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
    const module = { exports: {} };
    new Function('module', 'exports', js)(module, module.exports);
    const { transitionAutoLiveBufferState, getHlsTimeshiftBufferConfig, getHlsSafeLiveLatencyConfig } = module.exports;
    const Live = loadLiveMethods(['updateAutoBuffer', 'applyHlsLatency'], {
        transitionAutoLiveBufferState, getHlsSafeLiveLatencyConfig, container: { get: () => ({ getSavedValue: () => ({ liveBufferProfile: 'auto' }) }) },
    });
    const view = new Live();
    const hls = { config: {}, targetLatency: 1.8 };
    Object.assign(view, {
        autoBufferState: { level: 0, lastAdjustmentAt: 0 }, dp: { options: { pluginOptions: {} }, plugins: { hls } },
        getLiveBufferConfig: () => getHlsTimeshiftBufferConfig('auto', view.autoBufferState.level, false),
    });
    view.updateAutoBuffer('waiting');
    assert.equal(hls.targetLatency, 3);
    assert.equal(hls.config.liveMaxLatencyDuration, 9);
    view.updateAutoBuffer('waiting');
    assert.equal(hls.targetLatency, 6);
    hls.latestLevelDetails = { targetduration: 5 };
    view.getLiveBufferConfig = target => getHlsTimeshiftBufferConfig('balanced', 0, true, target);
    view.applyHlsLatency(hls);
    assert.equal(hls.targetLatency, 15);
    assert.equal(hls.config.liveMaxLatencyDuration, 3010);
    const vue = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/LiveHLSVideo.vue'), 'utf8');
    const tree = ts.createSourceFile('Live.ts', vue.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1], ts.ScriptTarget.Latest, true);
    const klass = tree.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'LiveHLSVideo');
    const method = klass.members.find(node => node.name?.getText(tree) === 'onWaiting').getText(tree);
    const waitingJs = ts.transpileModule(`class BaseVideo { onWaiting() {} } class Live extends BaseVideo { ${method} } return Live;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const Waiting = new Function('container', waitingJs)({ get: () => ({ getSavedValue: () => ({ liveBufferProfile: 'auto' }) }) });
    const waiting = new Waiting();
    let adjustments = 0;
    waiting.updateAutoBuffer = () => adjustments++;
    waiting.hasLivePlayed = false;
    waiting.onWaiting();
    assert.equal(adjustments, 0);
    waiting.hasLivePlayed = true;
    waiting.onWaiting();
    assert.equal(adjustments, 1);
});

test('実プレイリストのパート有無を既存 hls.js へ反映し旧プレイヤーの更新を拒否する', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/LiveBufferProfileUtil.ts'), 'utf8');
    const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
    const module = { exports: {} };
    new Function('module', 'exports', js)(module, module.exports);
    const { getHlsLiveBufferConfig, getHlsSafeLiveLatencyConfig } = module.exports;
    const Live = loadLiveMethods(['bindHlsLatency', 'applyHlsLatency'], { getHlsSafeLiveLatencyConfig });
    const view = new Live();
    let updates;
    let bindings = 0;
    const hls = {
        config: getHlsLiveBufferConfig('balanced'),
        set targetLatency(value) { this.config.liveSyncDuration = value; },
        on(event, callback) { assert.equal(event, 'hlsLevelUpdated'); updates = callback; bindings++; },
    };
    Object.assign(view, { dp: { plugins: { hls } }, latencyPlugins: new WeakSet(), getLiveBufferConfig: () => getHlsLiveBufferConfig('balanced') });
    view.bindHlsLatency();
    view.bindHlsLatency();
    assert.equal(bindings, 1);
    updates('', { details: { targetduration: 1 } });
    assert.equal(hls.config.liveSyncDuration, 3);
    assert.equal(hls.config.initialLiveManifestSize, 3);
    updates('', { details: { targetduration: 1, partHoldBack: 0.801, partList: [{}] } });
    assert.equal(hls.config.liveSyncDuration, 1.8);
    assert.equal(hls.config.initialLiveManifestSize, 1);
    view.dp = { plugins: { hls: {} } };
    updates('', { details: { targetduration: 5 } });
    assert.equal(hls.config.liveSyncDuration, 1.8);
});
