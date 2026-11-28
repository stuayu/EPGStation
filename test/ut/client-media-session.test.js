'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');

// client の TS を transpile して評価する (既存の client UT と同じ方式)。
// 3 つのコントローラは import を持たないため、ブラウザ API はすべてテスト側で注入する
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');

function loadModule(fileName) {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/media', fileName), 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const loaded = { exports: {} };
    new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
    return loaded.exports;
}

const mediaSessionModule = loadModule('MediaSessionController.ts');
const wakeLockModule = loadModule('WakeLockController.ts');
const pipModule = loadModule('DocumentPipController.ts');

const MediaSessionController = mediaSessionModule.default;
const WakeLockController = wakeLockModule.default;
const DocumentPipController = pipModule.default;

/** ハンドラを記録する MediaSession のモック */
function fakeMediaSession(options = {}) {
    const handlers = new Map();
    const positionCalls = [];
    const session = {
        metadata: undefined,
        playbackState: 'none',
        handlers,
        positionCalls,
        setActionHandler(action, handler) {
            if (options.throwOn === action) throw new TypeError(`unsupported: ${action}`);
            handlers.set(action, handler);
        },
    };
    if (options.withPosition !== false) {
        session.setPositionState = state => positionCalls.push(state);
    }
    return session;
}

function handlerHandlers(overrides = {}) {
    const calls = [];
    return {
        calls,
        handlers: {
            play: () => calls.push('play'),
            pause: () => calls.push('pause'),
            seekBy: offset => calls.push(`seekBy:${offset}`),
            seekTo: seconds => calls.push(`seekTo:${seconds}`),
            ...overrides,
        },
    };
}

// ---------------------------------------------------------------------------
// MediaSessionController
// ---------------------------------------------------------------------------

test('ライブは play / pause だけ登録し、seek 系を登録しない', () => {
    const session = fakeMediaSession();
    const { handlers } = handlerHandlers();
    new MediaSessionController({ kind: 'live', isNative: false, mediaSession: session, handlers });

    assert.deepEqual([...session.handlers.keys()].sort(), ['pause', 'play']);
});

test('録画は seek 系も登録し、seekforward / seekbackward は seekOffset を使う (無ければ 10 秒)', () => {
    const session = fakeMediaSession();
    const { handlers, calls } = handlerHandlers();
    new MediaSessionController({ kind: 'recorded', isNative: false, mediaSession: session, handlers });

    session.handlers.get('seekforward')({ seekOffset: 30 });
    session.handlers.get('seekbackward')({});
    session.handlers.get('seekforward')({});
    assert.deepEqual(calls, ['seekBy:30', 'seekBy:-10', 'seekBy:10']);
});

test('seekto は有限で 0 以上の seekTime だけ受け付ける', () => {
    const session = fakeMediaSession();
    const { handlers, calls } = handlerHandlers();
    new MediaSessionController({ kind: 'recorded', isNative: false, mediaSession: session, handlers });

    session.handlers.get('seekto')({ seekTime: 42.5 });
    session.handlers.get('seekto')({ seekTime: -1 });
    session.handlers.get('seekto')({ seekTime: NaN });
    session.handlers.get('seekto')({});
    assert.deepEqual(calls, ['seekTo:42.5']);
});

test('nexttrack は呼び出し側がコールバックを渡したときだけ登録する', () => {
    const withoutNext = fakeMediaSession();
    const a = handlerHandlers();
    new MediaSessionController({ kind: 'live', isNative: false, mediaSession: withoutNext, handlers: a.handlers });
    assert.equal(withoutNext.handlers.has('nexttrack'), false);

    const withNext = fakeMediaSession();
    let nextCount = 0;
    const b = handlerHandlers({ nextTrack: () => nextCount++ });
    new MediaSessionController({ kind: 'live', isNative: false, mediaSession: withNext, handlers: b.handlers });
    withNext.handlers.get('nexttrack')({});
    assert.equal(nextCount, 1);
});

test('次話の取得後に nexttrack を登録し、候補が消えたら解除する', () => {
    const session = fakeMediaSession();
    const { handlers } = handlerHandlers();
    const controller = new MediaSessionController({ kind: 'recorded', isNative: false, mediaSession: session, handlers });
    let count = 0;
    controller.setNextTrack(() => count++);
    session.handlers.get('nexttrack')({});
    assert.equal(count, 1);
    controller.setNextTrack(null);
    assert.equal(session.handlers.get('nexttrack'), null);
    controller.dispose();
    controller.setNextTrack(() => count++);
    assert.equal(session.handlers.get('nexttrack'), null);
});

