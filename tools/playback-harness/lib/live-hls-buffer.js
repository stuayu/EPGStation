'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
require('reflect-metadata');
const { result } = require('./output');
const Fmp4Packager = require('../../../dist/model/service/stream/llhls/Fmp4Packager').default;
const HLSMemoryStoreModel = require('../../../dist/model/service/stream/util/HLSMemoryStoreModel').default;

const STREAM_ID = 700001;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const memorySnapshot = store => {
    const usage = process.memoryUsage();
    let heldBytes = 0;
    let heldSegments = 0;
    for (const entry of store.entries.values()) {
        heldSegments += entry.segments.length;
        for (const segment of entry.segments) {
            heldBytes += segment.data?.length ?? 0;
            heldBytes += segment.parts.reduce((sum, part) => sum + part.data.length, 0);
        }
        if (entry.pending) heldBytes += entry.pending.parts.reduce((sum, part) => sum + part.data.length, 0);
    }
    return { rss: usage.rss, external: usage.external, heldBytes, heldSegments };
};

const loadBufferUtil = () => {
    const ts = require('typescript');
    const sourcePath = path.resolve(__dirname, '../../../client/src/util/LiveBufferProfileUtil.ts');
    const source = fs.readFileSync(sourcePath, 'utf8');
    const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    const module = { exports: {} };
    new Function('exports', 'require', 'module', '__filename', '__dirname', js)(module.exports, require, module, sourcePath, path.dirname(sourcePath));
    return module.exports;
};

const loadBrowser = () => {
    for (const name of ['playwright', 'playwright-core']) {
        try { return require(name); } catch { /* try the next installed package */ }
    }
    const error = new Error('playwright-core/playwright が必要です (グローバル NODE_PATH または NODE_PATH を設定)');
    error.name = 'HarnessDependencyError';
    throw error;
};

