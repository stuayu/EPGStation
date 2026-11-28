'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/PlaybackFreezeRecoveryUtil.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const {
    canRecoverPlaybackFreeze,
    createPlaybackFreezeRecoveryState,
    decidePlaybackFreezeRecovery,
    PLAYBACK_FREEZE_EPISODE_MS,
    updatePlaybackFreezeHealthyPlayback,
} = loaded.exports;

test('固まりの復旧は録画・ライブの配信だけを対象にする', () => {
    for (const type of ['LiveHLS', 'LiveMpegTs', 'RecordedHLS', 'RecordedStreaming']) {
        assert.equal(canRecoverPlaybackFreeze(type), true, type);
    }
    for (const type of ['Normal', 'OfflineHLS', 'OfflineOriginalMpeg2', 'OfflineOriginalHevc']) {
        assert.equal(canRecoverPlaybackFreeze(type), false, type);
    }
});

test('buffered-freeze は最初に微小シークを試し、次からは同一画質の作り直しに移る', () => {
    const first = decidePlaybackFreezeRecovery('buffered-freeze', createPlaybackFreezeRecoveryState(), 1_000);
    assert.equal(first.action, 'nudge');
    assert.equal(first.state.recoveries, 1);
    assert.equal(first.state.nudged, true);

    const second = decidePlaybackFreezeRecovery('buffered-freeze', first.state, 7_000);
    assert.equal(second.action, 'reload');
    assert.equal(second.state.recoveries, 2);
});

test('video-frozen は微小シークを挟まず、最初から同一画質の作り直しを行う', () => {
    const decision = decidePlaybackFreezeRecovery('video-frozen', createPlaybackFreezeRecoveryState(), 1_000);

    assert.equal(decision.action, 'reload');
    assert.equal(decision.state.nudged, false);
});

test('同じエピソードで 3 回復旧しても直らなければ 4 回目は give-up になる', () => {
    let state = createPlaybackFreezeRecoveryState();
    const actions = [];
    for (const [kind, now] of [
        ['buffered-freeze', 0],
        ['buffered-freeze', 10_000],
        ['video-frozen', 20_000],
        ['buffered-freeze', 30_000],
    ]) {
        const decision = decidePlaybackFreezeRecovery(kind, state, now);
        actions.push(decision.action);
        state = decision.state;
    }

    assert.deepEqual(actions, ['nudge', 'reload', 'reload', 'give-up']);
});

test('時間の経過だけでは復旧回数をリセットしない', () => {
    const last = decidePlaybackFreezeRecovery('video-frozen', createPlaybackFreezeRecoveryState(), 0);
    const next = decidePlaybackFreezeRecovery('buffered-freeze', last.state, PLAYBACK_FREEZE_EPISODE_MS + 1);

    assert.equal(next.action, 'nudge');
    assert.equal(next.state.recoveries, 2);
});

test('正常再生が 60 秒連続したときだけ復旧回数をリセットできる', () => {
    let state = null;
    for (let i = 0; i <= 60; i++) {
        const result = updatePlaybackFreezeHealthyPlayback(state, { at: i * 1000, currentTime: i, kind: 'none', paused: false, seeking: false, hidden: false, readyState: 4 });
        state = result.state;
        assert.equal(result.reset, i === 60);
    }
});

test('停止や観測間隔の欠落は正常再生の連続時間を中断する', () => {
    const sample = { at: 0, currentTime: 0, kind: 'none', paused: false, seeking: false, hidden: false, readyState: 4 };
    let state = updatePlaybackFreezeHealthyPlayback(null, sample).state;
    for (const invalid of [{ paused: true }, { seeking: true }, { hidden: true }, { readyState: 1 }, { kind: 'buffer-underrun' }]) {
        assert.equal(updatePlaybackFreezeHealthyPlayback(state, { ...sample, at: 1000, currentTime: 1, ...invalid }).state, null);
    }
    assert.equal(updatePlaybackFreezeHealthyPlayback(state, { ...sample, at: 1000 }).state, null);
    assert.equal(updatePlaybackFreezeHealthyPlayback(state, { ...sample, at: 3000, currentTime: 3 }).state, null);
});

test('エピソード内の固まりは、時間を空けずに続いても同じ一件として数える', () => {
    const last = decidePlaybackFreezeRecovery('video-frozen', createPlaybackFreezeRecoveryState(), 0);
    const next = decidePlaybackFreezeRecovery('video-frozen', last.state, PLAYBACK_FREEZE_EPISODE_MS - 1);

    assert.equal(next.action, 'reload');
    assert.equal(next.state.recoveries, 2);
});

