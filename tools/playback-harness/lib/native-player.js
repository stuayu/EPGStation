'use strict';

/**
 * ネイティブプレイヤー (NativeVideo) の実ブラウザ検証。EPGStation サーバは使わず、
 * client/dist を静的配信し、/api/* と /streamfiles/* は page.route で返す。
 * Capacitor のブリッジ (nativePromise / nativeCallback) は init script で差し替え、呼び出し引数を記録する。
 *
 * チェック:
 * - blackout: 視聴画面を開いてから load 呼び出しまでの矩形 (最後に送った setRect) と placeholder の実位置のずれ
 * - layout: 同じ端末幅で DPlayer 視聴とネイティブ視聴の .video-area / 映像枠 / 操作バーの位置差と、操作ボタンの可視・クリック可否
 * - keys: キーボード操作ごとのブリッジ呼び出し・HLS 再読み込み (ss) の有無
 * - autohide: 再生中の操作バー・左上の詳細統計ボタンが 3 秒で隠れ、タップで再表示されること
 *
 * 使い方: node tools/playback-harness/run.js native-player --dist <client/dist 相当> --check all --device "iPhone SE" --browser webkit
 */

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { result } = require('./output');
const { HarnessDependencyError } = require('./browser');

const isDebug = options => options.debug !== undefined && options.debug !== '0' && options.debug !== false;

const DEFAULT_DIST = path.resolve(__dirname, '../../../client/dist');
const CONTENT_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ico': 'image/x-icon',
    '.webmanifest': 'application/manifest+json',
    '.wasm': 'application/wasm',
};

// 録画 1 件・ライブ 1 局の最小 fixture
const CONFIG = {
    socketIOPort: 8888,
    useDedicatedSocketIOPort: false,
    hardwareEncoder: { configured: 'auto', selected: 'software', available: ['software'] },
    ruleSearchCapabilities: { regexp: true, caseSensitive: true },
    broadcast: {},
    recorded: [],
    encode: [],
    urlscheme: { m2ts: {}, video: {}, download: {} },
    isEnableTSLiveStream: true,
    isEnableTSRecordedStream: true,
    isEnableEncodedRecordedStream: false,
    streamProfiles: { live: [], recorded: { ts: [], encoded: [] } },
    encodePresets: [],
    featureFlags: {},
    streamConfig: { live: { ts: { m2tsll: ['-i %SOURCE%'] } }, recorded: { ts: { m2tsll: ['-i %INPUT%'] } } },
};
const CHANNEL = { id: 1, name: 'テスト局', channelType: 'GR', serviceId: 1, networkId: 1, remoteControlKeyId: 1, hasLogoData: false, halfWidthName: 'テスト局' };
const VIDEO_FILE = { id: 1, name: 'test.ts', type: 'ts', size: 1000, filePath: 'test.ts', streamUrl: null, startAt: 1790000000000, width: 1440, height: 1080 };
const RECORDED = {
    id: 1, name: 'テスト番組', channelId: 1, startAt: 1790000000000, endAt: 1790001800000, videoFiles: [VIDEO_FILE],
    channel: CHANNEL, description: '説明', extended: null, genre1: 0, subGenre1: 0, programId: 1, thumbnails: [], recording: false, encoding: false,
};
const SOURCE = {
    transport: 'mpegts', codec: 'h264', width: 1440, height: 1080, bitDepth: 8, scan: 'interlaced', frameRate: 29.97,
    fieldOrder: 'tff', hdr: 'sdr', sourceClass: 'legacy-broadcast', confidence: 'high',
};
const profile = (id, role, label, modes) => ({ id, role, label, detail: label, available: true, builtin: true, legacy: false, modes, delivery: 'stream', videoBitrate: 4000 });
const PLAYBACK_OPTIONS = {
    source: SOURCE,
    recommended: { id: 'hls-1080p', resolvedId: 'hls-1080p', label: '1080p', reason: 'test', fallbackChain: ['hls-720p'] },
    profiles: [profile('hls-1080p', '1080p', '1080p', { hls: 0, m2tsll: 0 }), profile('hls-720p', '720p', '720p', { hls: 1, m2tsll: 1 })],
    options: { hdr: [], correction: [] },
};
// チャプターは [ ] キーの確認用 (0 / 300 / 600 秒の区切り)
const CHAPTERS = [
    { id: 1, startAt: 0, endAt: 300, title: 'A' },
    { id: 2, startAt: 300, endAt: 600, title: 'B' },
    { id: 3, startAt: 600, endAt: 1800, title: 'C' },
];
const AUTH = { enabled: false, initialized: true, user: null, providers: [], authMode: 'anonymous' };
const PLAYLIST = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:0', '#EXTINF:2.0,', 'seg0.m4s', '#EXTINF:2.0,', 'seg1.m4s', '#EXTINF:2.0,', 'seg2.m4s', ''].join('\n');

const PLUGIN_NAMES = ['EpgsNativePlayer', 'EpgsBackgroundAudio', 'EpgsApp', 'EpgsShare', 'EpgsCodecs'];
const PLUGIN_METHODS = [
    'load', 'setRect', 'play', 'pause', 'seek', 'setRate', 'setVolume', 'selectAudioTrack', 'getControls', 'enterPip', 'syncLive',
    'getClock', 'getStats', 'captureFrame', 'release', 'setOptions', 'start', 'stop', 'getCodecs', 'getDecoders', 'setPlaybackState',
];