const liveHlsBuffer = async options => {
    if (options.baseUrl !== undefined) throw new Error('live-hls-buffer は --base-url を受け付けません。完全隔離ローカルスタブ専用です');
    const duration = Math.min(Math.max(options.duration ?? 60, 10), 180);
    const browserName = options.browser ?? 'chromium';
    const multiAudio = options.audioMode === 'multi';
    const latencyPolicy = options.latencyPolicy ?? 'safe';
    if (!['safe', 'fixed'].includes(latencyPolicy)) {
        throw new Error('--latency-policy は safe または fixed (合成GOP8での旧設定比較) を指定してください');
    }
    const ffmpegPath = options.ffmpeg ?? 'ffmpeg';
    const ffmpegVersion = spawnSync(ffmpegPath, ['-version'], { encoding: 'utf8', timeout: 5000 }).stdout?.split('\n')[0] ?? 'unknown';
    const os = require('node:os');
    const loadAverageStart = os.loadavg();
    const playwright = loadBrowser();
    const browserType = browserName === 'webkit' ? playwright.webkit : playwright.chromium;
    if (!browserType) throw new Error(`未対応ブラウザー: ${browserName}`);

    const logger = { getLogger: () => ({ stream: { info() {}, warn() {}, error() {}, debug() {} } }) };
    const store = new HLSMemoryStoreModel(logger);
    store.create(STREAM_ID, 'live');
    const bufferUtil = loadBufferUtil();
    const hlsConfig = bufferUtil.getHlsLiveBufferConfig('balanced');
    const safeLatency = bufferUtil.getHlsSafeLiveLatencyConfig(hlsConfig);
    Object.assign(hlsConfig, safeLatency);
    const packager = new Fmp4Packager({ mode: 'live' });
    let initAt = null;
    let firstSegmentAt = null;
    let segmentCount = 0;
    const started = process.hrtime.bigint();
    const secondsSinceStart = () => Number(process.hrtime.bigint() - started) / 1e9;
    packager.on('init', data => { initAt = secondsSinceStart(); store.setInit(STREAM_ID, data); });
    packager.on('part', part => store.addPart(STREAM_ID, part.data, part.duration, part.isIndependent));
    packager.on('segment', segment => {
        if (firstSegmentAt === null) firstSegmentAt = secondsSinceStart();
        segmentCount += 1;
        store.addSegment(STREAM_ID, segment.data, segment.duration);
    });
    const roleName = role => role === 'video' ? 'v' : role === 'audio0' ? 'a0' : 'a1';
    const roles = multiAudio ? ['v', 'a0', 'a1'] : [undefined];
    const deleteStore = () => { for (const role of [undefined, 'v', 'a0', 'a1']) store.delete(STREAM_ID, role); };
    packager.on('multiTrack', tracks => { for (const role of tracks) store.create(STREAM_ID, 'live', roleName(role)); });
    packager.on('trackInit', (role, data) => { initAt ??= secondsSinceStart(); store.setInit(STREAM_ID, data, roleName(role)); });
    packager.on('trackPart', (role, part) => store.addPart(STREAM_ID, part.data, part.duration, part.isIndependent, roleName(role)));
    packager.on('trackSegment', (role, segment) => {
        if (role === 'video') { firstSegmentAt ??= secondsSinceStart(); segmentCount++; }
        store.addSegment(STREAM_ID, segment.data, segment.duration, roleName(role));
    });

    let postAt = null;
    let browser = null;
    let server = null;
    let encoder = null;
    let encoderClosed = null;
    let encoderError = null;
    let activeHttpRequests = 0;
    const pageErrors = [];
    const initialMemory = memorySnapshot(store);
    const peakMemory = { ...initialMemory };
    try {
        server = http.createServer(async (req, res) => {
            activeHttpRequests += 1;
            let requestFinished = false;
            const finishRequest = () => {
                if (requestFinished === false) { requestFinished = true; activeHttpRequests -= 1; }
            };
            res.once('finish', finishRequest);
            res.once('close', finishRequest);
            const url = new URL(req.url, 'http://127.0.0.1');
            if (req.method === 'GET' && url.pathname === '/') {
                res.writeHead(200, { 'content-type': 'text/html', 'access-control-allow-origin': '*' }).end(html);
                return;
            }
            if (req.method === 'GET' && url.pathname === '/hls.js') {
                res.writeHead(200, { 'content-type': 'text/javascript' }).end(fs.readFileSync(require.resolve('hls.js')));
                return;
            }
            if (req.method === 'POST' && url.pathname === '/api/streams') {
                let body = '';
                let bodyBytes = 0;
                let bodyOverLimit = false;
                for await (const chunk of req) {
                    bodyBytes += chunk.byteLength;
                    if (bodyBytes > 2048) { bodyOverLimit = true; body = ''; continue; }
                    if (bodyOverLimit === false) body += chunk.toString('utf8');
                }
                if (bodyOverLimit) { res.writeHead(413).end(); return; }
                postAt = secondsSinceStart();
                encoder = spawn(ffmpegPath, [
                    '-hide_banner', '-loglevel', 'error', '-re',
                    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30000/1001',
                    '-re', '-f', 'lavfi', '-i', 'sine=frequency=997:sample_rate=48000',
                    ...(multiAudio ? ['-re', '-f', 'lavfi', '-i', 'sine=frequency=1499:sample_rate=48000'] : []),
                    '-t', String(duration), '-map', '0:v:0', '-map', '1:a:0',
                    ...(multiAudio ? ['-map', '2:a:0'] : []),
                    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
                    '-r', '30000/1001', '-g', '8', '-keyint_min', '8', '-sc_threshold', '0',
                    '-c:a', 'aac', '-b:a', '128k', '-movflags', 'empty_moov+default_base_moof+frag_keyframe',
                    '-flush_packets', '1', '-f', 'mp4', 'pipe:1',
                ], { stdio: ['ignore', 'pipe', 'ignore'] });
                encoder.once('error', error => { encoderError = error; });
                encoderClosed = once(encoder, 'close');
                encoder.stdout.on('data', chunk => packager.write(chunk));
                res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
                res.end(JSON.stringify({ playlist: '/live.m3u8' }));
                return;
            }
            if (req.method === 'OPTIONS') {
                res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type' }).end();
                return;
            }
            const headers = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
            if (req.method !== 'GET') { res.writeHead(405, headers).end(); return; }
            let data = null;
            let contentType = 'video/mp4';
            if (multiAudio && url.pathname === '/live.m3u8') {
                for (let attempt = 0; !roles.every(role => store.isReady(STREAM_ID, role)) && attempt < 100; attempt++) await wait(50);
                data = store.getMasterPlaylist(STREAM_ID, [{ role: 'a0', name: 'Main', isDefault: true }, { role: 'a1', name: 'Sub' }]);
                contentType = 'application/vnd.apple.mpegurl';
            } else if (url.pathname === '/live.m3u8') {
                const msn = url.searchParams.has('_HLS_msn') ? Number(url.searchParams.get('_HLS_msn')) : undefined;
                const part = url.searchParams.has('_HLS_part') ? Number(url.searchParams.get('_HLS_part')) : undefined;
                data = await store.waitForPlaylist(STREAM_ID, { msn, part });
                for (let attempt = 0; data === null && attempt < 100; attempt += 1) {
                    await wait(50);
                    data = store.getPlaylist(STREAM_ID);
                }
                contentType = 'application/vnd.apple.mpegurl';
            } else if (url.pathname === `/stream${STREAM_ID}-init.mp4`) {
                data = store.getInitSegment(STREAM_ID);
            } else {
                const file = url.pathname.match(new RegExp(`^/stream${STREAM_ID}(v|a0|a1)?(?:-(init)\\.mp4|-(\\d+)(?:\\.(\\d+)\\.part)?\\.m4s|\\.m3u8)$`));
                if (file) {
                    const [, role, init, seq, part] = file;
                    if (init) data = store.getInitSegment(STREAM_ID, role);
                    else if (part !== undefined) data = await store.getPart(STREAM_ID, Number(seq), Number(part), role);
                    else if (seq !== undefined) data = store.getSegment(STREAM_ID, Number(seq), role);
                    else { data = store.getPlaylist(STREAM_ID, role); contentType = 'application/vnd.apple.mpegurl'; }
                }
            }
            if (data === null) { res.writeHead(404, headers).end(); return; }
            res.writeHead(200, { ...headers, 'content-type': contentType });
            res.end(data);
        });
        await new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', resolve);
        });
        const address = server.address();
        if (!address || address.address !== '127.0.0.1') throw new Error('stub server did not bind loopback');
        const origin = `http://127.0.0.1:${address.port}`;
        const html = `<!doctype html><meta charset="utf-8"><button id="audio-check">Check decoded audio</button><video id="video" muted playsinline></video><script src="/hls.js"></script><script>
            window.hlsErrors=0; window.hlsFatalErrors=0; window.stallEvents=0; window.playingEvents=0; window.firstPlayingEventAt=null; window.postRequestedAt=performance.now(); window.postRespondedAt=null;
            document.querySelector('#audio-check').onclick=()=>{const video=document.querySelector('video');const ctx=new AudioContext();const source=ctx.createMediaElementSource(video);const analyser=ctx.createAnalyser();const silent=ctx.createGain();silent.gain.value=0;source.connect(analyser);analyser.connect(silent);silent.connect(ctx.destination);video.muted=false;ctx.resume();window.audioAnalyser=analyser;window.audioContext=ctx;};
            (async()=>{const response=await fetch('/api/streams',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({container:'hls',mode:0})});
            window.postRespondedAt=performance.now();
            const {playlist}=await response.json(); const video=document.querySelector('video');
            for(const eventName of ['waiting','stalled']) video.addEventListener(eventName,()=>window.stallEvents++);
            video.addEventListener('playing',()=>{window.playingEvents++;if(window.firstPlayingEventAt===null)window.firstPlayingEventAt=performance.now();});
            if(window.Hls && Hls.isSupported() && ${JSON.stringify(browserName !== 'webkit')}){const hls=new Hls(${JSON.stringify(hlsConfig)}); window.hls=hls; hls.on(Hls.Events.ERROR,(_event,data)=>{window.hlsErrors++;if(data.fatal)window.hlsFatalErrors++;window.hlsLastError={type:data.type,details:data.details,fatal:data.fatal};});const safeLatency=${bufferUtil.getHlsSafeLiveLatencyConfig.toString()};hls.on(Hls.Events.LEVEL_UPDATED,(_event,data)=>{window.playlistDetails={targetduration:data.details.targetduration,partCount:data.details.partList?.length??0};if(${JSON.stringify(latencyPolicy === 'safe')}){const safe=safeLatency(${JSON.stringify(hlsConfig)},data.details);hls.config.liveMaxLatencyDuration=safe.liveMaxLatencyDuration;hls.config.initialLiveManifestSize=safe.initialLiveManifestSize;if(hls.config.liveSyncDuration!==safe.liveSyncDuration)hls.targetLatency=safe.liveSyncDuration;}}); hls.loadSource(playlist); hls.attachMedia(video);}
            else {video.src=playlist;} await video.play();})().catch(error=>{window.startError=String(error)});
        </script>`;
        browser = await browserType.launch({ headless: true });
        const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
        page.on('pageerror', error => pageErrors.push(error.message));
        await page.goto(origin, { waitUntil: 'domcontentloaded' });
        await page.click('#audio-check');

        const sampleEveryMs = 250;
        const samples = [];
        let lastTime = null;
        let stopCount = 0;
        let stopStart = null;
        let maxStopMs = 0;
        const stopEvents = [];
        let firstPlayingAt = null;
        let playingEventObservedAt = null;
        let firstPlayingSampleMs = null;
        let firstFrameAt = null;
        let meaningfulProgressAt = null;
        let previousSignature = null;
        let changingFrames = 0;
        const sampleStartedAt = Date.now();
        while (Date.now() - sampleStartedAt < duration * 1000) {
            const sample = await page.evaluate(() => {
                const video = document.querySelector('video');
                let luma = null; let deviation = null;
                try {
                    if (video.videoWidth > 0 && video.videoHeight > 0) {
                        const canvas = document.createElement('canvas'); canvas.width=16; canvas.height=9;
                        const ctx = canvas.getContext('2d', {willReadFrequently:true}); ctx.drawImage(video,0,0,16,9);
                        const data=ctx.getImageData(0,0,16,9).data; let sum=0; let sumSq=0; window.lastFrameSignature=[];
                        for(let i=0;i<data.length;i+=4){const y=.2126*data[i]+.7152*data[i+1]+.0722*data[i+2];sum+=y;sumSq+=y*y;window.lastFrameSignature.push(y);}
                        luma=sum/(data.length/4); deviation=Math.sqrt(Math.max(0,sumSq/(data.length/4)-luma*luma));
                    }
                } catch {}
                const quality=video.getVideoPlaybackQuality?.();
                let audioRms=null;if(window.audioAnalyser){const data=new Float32Array(window.audioAnalyser.fftSize);window.audioAnalyser.getFloatTimeDomainData(data);audioRms=Math.sqrt(data.reduce((sum,x)=>sum+x*x,0)/data.length);}
                return {audioRms,targetLatency:window.hls?.targetLatency??null,playlistDetails:window.playlistDetails??null,currentTime:video.currentTime,paused:video.paused,readyState:video.readyState,buffered:video.buffered.length?video.buffered.end(video.buffered.length-1)-video.currentTime:0,luma,deviation,frameSignature:window.lastFrameSignature??null,decodedFrames:quality?.totalVideoFrames??video.webkitDecodedFrameCount??0,playingEvents:window.playingEvents,firstPlayingEventAt:window.firstPlayingEventAt,postRequestedAt:window.postRequestedAt,postRespondedAt:window.postRespondedAt,stallEvents:window.stallEvents,hlsErrors:window.hlsErrors,hlsFatalErrors:window.hlsFatalErrors,hlsLastError:window.hlsLastError??null,startError:window.startError??null};
            });
            const elapsed = Date.now() - sampleStartedAt;
            samples.push({ atMs: elapsed, ...sample });
            const memory = memorySnapshot(store);
            peakMemory.rss = Math.max(peakMemory.rss, memory.rss);
            peakMemory.external = Math.max(peakMemory.external, memory.external);
            peakMemory.heldBytes = Math.max(peakMemory.heldBytes, memory.heldBytes);
            peakMemory.heldSegments = Math.max(peakMemory.heldSegments, memory.heldSegments);
            if (Array.isArray(sample.frameSignature) && previousSignature !== null && sample.frameSignature.length === previousSignature.length) {
                const delta = sample.frameSignature.reduce((sum, value, index) => sum + Math.abs(value - previousSignature[index]), 0) / sample.frameSignature.length;
                if (delta > 1) changingFrames += 1;
            }
            if (Array.isArray(sample.frameSignature)) previousSignature = sample.frameSignature;
            if (sample.firstPlayingEventAt !== null && firstPlayingAt === null) {
                firstPlayingAt = sample.firstPlayingEventAt;
                playingEventObservedAt = secondsSinceStart();
                firstPlayingSampleMs = elapsed;
            }
            if (sample.decodedFrames > 0 && firstFrameAt === null) firstFrameAt = secondsSinceStart();
            if (sample.currentTime >= 0.1 && meaningfulProgressAt === null) meaningfulProgressAt = secondsSinceStart();
            if (firstPlayingAt !== null && elapsed > firstPlayingSampleMs && sample.paused === false && lastTime !== null && sample.currentTime <= lastTime + 0.01) {
                if (stopStart === null) {
                    stopStart = { atMs: elapsed, currentTime: lastTime, bufferedAhead: sample.buffered, readyState: sample.readyState };
                    stopCount += 1;
                }
            } else if (stopStart !== null) {
                const durationMs = elapsed - stopStart.atMs;
                maxStopMs = Math.max(maxStopMs, durationMs);
                stopEvents.push({ ...stopStart, durationMs, recoveredAtMs: elapsed, recoveredCurrentTime: sample.currentTime, recoveredBufferedAhead: sample.buffered, recoveredReadyState: sample.readyState });
                stopStart = null;
            }
            lastTime = sample.currentTime;
            await wait(sampleEveryMs);
        }
        if (stopStart !== null) {
            const durationMs = samples.at(-1).atMs - stopStart.atMs;
            maxStopMs = Math.max(maxStopMs, durationMs);
            stopEvents.push({ ...stopStart, durationMs, recoveredAtMs: null, recoveredCurrentTime: null, recoveredBufferedAhead: null, recoveredReadyState: null });
        }

        if (encoder && encoder.exitCode === null && encoder.signalCode === null) encoder.kill('SIGTERM');
        if (encoderClosed) await encoderClosed;
        await new Promise(resolve => packager.end(resolve));
        deleteStore();
        const final = samples.at(-1) ?? {};
        const fiveSecondStart = samples.find(sample => sample.atMs >= (final.atMs ?? 0) - 5000) ?? final;
        const tailProgressSeconds = Number(((final.currentTime ?? 0) - (fiveSecondStart.currentTime ?? 0)).toFixed(3));
        const lumas = samples.map(sample => sample.luma).filter(Number.isFinite);
        await browser.close();
        browser = null;
        await new Promise(resolve => server.close(resolve));
        server = null;
        const metrics = {
            scenario: 'isolated-loopback-live-hls-buffer', browser: browserName, durationSeconds: duration, multiAudio, latencyPolicy,
            targetLatency: final.targetLatency, playlistDetails: final.playlistDetails,
            decodedAudioRmsPeak: Math.max(0, ...samples.map(sample => sample.audioRms ?? 0)),
            postToFirstSegmentSeconds: postAt !== null && firstSegmentAt !== null ? Number((firstSegmentAt - postAt).toFixed(3)) : null,
            firstInitSeconds: initAt === null ? null : Number(initAt.toFixed(3)),
            firstSegmentSeconds: firstSegmentAt === null ? null : Number(firstSegmentAt.toFixed(3)),
            firstPlayingSeconds: playingEventObservedAt === null ? null : Number(playingEventObservedAt.toFixed(3)),
            prePlayingWaitSeconds: firstPlayingAt === null || final.postRequestedAt === null ? null : Number(((firstPlayingAt - final.postRequestedAt) / 1000).toFixed(3)),
            postToPlayingSeconds: firstPlayingAt === null || final.postRequestedAt === null ? null : Number(((firstPlayingAt - final.postRequestedAt) / 1000).toFixed(3)),
            responseToPlayingSeconds: firstPlayingAt === null || final.postRespondedAt === null ? null : Number(((firstPlayingAt - final.postRespondedAt) / 1000).toFixed(3)),
            postPlayingStallCount: stopCount,
            playingEventCount: final.playingEvents ?? 0,
            firstDecodedFrameSeconds: firstFrameAt === null ? null : Number(firstFrameAt.toFixed(3)),
            postToFirstDecodedFrameSeconds: postAt !== null && firstFrameAt !== null ? Number((firstFrameAt - postAt).toFixed(3)) : null,
            firstMeaningfulProgressSeconds: meaningfulProgressAt === null ? null : Number(meaningfulProgressAt.toFixed(3)),
            postToMeaningfulProgressSeconds: postAt !== null && meaningfulProgressAt !== null ? Number((meaningfulProgressAt - postAt).toFixed(3)) : null,
            finalCurrentTime: Number((final.currentTime ?? 0).toFixed(3)), finalBufferedAhead: Number((final.buffered ?? 0).toFixed(3)),
            finalPaused: final.paused ?? true, finalReadyState: final.readyState ?? 0, tailProgressSeconds,
            segmentCount, stopCount, maxStopSeconds: Number((maxStopMs / 1000).toFixed(3)),
            stopEvents,
            lumaMean: lumas.length ? Number((lumas.reduce((sum, value) => sum + value, 0) / lumas.length).toFixed(2)) : null,
            changingFrameSamples: changingFrames, hlsErrors: final.hlsErrors ?? 0, hlsFatalErrors: final.hlsFatalErrors ?? 0,
            hlsLastError: final.hlsLastError, stallEvents: final.stallEvents ?? 0,
            cleanupVerified: [undefined, 'v', 'a0', 'a1'].every(role => !store.has(STREAM_ID, role)) && server === null && browser === null && activeHttpRequests === 0 && (encoder?.exitCode !== null || encoder?.signalCode !== null),
            pageErrors: pageErrors.length, encoderError: encoderError?.message ?? null,
            memory: { initial: initialMemory, peak: peakMemory, final: memorySnapshot(store), note: '合成素材の実測。8K入力のメモリ予測とは別値。store byte数はsegmentとpartの二重保持を含む。' },
            system: { platform: process.platform, release: os.release(), node: process.version, processUptimeSeconds: Number(process.uptime().toFixed(1)), loadAverageStart, loadAverageEnd: os.loadavg(), ffmpegVersion, browser: browserName },
            config: hlsConfig, source: 'ffmpeg testsrc2 1280x720 + sine 997Hz, GOP=8, 30000/1001; 8K input is not covered.',
            networkBoundary: 'Only 127.0.0.1 HTTP stub. --base-url is rejected.',
        };
        const passed = metrics.firstSegmentSeconds !== null && metrics.firstPlayingSeconds !== null && metrics.finalCurrentTime >= options.minProgressSeconds && metrics.tailProgressSeconds >= options.minProgressSeconds && metrics.finalPaused === false && metrics.finalReadyState >= 2 && metrics.lumaMean > 16 && changingFrames > 0 && stopCount <= options.maxStops && metrics.hlsFatalErrors === 0 && pageErrors.length === 0 && metrics.cleanupVerified;
        return result('live-hls-buffer', passed, metrics, passed ? undefined : 'isolated HLS playback did not meet progress/frame/stall thresholds');
    } finally {
        deleteStore();
        if (encoder && encoder.exitCode === null && encoder.signalCode === null) {
            encoder.kill('SIGTERM');
            await Promise.race([encoderClosed?.catch(() => {}), wait(3000)]);
            if (encoder.exitCode === null && encoder.signalCode === null) {
                encoder.kill('SIGKILL');
                await encoderClosed?.catch(() => {});
            }
        }
        if (browser) await browser.close().catch(() => {});
        if (server) await new Promise(resolve => server.close(resolve));
    }
};

module.exports = liveHlsBuffer;