test('ネイティブ実行では何も登録せず、メタデータ・再生状態も触らない', () => {
    const session = fakeMediaSession();
    const { handlers } = handlerHandlers();
    const controller = new MediaSessionController({
        kind: 'recorded',
        isNative: true,
        mediaSession: session,
        MediaMetadataConstructor: function Fake() {},
        handlers,
        getPosition: () => 5,
        getDuration: () => 100,
    });
    controller.setMetadata({ title: '番組' });
    controller.setPlaying(true);
    controller.updatePositionState();
    controller.dispose();

    assert.equal(session.handlers.size, 0);
    assert.equal(session.metadata, undefined);
    assert.equal(session.playbackState, 'none');
    assert.deepEqual(session.positionCalls, []);
});

test('mediaSession が無い環境 (非対応) では例外なく何もしない', () => {
    const { handlers } = handlerHandlers();
    const controller = new MediaSessionController({ kind: 'recorded', isNative: false, mediaSession: null, handlers });
    assert.equal(controller.isEnabled(), false);
    controller.setMetadata({ title: 'x' });
    controller.setPlaying(true);
    controller.updatePositionState();
    controller.dispose();
});

test('一部の操作が例外になっても、他の操作の登録は続ける', () => {
    const session = fakeMediaSession({ throwOn: 'seekto' });
    const { handlers } = handlerHandlers();
    new MediaSessionController({ kind: 'recorded', isNative: false, mediaSession: session, handlers });

    assert.equal(session.handlers.has('seekto'), false);
    assert.equal(session.handlers.has('seekforward'), true);
    assert.equal(session.handlers.has('play'), true);
});

test('メタデータは番組名・局名・サムネイルを MediaMetadata へ渡す', () => {
    const session = fakeMediaSession();
    const { handlers } = handlerHandlers();
    const received = [];
    const FakeMetadata = function (init) {
        received.push(init);
        this.init = init;
    };
    const controller = new MediaSessionController({
        kind: 'live',
        isNative: false,
        mediaSession: session,
        MediaMetadataConstructor: FakeMetadata,
        handlers,
    });

    controller.setMetadata({ title: '番組名', artist: '局名', artworkSrc: './api/channels/1/logo' });
    assert.equal(session.metadata.init.title, '番組名');
    assert.equal(session.metadata.init.artist, '局名');
    assert.deepEqual(session.metadata.init.artwork, [{ src: './api/channels/1/logo', sizes: '512x512', type: 'image/jpeg' }]);

    controller.setMetadata({ title: '番組名' });
    assert.deepEqual(received[1].artwork, []);
    controller.setMetadata({ title: '番組名', artworkSrc: './api/channels/1/logo', artworkType: 'image/png' });
    assert.equal(received[2].artwork[0].type, 'image/png');
});

test('再生状態は playing / paused で反映する', () => {
    const session = fakeMediaSession();
    const { handlers } = handlerHandlers();
    const controller = new MediaSessionController({ kind: 'live', isNative: false, mediaSession: session, handlers });

    controller.setPlaying(true);
    assert.equal(session.playbackState, 'playing');
    controller.setPlaying(false);
    assert.equal(session.playbackState, 'paused');
});

test('録画の位置は動画全体の時間軸 (getPosition / getDuration) で通知し、長さ不正・ライブでは通知しない', () => {
    const session = fakeMediaSession();
    const { handlers } = handlerHandlers();
    let position = 30;
    let duration = 3600;
    const controller = new MediaSessionController({
        kind: 'recorded',
        isNative: false,
        mediaSession: session,
        handlers,
        getPosition: () => position,
        getDuration: () => duration,
    });

    controller.updatePositionState();
    assert.deepEqual(session.positionCalls, [{ duration: 3600, playbackRate: 1, position: 30 }]);

    position = 99999;
    controller.updatePositionState();
    assert.equal(session.positionCalls[1].position, 3600, '位置は全体長で頭打ちにする');

    duration = NaN;
    controller.updatePositionState();
    duration = 0;
    controller.updatePositionState();
    assert.equal(session.positionCalls.length, 2, '長さ不明・0 では通知しない');

    const live = new MediaSessionController({
        kind: 'live',
        isNative: false,
        mediaSession: session,
        handlers,
        getPosition: () => 1,
        getDuration: () => 100,
    });
    live.updatePositionState();
    assert.equal(session.positionCalls.length, 2, 'ライブは位置を通知しない');
});

