'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');

// コンポーネントから指定したメンバーだけを取り出して実行する
function load(file, className, names, globals = {}, statics = '') {
    let source = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video', file), 'utf8');
    if (file.endsWith('.vue')) source = source.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
    const tree = ts.createSourceFile(`${className}.ts`, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const klass = tree.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === className);
    const members = names.map(name => {
        const member = klass.members.find(item => item.name?.getText(tree) === name);
        assert.ok(member, name);
        return member.getText(tree);
    });
    const js = ts.transpileModule(`class ${className} { ${members.join('\n')} } ${statics} return ${className};`, {
        compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    return new Function(...Object.keys(globals), js)(...Object.values(globals));
}

const container = (names, globals, statics) => load('VideoContainer.vue', 'VideoContainer', names, globals, statics);

test('再開位置の適用前に離脱しても、視聴位置を 0 で上書きしない', () => {
    const View = container(['savePlaybackPositionWithBeacon'], {});
    View.normalizePosition = value => value;
    const saved = [];
    const view = new View();
    Object.assign(view, {
        resumeReady: false, nativePosition: null, getVideoFileId: () => 1,
        getVideo: () => ({ getDuration: () => 1800, getCurrentTime: () => 0 }),
        videoApi: { savePlaybackPositionWithBeacon: (id, body) => saved.push(body) },
    });
    view.savePlaybackPositionWithBeacon();
    assert.deepEqual(saved, []);
    view.resumeReady = true;
    view.savePlaybackPositionWithBeacon();
    assert.equal(saved.length, 1);
});

function rebuildView(played) {
    const View = container(['resumeLivePlaybackAfterRebuild'], { document: { visibilityState: 'visible' } });
    const view = new View();
    const events = [];
    const player = { resumeAutomatically: async () => { events.push('resume'); return played; } };
    Object.assign(view, {
        liveRetryActive: true, liveRetryAttempt: 1, liveUserPaused: false, liveRetryOldVideo: {},
        getVideo: () => player, getHtmlVideo: () => ({}), cancelLiveReconnect: () => events.push('cancel'),
    });
    return { view, events };
}

test('再接続で作り直した映像は、利用者が止めていなければ再生する', async () => {
    const { view, events } = rebuildView(true);
    await view.resumeLivePlaybackAfterRebuild();
    assert.deepEqual(events, ['resume']);
    assert.equal(view.liveUserPaused, false);
    view.liveUserPaused = true;
    await view.resumeLivePlaybackAfterRebuild();
    assert.deepEqual(events, ['resume']);
});

test('作り直した映像の自動再生を拒否されたら、再接続を繰り返さず操作を待つ', async () => {
    const { view, events } = rebuildView(false);
    await view.resumeLivePlaybackAfterRebuild();
    assert.deepEqual(events, ['resume', 'cancel']);
    assert.equal(view.liveUserPaused, true);
});

test('resumeAutomatically は拒否を検出して停止表示と案内を出し、中断は拒否にしない', async () => {
    const Base = load('BaseVideo.ts', 'BaseVideo', ['resumeAutomatically']);
    for (const [name, expected] of [['NotAllowedError', false], ['AbortError', true], [null, true]]) {
        const events = [];
        const view = new Base();
        view.dp = {
            video: { paused: false, play: async () => { if (name) throw Object.assign(new Error(name), { name }); } },
            play: () => events.push('play'), pause: () => events.push('pause'), notice: () => events.push('notice'),
        };
        assert.equal(await view.resumeAutomatically(), expected);
        assert.deepEqual(events, name === 'NotAllowedError' ? ['pause', 'notice'] : name === null ? ['play'] : []);
    }
});

test('ライブの音声切替で配信を作り直したら、再生中だった場合だけ再開する', async () => {
    const Live = load('LiveHLSVideo.vue', 'LiveHLSVideo', ['switchLiveAudioTrack'], {
        decideAudioTrackSwitch: () => 'reconnect', isLiveTimeshiftEnabled: () => false,
    });
    for (const paused of [false, true]) {
        const events = [];
        const view = new Live();
        Object.assign(view, {
            lifetime: new AbortController(), liveStartGeneration: 0, currentMode: 0, currentAudioTrack: 'main', pendingAudioTrack: null,
            channelId: 1, dp: { video: { paused } }, invalidateLiveStart() {}, isEmbeddedAudioSwitchMode: () => false,
            resolveStreamAudioTrack: x => x, waitForEnabled: async () => {}, reapplyEmbeddedAudioTrack: async () => {},
            initVideoSetting: autoStart => events.push(`init:${autoStart}`), resumeAutomatically: async () => events.push('resume'),
            videoState: { start: async () => 2, isTimeshiftEnabled: () => false, getStreamId: () => 2, stopPreviousStream: async () => {}, stopStream: async () => {} },
        });
        await view.switchLiveAudioTrack('sub');
        assert.deepEqual(events, paused ? ['init:false'] : ['init:true', 'resume']);
    }
});

test('M2TS-LL の作り直し後は、読み込み待ちを停滞に数えない状態へ戻す', () => {
    const Live = load('LiveMpegTsVideo.vue', 'LiveMpegTsVideo', ['initVideoSetting']);
    const view = new Live();
    view.hasLivePlayed = true;
    view.containerElement = null;
    view.initVideoSetting();
    assert.equal(view.hasLivePlayed, false);
});

test('映像フレームが無くても、再生位置が進み続ければ再接続を終える', () => {
    const View = container(['observeLiveRetryProgress']);
    const view = new View();
    const video = { paused: false, currentTime: 10 };
    let cancelled = 0;
    Object.assign(view, {
        liveRetryActive: true, liveRetryAttempt: 1, liveRetryOldVideo: {}, liveProgressVideo: null,
        getHtmlVideo: () => video, cancelLiveReconnect: () => cancelled++,
    });
    // 飛びは数えない
    for (const time of [10, 40, 40, 40.5, 41]) { video.currentTime = time; view.observeLiveRetryProgress(); }
    assert.equal(cancelled, 0);
    for (const time of [41.5, 42]) { video.currentTime = time; view.observeLiveRetryProgress(); }
    assert.equal(cancelled, 1);
});

test('直接配信の作り直しが失敗しても、ミュートと再生速度を次の作り直しへ引き継ぐ', async () => {
    const Base = load('BaseVideo.ts', 'BaseVideo', ['reloadDirectPlayback'], { window: { setTimeout, clearTimeout } }, 'BaseVideo.DIRECT_RELOAD_TIMEOUT_MS = 1000;');
    const videos = [];
    const makeVideo = state => {
        const listeners = {};
        const video = { currentTime: 0, paused: false, volume: 1, muted: false, playbackRate: 1, ...state, listeners,
            addEventListener: (name, fn) => { listeners[name] = fn; }, removeEventListener: () => {}, pause() {} };
        videos.push(video);
        return video;
    };
    const view = new Base();
    Object.assign(view, {
        dp: { video: makeVideo({ volume: 0.3, muted: true, playbackRate: 1.5 }) },
        canReloadDirectPlayback: () => true, shouldRestoreDirectPosition: () => false, destroyPlayer() {},
        initVideoSetting() { this.dp = { video: makeVideo() }; },
    });
    const first = view.reloadDirectPlayback();
    assert.equal(videos[1].muted, true);
    videos[1].listeners.error();
    assert.equal(await first, false);
    // 失敗した映像の値が壊れていても、最初の値を使う
    videos[1].muted = false;
    const second = view.reloadDirectPlayback();
    videos[2].listeners.loadedmetadata();
    assert.equal(await second, true);
    assert.deepEqual([videos[2].volume, videos[2].muted, videos[2].playbackRate], [0.3, true, 1.5]);
});

function directView() {
    const View = container(['checkLiveDirectUnsupported'], {}, 'VideoContainer.LIVE_DIRECT_MEDIA_ERROR_LIMIT = 3;');
    const view = new View();
    const notices = [];
    let video;
    Object.assign(view, {
        videoParam: { type: 'Normal', isLive: true }, liveDirectPlayed: false, liveDirectUnsupported: false, liveDirectMediaErrors: 0,
        getHtmlVideo: () => video, cancelLiveReconnect() {}, snackbarState: { open: value => notices.push(value) },
    });
    return { view, notices, fail: code => { video = { error: { code } }; return view.checkLiveDirectUnsupported(); } };
}

test('一度も再生できない直接配信の形式エラーは回数で打ち切り、理由を表示する', () => {
    const { notices, fail } = directView();
    assert.equal(fail(4), false);
    assert.equal(fail(4), false);
    assert.equal(fail(4), true);
    assert.equal(notices.length, 1);
    assert.match(notices[0].text, /エラー 4/);
});

test('再生できていた直接配信とネットワークエラーは打ち切らない', () => {
    const played = directView();
    played.view.liveDirectPlayed = true;
    for (let i = 0; i < 5; i++) assert.equal(played.fail(3), false);
    const network = directView();
    for (let i = 0; i < 5; i++) assert.equal(network.fail(2), false);
});

test('Space による停止は利用者の操作として扱い、入力欄の Space は扱わない', () => {
    const View = container(['onPlayKeyCapture']);
    const view = new View();
    view.livePauseIntentUntil = 0;
    view.onPlayKeyCapture({ code: 'Space', key: ' ', target: { tagName: 'INPUT' } });
    assert.equal(view.livePauseIntentUntil, 0);
    view.onPlayKeyCapture({ code: 'Space', key: ' ', target: { tagName: 'BODY' } });
    assert.ok(view.livePauseIntentUntil > Date.now());
});