/** init script の本体。ブラウザ内で実行されるので引数は JSON 化できる値だけにする */
const installNativeStub = ({ pluginNames, pluginMethods }) => {
    window.__calls = [];
    window.__listeners = {};
    window.__lastRect = null;
    window.__rectLog = [];
    window.__loadSnap = null;
    window.__samples = [];
    window.webkit = { messageHandlers: { bridge: { postMessage() {} } } };
    // ネイティブプレイヤーは端末設定 (既定は無効) で有効にする。内部再生 (directPlaybackTarget: internal)
    try {
        localStorage.setItem('epgstation.platform.nativePlayer', JSON.stringify({ enabled: true, directPlaybackTarget: 'internal' }));
    } catch (_err) {
        // localStorage が使えない環境ではネイティブ経路を有効にできない (呼び出し側が検知する)
    }
    const placeholderRect = () => {
        const el = document.querySelector('.native-video-placeholder');
        if (el === null) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left, y: r.top, width: r.width, height: r.height };
    };
    const maxDiff = (a, b) => (a === null || b === null ? Infinity : Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.width - b.width), Math.abs(a.height - b.height)));
    const clockValue = { positionSec: 100, playing: false, buffering: false, durationSec: 1800 };
    window.__setClock = patch => Object.assign(clockValue, patch);
    window.__emitNative = (eventName, data) => {
        for (const callback of window.__listeners[eventName] || []) callback(data);
    };
    window.Capacitor = {
        PluginHeaders: pluginNames.map(name => ({
            name,
            methods: [...pluginMethods, 'addListener', 'removeListener'].map(m => ({ name: m, rtype: m === 'addListener' ? 'callback' : 'promise' })),
        })),
        nativePromise: (plugin, method, options) => {
            window.__calls.push({ plugin, method, options: options ?? null, t: performance.now() });
            if (method === 'setRect') {
                window.__lastRect = options;
                window.__rectLog.push({ t: performance.now(), rect: options });
            }
            if (method === 'load') {
                const ph = placeholderRect();
                window.__loadSnap = { t: performance.now(), lastRect: window.__lastRect, placeholder: ph, diff: maxDiff(window.__lastRect, ph), setRectCount: window.__rectLog.length, placeholderPresent: ph !== null };
                // 実ネイティブは読み込み後に ready を返し、再生位置を時計で知らせる (HLS 再読み込み直後も同じ)
                // HLS (/streamfiles/) の時計は開始位置からの相対値。ファイル直接再生は positionSec が絶対位置
                if (typeof options?.positionSec === 'number') clockValue.positionSec = options.positionSec;
                else if (typeof options?.path === 'string' && options.path.startsWith('/streamfiles/')) clockValue.positionSec = 0;
                clockValue.playing = options?.autoplay !== false;
                setTimeout(() => {
                    window.__emitNative('state', { state: 'ready' });
                    window.__emitNative('clock', { ...clockValue });
                }, 150);
            }
            if (method === 'seek') {
                clockValue.positionSec = options.positionSec;
                setTimeout(() => window.__emitNative('clock', { ...clockValue }), 50);
            }
            if (method === 'play' || method === 'pause') {
                clockValue.playing = method === 'play';
                setTimeout(() => window.__emitNative('clock', { ...clockValue }), 50);
            }
            switch (method) {
                case 'getControls': return Promise.resolve({ audioTracks: 1, pip: false });
                case 'getClock': return Promise.resolve({ ...clockValue });
                case 'getStats': return Promise.resolve({ decoderName: 'stub', videoFormat: { width: 1440, height: 1080, frameRate: 29.97 }, droppedFrames: 0, totalFrames: 100 });
                case 'captureFrame': return Promise.resolve({ dataUrl: 'data:image/png;base64,iVBORw0KGgo=', width: 1, height: 1, positionSec: clockValue.positionSec, scaled: false });
                case 'getCodecs':
                case 'getDecoders': return Promise.resolve({ decoders: [] });
                default: return Promise.resolve(undefined);
            }
        },
        nativeCallback: (plugin, method, options, callback) => {
            window.__calls.push({ plugin, method, options: options ?? null, t: performance.now() });
            if (method === 'addListener' && options && typeof options.eventName === 'string') {
                (window.__listeners[options.eventName] = window.__listeners[options.eventName] || []).push(callback);
            }
            return Promise.resolve('cb' + window.__calls.length);
        },
    };
    // 矩形のずれを毎フレーム記録する (最初の 6 秒だけ)
    const start = performance.now();
    const sample = () => {
        const now = performance.now();
        if (now - start > 6000) return;
        const ph = placeholderRect();
        if (ph !== null) window.__samples.push({ t: now, diff: maxDiff(window.__lastRect, ph), ph, last: window.__lastRect });
        requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
};