test('dispose は全操作を null に戻し、メタデータと再生状態を既定へ戻す。何度呼んでも安全', () => {
    const session = fakeMediaSession();
    const { handlers } = handlerHandlers();
    const controller = new MediaSessionController({
        kind: 'recorded',
        isNative: false,
        mediaSession: session,
        MediaMetadataConstructor: function Fake() {},
        handlers,
        getPosition: () => 0,
        getDuration: () => 10,
    });
    controller.setMetadata({ title: 'x' });
    controller.setPlaying(true);

    controller.dispose();
    controller.dispose();

    for (const action of ['play', 'pause', 'seekbackward', 'seekforward', 'seekto', 'nexttrack']) {
        assert.equal(session.handlers.get(action), null, `${action} は null`);
    }
    assert.equal(session.metadata, null);
    assert.equal(session.playbackState, 'none');
    assert.equal(controller.isEnabled(), false);
    controller.updatePositionState();
    assert.equal(session.positionCalls.length, 0, '破棄後は位置を通知しない');
});

// ---------------------------------------------------------------------------
// WakeLockController
// ---------------------------------------------------------------------------

/** request の結果を外から解決できる wakeLock のモック */
function fakeWakeLock() {
    const requests = [];
    return {
        requests,
        request(type) {
            assert.equal(type, 'screen');
            const sentinel = { released: false, releaseCount: 0, release: async () => {
                sentinel.released = true;
                sentinel.releaseCount++;
            } };
            const entry = { sentinel, resolve: null, reject: null };
            requests.push(entry);
            return new Promise((resolve, reject) => {
                entry.resolve = () => resolve(sentinel);
                entry.reject = reject;
            });
        },
    };
}