test('画質切替中の再要求は拒否し、対象世代だけ再生成して遅延 URL 解決を無効にする', async () => {
    const baseSource = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/BaseVideo.ts'), 'utf8');
    const compiled = ts.transpileModule(baseSource, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
    const baseModule = { exports: {} };
    const stubRequire = name => {
        if (name === 'vue-facing-decorator') return { Vue: class {} };
        if (name.endsWith('PlaybackGenerationUtil')) return { isPlaybackGenerationCurrent: (a, b) => a === b };
        if (name.endsWith('PlaybackUrlUtil')) return { requirePlaybackUrl: url => url };
        if (name.endsWith('DPlayerEnhancer')) return { __esModule: true, default: { ensureSpeedCurrent() {} } };
        return { default: {} };
    };
    new Function('require', 'module', 'exports', compiled)(stubRequire, baseModule, baseModule.exports);
    const video = Object.create(baseModule.exports.default.prototype);
    const oldDocument = global.document;
    global.document = { fullscreenElement: null, pictureInPictureElement: null };
    try {
        let resolveUrl;
        let switches = 0;
        let rebuilt = 0;
        const dp = {
            options: { video: { quality: [{ container: 'hls', mode: 0, name: '画質' }] } },
            qualityIndex: 0, switchingQuality: false,
            video: { volume: 1, muted: false, playbackRate: 1 },
            switchQuality() { switches++; }, notice() {},
        };
        Object.assign(video, {
            dp, isResolvingQuality: false, qualitySwitchTraceId: 0, qualitySwitchTrace: null,
            playbackGeneration: 0, isProgrammaticQualitySwitch: false, forceQualityReloadRequested: false,
            beginRecordedJikkyoTransition() {}, getJikkyoPlaybackTime() { return 0; }, $emit() {}, isShowingSubtitle() { return false; },
            destroyPlayer() { this.playbackGeneration++; this.dp = null; this.qualitySwitchTrace = null; this.isResolvingQuality = false; },
            initVideoSetting() { rebuilt++; },
        });
        video.setupQualitySwitch({ container: 'hls', resolveUrl: () => new Promise(resolve => { resolveUrl = resolve; }) });
        dp.switchingQuality = true;
        assert.equal(video.reloadCurrentQuality(), false);
        dp.switchingQuality = false;
        assert.equal(video.reloadCurrentQuality(), true);
        const id = video.getActiveQualitySwitchId();
        assert.equal(video.reloadCurrentQuality(), false);
        assert.equal(video.cancelQualitySwitch(id + 1), false);
        assert.equal(video.cancelQualitySwitch(id), true);
        assert.equal(rebuilt, 1);
        resolveUrl('/late');
        await Promise.resolve();
        assert.equal(switches, 0);
        assert.equal(video.cancelQualitySwitch(id), false);
        // URL 解決後に DPlayer の切替が始まったまま canplay が来ない場合も再生成する。
        dp.switchQuality = () => { switches++; dp.switchingQuality = true; };
        video.dp = dp;
        dp.qualityIndex = 0;
        video.markCurrentQuality = () => {};
        video.setupQualitySwitch({ container: 'hls', resolveUrl: async () => '/ready' });
        assert.equal(video.reloadCurrentQuality(), true);
        const nextId = video.getActiveQualitySwitchId();
        await Promise.resolve();
        assert.equal(switches, 1);
        assert.equal(dp.switchingQuality, true);
        assert.equal(video.cancelQualitySwitch(nextId), true);
        assert.equal(rebuilt, 2);
        // 旧 video の canplay や URL 解決失敗は、その世代の成功には数えない。
        video.dp = dp;
        const previousVideo = dp.video;
        video.qualitySwitchTrace = { id: 3, fromMode: 0, targetMode: 0, startedAt: performance.now(), oldVideo: previousVideo };
        video.pendingQualityPlaybackReady = null;
        video.pendingRecordedJikkyoPlaybackTime = null;
        video.onCanplay();
        assert.equal(video.isQualitySwitchReady(3), false);
        dp.video = {};
        video.onCanplay();
        assert.equal(video.isQualitySwitchReady(3), true);
        assert.equal(video.isQualitySwitchReady(4), false);
    } finally {
        global.document = oldDocument;
    }
});

test('canplay 不着の期限切れは次の復旧を試し、上限で通知する', () => {
    const vue = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/VideoContainer.vue'), 'utf8');
    const script = vue.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
    const tree = ts.createSourceFile('VideoContainer.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const klass = tree.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'VideoContainer');
    const names = ['recoverPlaybackFreeze', 'observePlaybackStall'];
    const methods = names.map(name => klass.members.find(member => member.name?.getText(tree) === name).getText(tree));
    const harness = `class VideoContainer { static PLAYBACK_FREEZE_COOLDOWN_MS = 10000; static PLAYBACK_FREEZE_RELOAD_GUARD_MS = 30000; static PLAYBACK_STALL_STARTUP_GRACE_MS = 12000; ${methods.join('\n')} } return VideoContainer;`;
    const js = ts.transpileModule(harness, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
    const Container = new Function('canRecoverPlaybackFreeze', 'decidePlaybackFreezeRecovery', 'PLAYBACK_FREEZE_NUDGE_SEC', js)(canRecoverPlaybackFreeze, decidePlaybackFreezeRecovery, 0.1);
    const view = new Container();
    let id = 0;
    let active = null;
    let cancelled = 0;
    let notifications = 0;
    const target = { reloadCurrentQuality() { active = ++id; return true; }, getActiveQualitySwitchId() { return active; }, cancelQualitySwitch(value) { assert.equal(value, active); active = null; cancelled++; } };
    Object.assign(view, {
        videoParam: { type: 'LiveHLS' }, playbackFreezeRecoveryState: createPlaybackFreezeRecoveryState(),
        playbackFreezeGaveUp: false, playbackFreezeCooldownUntil: 0, playbackFreezeRecoveringUntil: 0,
        playbackFreezeSwitchId: null, playbackFreezeRetryKind: null, playbackStallTimerId: 1,
        getVideo: () => target, suppressPlaybackStallDetection() {}, snackbarState: { open() { notifications++; } },
    });
    const oldDocument = global.document;
    const originalNow = Date.now;
    global.document = { visibilityState: 'hidden' };
    try {
        view.recoverPlaybackFreeze('video-frozen', 1000);
        for (const now of [31000, 61000, 91000]) {
            Date.now = () => now;
            view.observePlaybackStall('poll');
        }
        assert.equal(id, 3);
        assert.equal(cancelled, 3);
        assert.equal(view.playbackFreezeGaveUp, true);
        assert.equal(notifications, 1);
    } finally {
        Date.now = originalNow;
        global.document = oldDocument;
    }
});