const mockResponse = (url, method, state) => {
    const { pathname, searchParams } = url;
    if (pathname.startsWith('/streamfiles/')) {
        state.streamfiles.push(pathname);
        return { status: 200, contentType: 'application/vnd.apple.mpegurl', body: PLAYLIST };
    }
    if (pathname.endsWith('/api/config')) return json(CONFIG);
    if (pathname.endsWith('/api/auth')) return json(AUTH);
    if (pathname.endsWith('/api/channels')) return json([CHANNEL]);
    if (pathname.endsWith('/api/version')) return json({ version: '2.14.0-stuayu' });
    if (pathname.endsWith('/api/status')) return json({ mirakurun: { isAlive: true, checkedAt: Date.now() } });
    if (pathname.endsWith('/api/update')) return json({ hasUpdate: false });
    if (pathname.endsWith('/api/sns/accounts')) return json({ items: [] });
    if (/\/api\/recorded\/1\/next-up$/.test(pathname)) return json({ latest: [], currentSeriesId: null, hasMoreLatest: false });
    if (/\/api\/recorded\/1$/.test(pathname)) return json(RECORDED);
    if (/\/api\/series\//.test(pathname)) return json({ episodes: [], total: 0 });
    if (pathname.endsWith('/api/videos/1/playback-options')) return json(PLAYBACK_OPTIONS);
    if (pathname.endsWith('/api/videos/1/playback-position')) return json(null);
    if (pathname.endsWith('/api/videos/1/chapters')) return json({ chapters: CHAPTERS });
    if (pathname.endsWith('/api/videos/1/audio-tracks')) return json([]);
    if (pathname.endsWith('/api/videos/1/metadata')) return json({ videoCodec: 'h264', duration: 1800, width: 1440, height: 1080 });
    if (/\/api\/videos\/1$/.test(pathname)) return json(VIDEO_FILE);
    if (pathname.endsWith('/api/channels/1/logo')) return { status: 404, contentType: 'application/json', body: '{}' };
    if (pathname.endsWith('/api/streams/recorded/1/hls')) {
        state.hlsRequests.push({ t: Date.now(), ss: Number(searchParams.get('ss') ?? 0), mode: searchParams.get('mode') });
        return json({ streamId: 1 });
    }
    if (pathname.includes('/api/streams/')) return json({});
    if (method !== 'GET') return json({});
    return json({});
};

const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

const serveStatic = (root, port) => {
    const server = http.createServer((req, res) => {
        const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        let file = path.join(root, pathname);
        if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
        res.writeHead(200, { 'content-type': CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream' });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve(server)));
};

const requirePlaywright = () => {
    try {
        return require('playwright-core');
    } catch (error) {
        throw new HarnessDependencyError('playwright-core が未導入。`npm install --no-save playwright-core` を実行する (CI 依存へ追加しない)。', { cause: error });
    }
};

/**
 * 1 ページ分の視聴画面を開く。native が false なら DPlayer 経路。
 * @return {Promise<{page, context, browser, state, close: Function}>}
 */
const openWatchPage = async (ctx, options, { native, device, hash }) => {
    const playwright = ctx.playwright;
    const browserType = playwright[ctx.browserName];
    const launchOptions = { headless: true, args: ctx.browserName === 'chromium' ? ['--autoplay-policy=no-user-gesture-required'] : [] };
    if (typeof options.executablePath === 'string') launchOptions.executablePath = options.executablePath;
    const browser = await browserType.launch(launchOptions);
    const deviceOptions = device === 'none' ? { viewport: { width: 1280, height: 800 } } : playwright.devices[device];
    if (deviceOptions === undefined) throw new Error(`Playwright device 不明: ${device}`);
    const context = await browser.newContext({ ...deviceOptions, serviceWorkers: 'block' });
    if (native === true) {
        await context.addInitScript(installNativeStub, { pluginNames: PLUGIN_NAMES, pluginMethods: PLUGIN_METHODS });
    }
    const page = await context.newPage();
    const state = { streamfiles: [], hlsRequests: [], apiCalls: [] };
    const pageErrors = [];
    const uncaught = [];
    page.on('pageerror', error => {
        if (error.message === 'ResizeObserver loop completed with undelivered notifications.') return;
        uncaught.push(error.message.slice(0, 200));
        pageErrors.push(error.message.slice(0, 200));
    });
    page.on('console', message => {
        if (message.type() === 'error' || isDebug(options)) pageErrors.push(`[console.${message.type()}] ${message.text().slice(0, 200)}`);
    });
    await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        const isLocal = url.hostname === '127.0.0.1' && url.port === String(ctx.port);
        if (!isLocal) return route.abort();
        if (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/streamfiles/') && !url.pathname.startsWith('/socket.io/')) return route.continue();
        if (url.pathname.startsWith('/socket.io/')) return route.fulfill({ status: 404, body: '' });
        state.apiCalls.push(`${route.request().method()} ${url.pathname}`);
        const response = mockResponse(url, route.request().method(), state);
        return route.fulfill(response);
    });
    await page.goto(`http://127.0.0.1:${ctx.port}/${hash}`, { waitUntil: 'load' });
    return {
        page,
        state,
        pageErrors, uncaught,
        apiCalls: state.apiCalls,
        close: async () => {
            await context.close().catch(() => {});
            await browser.close().catch(() => {});
        },
    };
};

/** 基準時刻から windowMs の間の矩形ずれ。diff が Infinity (矩形未送信・placeholder 無し) は計数して ms へ入れる */
const summarizeSamples = (samples, fromMs, windowMs) => {
    const within = samples.filter(s => s.t >= fromMs && s.t <= fromMs + windowMs);
    let mismatchFrames = 0;
    let mismatchMs = 0;
    let maxDiffPx = 0;
    let placeholderMoves = 0;
    for (let i = 1; i < within.length; i++) {
        const dt = within[i].t - within[i - 1].t;
        const prev = within[i - 1].ph;
        const cur = within[i].ph;
        if (prev !== null && cur !== null && (prev.x !== cur.x || prev.y !== cur.y || prev.width !== cur.width || prev.height !== cur.height)) placeholderMoves++;
        if (within[i].diff >= 0.5) {
            mismatchFrames++;
            mismatchMs += dt;
        }
        if (Number.isFinite(within[i].diff)) maxDiffPx = Math.max(maxDiffPx, within[i].diff);
    }
    return { mismatchFrames, mismatchMs: Math.round(mismatchMs), maxDiffPx: Number(maxDiffPx.toFixed(2)), placeholderMoves, frames: within.length };
};

/** blackout: 開いた直後の矩形ずれ (open) と、開いた後に位置だけ動いたときの追従 (shift) */
const checkBlackout = async (ctx, options) => {
    const session = await openWatchPage(ctx, options, { native: true, device: ctx.device, hash: ctx.hash });
    try {
        const { page } = session;
        await page.waitForFunction(() => window.__loadSnap !== null, null, { timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(2200);
        const openData = await page.evaluate(() => ({
            loadSnap: window.__loadSnap,
            samples: window.__samples,
            rectLog: window.__rectLog,
            calls: window.__calls.map(c => ({ method: c.method, t: c.t })),
        }));
        // 位置だけが動く遷移: 視聴画面の上に高さ 0 の余白を置き、後から 60px に広げる (映像枠の大きさは変えず、位置だけ下げる)
        // ResizeObserver は祖先の位置変化を拾わないため、矩形を再送しないと映像が古い位置に残る
        const shiftAt = await page.evaluate(() => {
            const spacer = document.createElement('div');
            spacer.id = '__harness_shift';
            spacer.style.cssText = 'height:0;overflow:hidden;transition:height 300ms linear;flex:0 0 auto';
            // 視聴画面は position: fixed の全画面なので body 直下では動かない。映像枠 (.video-area) の直前へ入れる
            const area = document.querySelector('.video-area') ?? document.querySelector('.native-video');
            if (area === null || area.parentElement === null) throw new Error('shift 対象が無い (.video-area)');
            area.parentElement.insertBefore(spacer, area);
            const t = performance.now();
            requestAnimationFrame(() => requestAnimationFrame(() => { spacer.style.height = '60px'; }));
            return t;
        });
        await page.waitForTimeout(2500);
        const data = await page.evaluate(() => ({
            loadSnap: window.__loadSnap,
            samples: window.__samples,
            rectLog: window.__rectLog,
            calls: window.__calls.map(c => ({ method: c.method, t: c.t })),
        }));
        const shift = summarizeSamples(data.samples, shiftAt, 2000);
        const open = summarizeSamples(data.samples, data.loadSnap?.t ?? Infinity, 2000);
        const samples = data.samples.filter(s => s.diff !== undefined);
        const lastSample = samples[samples.length - 1] ?? null;
        if (isDebug(options)) console.log('DEBUG samples', samples.length, 'open', JSON.stringify(open), 'shift', JSON.stringify(shift));
        const loadDiff = data.loadSnap === null ? null : data.loadSnap.diff;
        return {
            loadCalled: data.loadSnap !== null,
            loadAtMs: data.loadSnap === null ? null : Math.round(data.loadSnap.t),
            setRectBeforeLoad: data.loadSnap === null ? null : data.loadSnap.setRectCount,
            loadPlaceholderPresent: data.loadSnap === null ? null : data.loadSnap.placeholderPresent,
            loadRectSent: data.loadSnap === null ? null : data.loadSnap.lastRect !== null,
            loadRectDiffPx: loadDiff === null ? null : !Number.isFinite(loadDiff) ? 'no-rect-or-placeholder' : Number(loadDiff.toFixed(2)),
            firstSampleMs: samples.length === 0 ? null : Math.round(samples[0].t),
            sampleCount: samples.length,
            framesWithoutSentRectWithin2s: samples.filter(s => s.t <= (data.loadSnap?.t ?? 0) + 2000 && s.last === null).length,
            mismatchFramesWithin2s: open.mismatchFrames,
            mismatchMsWithin2s: open.mismatchMs,
            maxRectDiffPxWithin2s: open.maxDiffPx,
            placeholderMovesWithin2s: open.placeholderMoves,
            shift: {
                mismatchFrames: shift.mismatchFrames,
                mismatchMs: shift.mismatchMs,
                maxRectDiffPx: shift.maxDiffPx,
                placeholderMoves: shift.placeholderMoves,
                rectResendsAfterShift: data.rectLog.filter(r => r.t > shiftAt).length,
                finalRectDiffPx: lastSample === null || !Number.isFinite(lastSample.diff) ? 'no-rect-sent' : Number(lastSample.diff.toFixed(2)),
            },
            setRectCalls: data.rectLog.length,
            uncaught: session.uncaught.slice(0, 5), pageErrors: session.pageErrors.length,
            pageErrorHead: session.pageErrors.slice(0, 5),
        };
    } finally {
        await session.close();
    }
};

/** layout: DPlayer 視聴とネイティブ視聴の位置差。native 経路ではボタンの可視・クリック可否も見る */
const measureLayout = async (ctx, options, native) => {
    const session = await openWatchPage(ctx, options, { native, device: ctx.device, hash: ctx.hash });
    try {
        const { page } = session;
        await page.waitForTimeout(2500);
        if (native === true) {
            await page.evaluate(() => {
                window.__setClock({ playing: true, positionSec: 100, durationSec: 1800 });
                window.__emitNative('state', { state: 'ready' });
                window.__emitNative('clock', { positionSec: 100, playing: true, buffering: false, durationSec: 1800 });
            });
            await page.waitForTimeout(500);
        }
        const boxes = await page.evaluate(isNative => {
            const rectOf = el => {
                if (el === null) return null;
                const r = el.getBoundingClientRect();
                return { x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 };
            };
            const q = sel => document.querySelector(sel);
            return {
                videoArea: rectOf(q('.video-area')),
                frame: rectOf(isNative ? q('.native-video') : q('.dplayer')),
                frameInner: rectOf(isNative ? q('.native-video-placeholder') : q('.dplayer-video-wrap')),
                bar: rectOf(isNative ? q('.native-video-bar') : q('.dplayer-controller')),
                seekRow: rectOf(isNative ? q('.native-video-seek') : q('.dplayer-bar-wrap')),
                iconRow: rectOf(isNative ? q('.native-video-controls-row') : q('.dplayer-controller .dplayer-icons-left')),
                viewport: { w: window.innerWidth, h: window.innerHeight },
            };
        }, native);
        const buttonsInfo = await page.evaluate(isNative => {
            const sel = isNative ? '.native-video-bar button, .native-video-bar .v-btn' : '.dplayer-controller .dplayer-icon';
            const list = [...document.querySelectorAll(sel)];
            return list.map(el => {
                const r = el.getBoundingClientRect();
                const visible = r.width > 0 && r.height > 0;
                const cx = r.left + r.width / 2;
                const cy = r.top + r.height / 2;
                const inViewport = visible && r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight;
                const hit = visible ? document.elementFromPoint(cx, cy) : null;
                const clickable = hit !== null && (el === hit || el.contains(hit));
                return { label: (el.getAttribute('aria-label') || el.getAttribute('title') || el.className || '').toString().slice(0, 40), visible, inViewport, clickable };
            });
        }, native);
        if (typeof options.shotDir === 'string') {
            fs.mkdirSync(options.shotDir, { recursive: true });
            await page.screenshot({ path: path.join(options.shotDir, `layout-${native ? 'native' : 'dplayer'}-${ctx.device.replace(/\s+/g, '')}-${ctx.browserName}.png`) });
        }
        return { boxes, buttons: buttonsInfo, uncaught: session.uncaught.slice(0, 5), pageErrors: session.pageErrors.length };
    } finally {
        await session.close();
    }
};

const compareBoxes = (a, b) => {
    const out = {};
    for (const key of Object.keys(a)) {
        const x = a[key];
        const y = b[key];
        if (x === null || y === null) {
            out[key] = { native: x, dplayer: y };
            continue;
        }
        out[key] = {
            dx: Number((x.x - y.x).toFixed(1)),
            dy: Number((x.y - y.y).toFixed(1)),
            dw: Number((x.w - y.w).toFixed(1)),
            dh: Number((x.h - y.h).toFixed(1)),
        };
    }
    return out;
};

const checkLayout = async (ctx, options) => {
    const nativeLayout = await measureLayout(ctx, options, true);
    const webLayout = await measureLayout(ctx, options, false);
    const diff = compareBoxes(nativeLayout.boxes, webLayout.boxes);
    const offscreenNative = nativeLayout.buttons.filter(b => b.visible && !b.inViewport).length;
    const unclickableNative = nativeLayout.buttons.filter(b => b.visible && !b.clickable).length;
    const offscreenWeb = webLayout.buttons.filter(b => b.visible && !b.inViewport).length;
    const unclickableWeb = webLayout.buttons.filter(b => b.visible && !b.clickable).length;
    return {
        uncaught: [...nativeLayout.uncaught, ...webLayout.uncaught],
        viewport: nativeLayout.boxes.viewport,
        native: nativeLayout.boxes,
        dplayer: webLayout.boxes,
        diffNativeMinusDplayer: diff,
        nativeButtons: nativeLayout.buttons.length,
        nativeButtonsOffscreen: offscreenNative,
        nativeButtonsNotClickable: unclickableNative,
        dplayerButtons: webLayout.buttons.length,
        dplayerButtonsOffscreen: offscreenWeb,
        dplayerButtonsNotClickable: unclickableWeb,
    };
};

/**
 * キー操作の期待値。
 * - calls: 出てほしいブリッジ呼び出し (どれか 1 つ)。空なら呼び出しは問わない
 * - seekDelta: 相対シーク。native の seek (秒単位の正確な位置) か、HLS 再読み込み (ss は整数秒) で到達すること。
 *   frameStep は秒未満のため HLS 再読み込みでは動かない (修正前の不具合)。native の seek だけを正とする
 * - absolute: 絶対位置 (チャプター移動)
 * - fullscreen / statsOpen: DOM で確認する状態
 */
const KEY_CASES = [
    { key: 'Space', expect: { calls: ['pause', 'play'] } },
    { key: 'ArrowRight', expect: { seekDelta: 5 } },
    { key: 'ArrowLeft', expect: { seekDelta: -5 } },
    { key: 'Control+ArrowRight', expect: { seekDelta: 15 } },
    { key: 'Shift+ArrowRight', expect: { seekDelta: 30 } },
    { key: 'Period', expect: { seekDelta: 1 / 30, frameStep: true } },
    { key: 'Comma', expect: { seekDelta: -1 / 30, frameStep: true } },
    { key: 'Shift+Equal', expect: { calls: ['setRate'], rateUp: true } },
    { key: 'Minus', expect: { calls: ['setRate'], rateDown: true } },
    { key: 'Control+ArrowUp', expect: { calls: ['setVolume'] } },
    { key: 'Control+ArrowDown', expect: { calls: ['setVolume'] } },
    { key: 'BracketRight', expect: { absolute: 300 } },
    { key: 'BracketLeft', expect: { absolute: 0 } },
    { key: 'm', expect: { calls: ['setVolume'] } },
    { key: 'q', expect: { calls: ['setVolume'] } },
    { key: 'f', expect: { calls: [], fullscreen: true } },
    { key: 'd', expect: { calls: [] } },
    { key: 'i', expect: { calls: [], statsOpen: true } },
    { key: 'Shift+C', expect: { calls: ['captureFrame'] } },
];

/** keys: ネイティブ視聴でキーを打ち、ブリッジ呼び出し・HLS 再読み込み・DOM 状態を記録する */
const checkKeys = async (ctx, options) => {
    const session = await openWatchPage(ctx, options, { native: true, device: ctx.device, hash: ctx.hash });
    const cases = [];
    try {
        const { page, state } = session;
        await page.waitForTimeout(2000);
        await page.evaluate(() => {
            window.__setClock({ playing: true, positionSec: 100, durationSec: 1800 });
            window.__emitNative('state', { state: 'ready' });
            window.__emitNative('clock', { positionSec: 100, playing: true, buffering: false, durationSec: 1800 });
        });
        await page.waitForTimeout(500);
        let expectedPos = 100;
        let lastRate = 1;
        for (const testCase of KEY_CASES) {
            const before = await page.evaluate(() => window.__calls.length);
            const hlsBefore = state.hlsRequests.length;
            // 直前の HLS 開始位置 (ss)。native の seek はこの相対時刻で届くため、絶対位置へ直して比べる
            const ssNow = state.hlsRequests.length > 0 ? state.hlsRequests[state.hlsRequests.length - 1].ss : 0;
            await page.keyboard.press(testCase.key);
            await page.waitForTimeout(400);
            const calls = await page.evaluate(start => window.__calls.slice(start).map(c => ({ method: c.method, options: c.options })), before);
            const methods = calls.map(c => c.method).filter(m => m !== 'getClock' && m !== 'setRect');
            const hlsNew = state.hlsRequests.slice(hlsBefore);
            const dom = await page.evaluate(() => ({
                fullscreen: document.querySelector('.native-video')?.classList.contains('native-video-fullscreen') === true,
                statsOpen: [...document.querySelectorAll('button')].some(b => b.textContent?.includes('統計を閉じる')),
            }));
            const entry = { key: testCase.key, methods, ok: false };
            const expect = testCase.expect;
            if (expect.seekDelta !== undefined || expect.absolute !== undefined) {
                const target = expect.absolute !== undefined ? expect.absolute : expectedPos + expect.seekDelta;
                const seekCall = calls.find(c => c.method === 'seek');
                const nativeSeek = seekCall !== undefined && Math.abs(seekCall.options.positionSec + ssNow - target) < 0.01;
                const hlsReload = hlsNew.length > 0 ? hlsNew[hlsNew.length - 1] : null;
                // 整数秒の target だけは HLS 再読み込みでも到達できる。小数の frame step は native seek でのみ正しい
                const hlsOk = expect.frameStep !== true && hlsReload !== null && hlsReload.ss === Math.floor(target);
                entry.target = Number(target.toFixed(3));
                entry.seekPos = seekCall === undefined ? null : Number((seekCall.options.positionSec + ssNow).toFixed(3));
                entry.hlsSs = hlsReload?.ss ?? null;
                entry.hlsReloads = hlsNew.length;
                entry.ok = nativeSeek || hlsOk;
                if (entry.ok) expectedPos = target;
            } else if (expect.calls !== undefined && expect.calls.length > 0) {
                entry.ok = expect.calls.some(m => methods.includes(m));
            } else {
                entry.ok = true;
            }
            if (expect.fullscreen === true) {
                entry.fullscreen = dom.fullscreen;
                entry.ok = entry.ok && dom.fullscreen;
            }
            if (expect.statsOpen === true) {
                entry.statsOpen = dom.statsOpen;
                entry.ok = entry.ok && dom.statsOpen;
            }
            if (expect.rateUp === true || expect.rateDown === true) {
                const rate = calls.filter(c => c.method === 'setRate').map(c => c.options?.rate).pop();
                entry.rate = rate ?? null;
                entry.ok = rate !== undefined && (expect.rateUp === true ? rate > lastRate : rate < lastRate);
                if (rate !== undefined) lastRate = rate;
            }
            entry.volume = calls.filter(c => c.method === 'setVolume').map(c => c.options?.volume).pop() ?? null;
            cases.push(entry);
        }
        const buttonsAll = await page.evaluate(() => [...document.querySelectorAll('.native-video-bar button, .native-video-bar .v-btn')].map(el => {
            const r = el.getBoundingClientRect();
            return { aria: el.getAttribute('aria-label') || el.getAttribute('title') || '', inViewport: r.left >= 0 && r.right <= window.innerWidth && r.top >= 0 && r.bottom <= window.innerHeight };
        }));
        return { cases, buttonsOffscreen: buttonsAll.filter(b => !b.inViewport).map(b => b.aria), uncaught: session.uncaught.slice(0, 5), pageErrors: session.pageErrors.length };
    } finally {
        await session.close();
    }
};

const isKeyCaseOk = c => c.ok === true;

/**
 * autohide: 再生中に操作 UI (下の操作バー・左上の詳細統計ボタン) が controlsVisible に同期して
 * 約 3 秒で隠れ、タップで再表示されることを computed style で数値化する。
 * 左上の操作 UI は VideoContainer の .playback-status-tools (visibility で隠す) と、
 * 視聴画面上部の .nav-back (狭い端末で戻る導線を置く) を対象にする。
 */
const AUTOHIDE_SNAPSHOT = () => {
    const info = sel => {
        const el = document.querySelector(sel);
        if (el === null) return null;
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return {
            visibility: cs.visibility,
            opacity: Number(cs.opacity),
            pointerEvents: cs.pointerEvents,
            x: Math.round(r.left),
            y: Math.round(r.top),
            w: Math.round(r.width),
            h: Math.round(r.height),
            hidden: cs.visibility === 'hidden' || Number(cs.opacity) === 0,
        };
    };
    return {
        nativeBar: info('.native-video-bar'),
        mobileControls: info('.native-video-mobile-controls'),
        statusTools: info('.playback-status-tools'),
        statusToolsClassHidden: document.querySelector('.playback-status-tools')?.classList.contains('is-controls-hidden') ?? null,
        navBack: info('.nav-back'),
        topBar: info('.watch-top-bar'),
        calls: window.__calls.map(c => c.method).filter(m => m !== 'getClock' && m !== 'setRect').slice(-14),
    };
};

const checkAutohide = async (ctx, options, native = true) => {
    const session = await openWatchPage(ctx, options, { native, device: ctx.device, hash: ctx.hash });
    try {
        const { page } = session;
        await page.waitForTimeout(1500);
        // DPlayer 比較では映像を再生させない (ネイティブのブリッジ時計は持たない)。DPlayer の controller 表示は DOM の class で見る
        if (native === false) {
            await page.waitForTimeout(3500);
            const dp = await page.evaluate(() => ({
                controllerHiddenClass: document.querySelector('.dplayer')?.classList.contains('dplayer-hide-controller') ?? null,
                statusToolsHidden: document.querySelector('.playback-status-tools')?.classList.contains('is-controls-hidden') ?? null,
                statusToolsVisibility: document.querySelector('.playback-status-tools') ? getComputedStyle(document.querySelector('.playback-status-tools')).visibility : null,
                videoPaused: document.querySelector('video')?.paused ?? null,
            }));
            return { device: ctx.device, browser: ctx.browserName, dplayerAfter4s: dp, uncaught: session.uncaught.slice(0, 5), pageErrors: session.pageErrors.length };
        }
        await page.evaluate(() => {
            window.__setClock({ playing: true, positionSec: 100, durationSec: 1800 });
            window.__emitNative('state', { state: 'ready' });
            window.__emitNative('clock', { positionSec: 100, playing: true, buffering: false, durationSec: 1800 });
            // 実機の時計は再生中に進む。止まったままだと NativeStallWatchdog が読み直して ready が落ちるため、再生中は進める
            let pos = 100;
            window.__ticker = setInterval(() => {
                const last = window.__calls.filter(c => c.method === 'pause' || c.method === 'play').pop();
                const playing = last === undefined || last.method === 'play';
                if (playing) pos += 0.5;
                window.__emitNative('clock', { positionSec: pos, playing, buffering: false, durationSec: 1800 });
            }, 500);
        });
        await page.waitForTimeout(300);
        const shown = await page.evaluate(AUTOHIDE_SNAPSHOT);
        await page.waitForTimeout(4000);
        const afterHide = await page.evaluate(AUTOHIDE_SNAPSHOT);
        const box = await page.evaluate(() => {
            const r = document.querySelector('.native-video-placeholder')?.getBoundingClientRect();
            // 操作バー (下端) と左上の操作 UI を避け、映像の上寄りの中央をタップする (中央は操作バーの再生ボタンに当たる)
            return r ? { x: r.left + r.width / 2, y: r.top + r.height * 0.3 } : null;
        });
        if (box !== null) await page.mouse.click(box.x, box.y);
        await page.waitForTimeout(300);
        const tapped = await page.evaluate(AUTOHIDE_SNAPSHOT);
        await page.waitForTimeout(4000);
        // タップは再生/一時停止のトグル。1 回目で一時停止になるため、もう一度タップして再生へ戻してから見る
        if (box !== null) await page.mouse.click(box.x, box.y);
        await page.waitForTimeout(300);
        const tappedAgain = await page.evaluate(AUTOHIDE_SNAPSHOT);
        await page.waitForTimeout(4000);
        const tappedThenHidden = await page.evaluate(AUTOHIDE_SNAPSHOT);
        const navBackHidden = afterHide.navBack === null ? null : afterHide.navBack.hidden;
        const statusToolsHidden = afterHide.statusTools === null ? null : afterHide.statusTools.hidden;
        const statusToolsShown = tapped.statusTools === null ? null : tapped.statusTools.hidden === false;
        return {
            device: ctx.device,
            browser: ctx.browserName,
            shownInitially: shown,
            afterFourSeconds: afterHide,
            afterTap: tapped,
            afterTapThenFourSeconds: tappedThenHidden,
            afterSecondTap: tappedAgain,
            // 判定用の要約 (合格条件: 4 秒後に操作バーと左上の操作 UI が隠れ、タップで再表示され、再び隠れる)
            summary: {
                nativeBarHiddenAfter4s: afterHide.nativeBar?.hidden ?? null,
                statusToolsHiddenAfter4s: statusToolsHidden,
                navBackHiddenAfter4s: navBackHidden,
                statusToolsShownAfterTap: statusToolsShown,
                nativeBarShownAfterTap: tapped.nativeBar === null ? null : tapped.nativeBar.hidden === false,
                nativeBarHiddenAfterTapThen4s: tappedThenHidden.nativeBar?.hidden ?? null,
                statusToolsHiddenAfterTapThen4s: tappedThenHidden.statusTools?.hidden ?? null,
            },
            uncaught: session.uncaught.slice(0, 5), pageErrors: session.pageErrors.length,
            pageErrorHead: session.pageErrors.slice(0, 6),

        };
    } finally {
        await session.close();
    }
};

/**
 * シナリオ本体。run.js の scenarios から呼ばれる。
 * @param options 共通オプション (dist, check, device, browser, nativeOs, port)
 */
const nativePlayer = async options => {
    const playwright = requirePlaywright();
    const dist = typeof options.dist === 'string' ? path.resolve(options.dist) : DEFAULT_DIST;
    if (!fs.existsSync(path.join(dist, 'index.html'))) throw new HarnessDependencyError(`client の dist が無い: ${dist} (cd client && npm run build)`);
    const port = Number(options.port ?? 0);
    const server = await serveStatic(dist, port);
    const actualPort = server.address().port;
    const check = options.check ?? 'all';
    const device = options.device ?? 'iPhone SE';
    const browserName = options.browser ?? 'chromium';
    const hash = options.hash ?? '#/recorded/watch?videoId=1&recordedId=1';
    const ctx = { playwright, port: actualPort, device, hash, browserName, nativeOs: options.nativeOs ?? 'ios' };
    const metrics = { dist, device, browser: browserName, port: actualPort };
    let passed = true;
    try {
        if (check === 'blackout' || check === 'all') {
            metrics.blackout = await checkBlackout(ctx, options);
            // 合格条件: 読み込み前に矩形が送られ (load 時点で映像枠の位置が分かっている)、
            // 位置だけの遷移後は 500ms 以内に追従して最後は 1px 未満になること (遷移中の一時的なずれは許容する)
            const b = metrics.blackout;
            if (b.loadCalled !== true || b.loadRectSent !== true || b.loadRectDiffPx !== 0) passed = false;
            if (typeof b.shift.finalRectDiffPx !== 'number' || b.shift.finalRectDiffPx >= 1) passed = false;
            if (b.shift.mismatchMs > 500) passed = false;
        }
        if (check === 'layout' || check === 'all') {
            metrics.layout = await checkLayout(ctx, options);
            if (metrics.layout.nativeButtonsOffscreen > 0 || metrics.layout.nativeButtonsNotClickable > 0) passed = false;
        }
        if (check === 'autohide-dplayer') {
            metrics.autohideDplayer = await checkAutohide(ctx, options, false);
        }
        if (check === 'autohide' || check === 'all') {
            metrics.autohide = await checkAutohide(ctx, options);
            // 合格条件: 4 秒後に操作バーと左上の操作 UI が隠れ、タップで再表示され、もう一度 4 秒後に隠れること
            const s = metrics.autohide.summary;
            if (s.nativeBarHiddenAfter4s !== true || s.statusToolsHiddenAfter4s !== true) passed = false;
            if (s.statusToolsShownAfterTap !== true || s.nativeBarShownAfterTap !== true) passed = false;
            if (s.nativeBarHiddenAfterTapThen4s !== true || s.statusToolsHiddenAfterTapThen4s !== true) passed = false;
        }
        if (check === 'keys' || check === 'all') {
            metrics.keys = await checkKeys(ctx, options);
            if (!metrics.keys.cases.every(isKeyCaseOk)) passed = false;
            if (metrics.keys.buttonsOffscreen.length > 0) passed = false;
        }
    } finally {
        server.close();
    }
    // Console telemetry in this stub intentionally includes offline socket retries. Uncaught JS is never a pass.
    const hasUncaught = node => !!node && typeof node === 'object' &&
        ((Array.isArray(node.uncaught) && node.uncaught.length > 0) || Object.values(node).some(hasUncaught));
    return result('native-player', passed && !hasUncaught(metrics), metrics);
};

module.exports = { nativePlayer, KEY_CASES, compareBoxes };