/** visibilitychange を発火できる document のモック */
function fakeDocument(state = 'visible') {
    const listeners = new Set();
    return {
        visibilityState: state,
        addEventListener(type, listener) {
            if (type === 'visibilitychange') listeners.add(listener);
        },
        removeEventListener(type, listener) {
            listeners.delete(listener);
        },
        setVisibility(next) {
            this.visibilityState = next;
            for (const listener of [...listeners]) listener();
        },
        listenerCount: () => listeners.size,
    };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('非対応 (navigator.wakeLock 無し) では何もしない', async () => {
    const doc = fakeDocument();
    const controller = new WakeLockController({ isNative: false, wakeLock: null, document: doc });
    assert.equal(controller.isEnabled(), false);
    controller.setPlaying(true);
    await flush();
    assert.equal(controller.isHeld(), false);
    assert.equal(doc.listenerCount(), 0, '非対応では visibilitychange も購読しない');
});

test('ネイティブ実行では wakeLock があっても要求しない', async () => {
    const wakeLock = fakeWakeLock();
    const controller = new WakeLockController({ isNative: true, wakeLock, document: fakeDocument() });
    controller.setPlaying(true);
    await flush();
    assert.equal(wakeLock.requests.length, 0);
});

test('再生中だけ取得し、一時停止で解放する', async () => {
    const wakeLock = fakeWakeLock();
    const controller = new WakeLockController({ isNative: false, wakeLock, document: fakeDocument() });

    controller.setPlaying(true);
    assert.equal(wakeLock.requests.length, 1);
    wakeLock.requests[0].resolve();
    await flush();
    assert.equal(controller.isHeld(), true);

    controller.setPlaying(false);
    await flush();
    assert.equal(wakeLock.requests[0].sentinel.released, true);
    assert.equal(controller.isHeld(), false);
});

test('取得済みのときに再生を続けても二重に要求しない', async () => {
    const wakeLock = fakeWakeLock();
    const controller = new WakeLockController({ isNative: false, wakeLock, document: fakeDocument() });
    controller.setPlaying(true);
    wakeLock.requests[0].resolve();
    await flush();
    controller.setPlaying(true);
    assert.equal(wakeLock.requests.length, 1);
});

test('非表示で解放し、前面に戻ったとき再取得する', async () => {
    const wakeLock = fakeWakeLock();
    const doc = fakeDocument();
    const controller = new WakeLockController({ isNative: false, wakeLock, document: doc });
    controller.setPlaying(true);
    wakeLock.requests[0].resolve();
    await flush();

    doc.setVisibility('hidden');
    await flush();
    assert.equal(wakeLock.requests[0].sentinel.released, true);

    doc.setVisibility('visible');
    assert.equal(wakeLock.requests.length, 2, '前面復帰で再取得する');
    wakeLock.requests[1].resolve();
    await flush();
    assert.equal(controller.isHeld(), true);
});

test('停止中に前面へ戻っても取得しない', async () => {
    const wakeLock = fakeWakeLock();
    const doc = fakeDocument();
    const controller = new WakeLockController({ isNative: false, wakeLock, document: doc });
    controller.setPlaying(true);
    wakeLock.requests[0].resolve();
    await flush();
    controller.setPlaying(false);
    doc.setVisibility('hidden');
    doc.setVisibility('visible');
    assert.equal(wakeLock.requests.length, 1);
});

test('取得待ち中に一時停止したら、届いたロックをすぐ解放する', async () => {
    const wakeLock = fakeWakeLock();
    const controller = new WakeLockController({ isNative: false, wakeLock, document: fakeDocument() });
    controller.setPlaying(true);
    controller.setPlaying(false);
    wakeLock.requests[0].resolve();
    await flush();
    assert.equal(wakeLock.requests[0].sentinel.released, true);
    assert.equal(controller.isHeld(), false);
});

test('要求が拒否されても例外を投げず、次の再生開始で再試行する', async () => {
    const wakeLock = fakeWakeLock();
    const controller = new WakeLockController({ isNative: false, wakeLock, document: fakeDocument() });
    controller.setPlaying(true);
    wakeLock.requests[0].reject(new Error('NotAllowedError'));
    await flush();
    assert.equal(controller.isHeld(), false);

    controller.setPlaying(true);
    assert.equal(wakeLock.requests.length, 2);
});

test('dispose は保持中のロックを解放し、visibilitychange の購読を外す', async () => {
    const wakeLock = fakeWakeLock();
    const doc = fakeDocument();
    const controller = new WakeLockController({ isNative: false, wakeLock, document: doc });
    controller.setPlaying(true);
    wakeLock.requests[0].resolve();
    await flush();

    controller.dispose();
    controller.dispose();
    await flush();
    assert.equal(wakeLock.requests[0].sentinel.released, true);
    assert.equal(doc.listenerCount(), 0);
    controller.setPlaying(true);
    assert.equal(wakeLock.requests.length, 1);
});

// ---------------------------------------------------------------------------
// DocumentPipController
// ---------------------------------------------------------------------------

/** 親子関係と insertBefore / append を持つ最小の DOM ノード */
function fakeNode(tagName, owner) {
    const node = {
        tagName: tagName.toUpperCase(),
        children: [],
        parentNode: null,
        style: {},
        attrs: {},
        textContent: '',
        className: '',
        ownerDocument: owner,
        setAttribute(name, value) {
            this.attrs[name] = value;
        },
        getBoundingClientRect() {
            return { width: 640, height: 360 };
        },
        insertBefore(child, ref) {
            if (child.parentNode !== null) child.parentNode.children.splice(child.parentNode.children.indexOf(child), 1);
            const index = ref === null ? -1 : this.children.indexOf(ref);
            if (index < 0) this.children.push(child);
            else this.children.splice(index, 0, child);
            child.parentNode = this;
            return child;
        },
        append(...nodes) {
            for (const child of nodes) this.insertBefore(child, null);
        },
        remove() {
            if (this.parentNode === null) return;
            this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
            this.parentNode = null;
        },
        querySelectorAll() {
            return [];
        },
    };
    return node;
}

/** PiP 窓の document と window のモック */
function fakePipWindow() {
    const owner = {};
    owner.body = fakeNode('body', owner);
    owner.head = fakeNode('head', owner);
    owner.createElement = tag => fakeNode(tag, owner);
    const listeners = {};
    const pip = {
        document: owner,
        closed: false,
        close() {
            this.closed = true;
        },
        addEventListener(type, listener) {
            listeners[type] = listener;
        },
        removeEventListener(type) {
            delete listeners[type];
        },
        // ユーザーが PiP 窓を閉じたときの挙動
        userClose() {
            listeners.pagehide?.();
        },
    };
    return pip;
}

/** 映像コンテナ (video-wrap と danmaku を子に持つ) を作る */
function fakePlayerContainer() {
    const parent = fakeNode('div', {});
    const wrap = fakeNode('div', {});
    const danmaku = fakeNode('div', {});
    const controller = fakeNode('div', {});
    parent.append(wrap, danmaku, controller);
    return { parent, wrap, danmaku, controller };
}

test('Document PiP 非対応・ネイティブ・BML 表示中は開かない', async () => {
    const { wrap } = fakePlayerContainer();
    const video = { paused: false, play: () => Promise.resolve() };

    const unsupported = new DocumentPipController({ isNative: false, api: null });
    assert.equal(unsupported.canOpen(), false);
    assert.equal(await unsupported.open({ layers: [wrap], video }), false);

    const api = { requestWindow: async () => fakePipWindow() };
    const native = new DocumentPipController({ isNative: true, api });
    assert.equal(native.isSupported(), false);
    assert.equal(await native.open({ layers: [wrap], video }), false);

    const blocked = new DocumentPipController({ isNative: false, api, isBlocked: () => true });
    assert.equal(blocked.canOpen(), false);
    assert.equal(await blocked.open({ layers: [wrap], video }), false);
    assert.equal(wrap.parentNode !== null, true, '開けなかったときは DOM を動かさない');
});

test('開くと映像・字幕レイヤーを PiP 窓へ移し、元の位置にプレースホルダを残す', async () => {
    const { parent, wrap, danmaku, controller } = fakePlayerContainer();
    const pip = fakePipWindow();
    let playCount = 0;
    const video = { paused: false, play: () => (playCount++, Promise.resolve()) };
    const dpc = new DocumentPipController({ isNative: false, api: { requestWindow: async () => pip }, sourceDocument: null });

    assert.equal(await dpc.open({ layers: [wrap, danmaku], video }), true);

    assert.equal(wrap.parentNode, pip.document.body);
    assert.equal(danmaku.parentNode, pip.document.body);
    assert.equal(controller.parentNode, parent, '操作バーは元の窓に残る');
    const placeholders = parent.children.filter(child => child.attrs['aria-hidden'] === 'true');
    assert.equal(placeholders.length, 2, '移した数だけプレースホルダ');
    assert.equal(playCount, 1, '移動で止まったら再生を再開する');
    assert.equal(dpc.isOpen(), true);
});

test('close で元の DOM 順序へ戻し、PiP 窓を閉じる', async () => {
    const { parent, wrap, danmaku, controller } = fakePlayerContainer();
    const pip = fakePipWindow();
    const video = { paused: true, play: () => Promise.resolve() };
    const dpc = new DocumentPipController({ isNative: false, api: { requestWindow: async () => pip } });
    await dpc.open({ layers: [wrap, danmaku], video });

    dpc.close();
    assert.equal(pip.closed, true);
    assert.deepEqual(parent.children, [wrap, danmaku, controller], '元の順序へ戻る');
    assert.equal(parent.children.some(child => child.attrs['aria-hidden'] === 'true'), false, 'プレースホルダは消える');
    assert.equal(dpc.isOpen(), false);
    dpc.close();
    dpc.dispose();
});

test('PiP 窓をユーザーが閉じたときも元へ戻し、onClosed を 1 回呼ぶ', async () => {
    const { parent, wrap, danmaku, controller } = fakePlayerContainer();
    const pip = fakePipWindow();
    let closedCount = 0;
    const dpc = new DocumentPipController({
        isNative: false,
        api: { requestWindow: async () => pip },
        onClosed: () => closedCount++,
    });
    await dpc.open({ layers: [wrap, danmaku], video: null });

    pip.userClose();
    assert.deepEqual(parent.children, [wrap, danmaku, controller]);
    assert.equal(dpc.isOpen(), false);
    assert.equal(closedCount, 1);

    dpc.close();
    assert.equal(closedCount, 1, '閉じた後の close で二重に通知しない');
});

test('requestWindow が失敗したら false を返し、DOM を動かさない', async () => {
    const { parent, wrap, danmaku, controller } = fakePlayerContainer();
    const dpc = new DocumentPipController({
        isNative: false,
        api: {
            requestWindow: async () => {
                throw new Error('NotAllowedError');
            },
        },
    });
    assert.equal(await dpc.open({ layers: [wrap, danmaku], video: null }), false);
    assert.deepEqual(parent.children, [wrap, danmaku, controller]);
    assert.equal(dpc.isOpen(), false);
});
