'use strict';

const http = require('node:http');
const { spawn } = require('node:child_process');
const { result } = require('./output');
const { isFakeBackendConfiguration, transportStreamMetrics, firstDataSeconds } = require('./failover-util');
const { deriveRecordingGaps } = require('../../../dist/model/operator/recording/RecordingGapUtil');

const apiUrl = (baseUrl, path) => new URL(`${baseUrl.replace(/\/$/u, '')}/${path}`);

const json = (response, body, status = 200) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
};

const createFakeMirakurun = async (label, ffmpegPath, endpoint) => {
    const streams = new Set();
    let mode = 'ok';
    const server = http.createServer((request, response) => {
        const url = new URL(request.url, 'http://localhost');
        if (url.pathname === '/ctl') {
            mode = url.searchParams.get('mode') || mode;
            if (mode === 'cut') for (const child of streams) child.kill();
            return json(response, { label, mode, opened: server.opened, live: streams.size });
        }
        if (url.pathname === '/__harness') return json(response, { harness: 'fake-mirakurun', label });
        if (url.pathname === '/api/services') return json(response, [{ id: 32736001024, serviceId: 1024, networkId: 32736, transportStreamId: 32736, name: 'Harness Test', type: 1, channel: { type: 'GR', channel: '27' } }]);
        if (url.pathname === '/api/tuners') return json(response, []);
        if (url.pathname === '/api/programs') return json(response, []);
        if (url.pathname === '/docs') return json(response, { swagger: '2.0', basePath: '/api', paths: { '/services': { get: { operationId: 'getServices' } }, '/services/{id}/stream': { get: { operationId: 'getServiceStream' } }, '/programs': { get: { operationId: 'getPrograms' } }, '/tuners': { get: { operationId: 'getTuners' } } } });
        if (/^\/api\/services\/\d+\/stream/u.test(url.pathname)) {
            server.opened += 1;
            if (mode === 'fail' || mode === 'cut') return response.writeHead(503).end();
            response.writeHead(200, { 'content-type': 'video/MP2T' });
            response.flushHeaders();
            if (mode === 'silent') return;
            const child = spawn(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=size=720x576:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-c:v', 'mpeg2video', '-g', '25', '-c:a', 'mp2', '-f', 'mpegts', '-'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
            streams.add(child);
            child.stdout.pipe(response, { end: false });
            child.once('close', () => { streams.delete(child); response.destroy(); });
            response.once('close', () => child.kill());
            return;
        }
        return response.writeHead(404).end();
    });
    server.opened = 0;
    const parsed = new URL(endpoint);
    if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' || !parsed.port) throw new Error('偽 Mirakurun URL は http://127.0.0.1:<空きポート>/ を指定してください');
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(Number(parsed.port), parsed.hostname, resolve); });
    const url = endpoint.endsWith('/') ? endpoint : `${endpoint}/`;
    return { label, url, server, close: () => new Promise(resolve => { for (const child of streams) child.kill(); server.close(resolve); }) };
};

const requestJson = async url => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
    return response.json();
};

const assertFakeTargets = async (baseUrl, fakes) => {
    const backends = await requestJson(apiUrl(baseUrl, 'api/backends'));
    const expected = fakes.map(fake => fake.url);
    if (!isFakeBackendConfiguration(backends, expected)) {
        const error = new Error('安全停止: GET /api/backends が指定した偽 Mirakurun 2 台を指していません。サーバへの要求・予約作成は行いません');
        error.name = 'HarnessSafetyError';
        throw error;
    }
};

const requireFfmpeg = options => {
    const path = options.ffmpeg ?? 'ffmpeg';
    const child = spawn(path, ['-version'], { stdio: 'ignore', windowsHide: true });
    return new Promise((resolve, reject) => {
        child.once('error', () => reject(new Error(`ffmpeg がありません: ${path}`)));
        child.once('exit', code => code === 0 ? resolve(path) : reject(new Error(`ffmpeg の確認に失敗: ${path}`)));
    });
};

const prepare = async options => {
    if (!options.mirakurunPath || !options.backendUrl) throw new Error('--mirakurun-path と --backend-url に偽 Mirakurun 用の空き loopback URL を指定してください');
    const ffmpeg = await requireFfmpeg(options);
    const fakes = await Promise.all([createFakeMirakurun('primary', ffmpeg, options.mirakurunPath), createFakeMirakurun('backup', ffmpeg, options.backendUrl)]);
    try {
        await assertFakeTargets(options.baseUrl, fakes);
        return { fakes, ffmpeg };
    } catch (error) {
        await Promise.all(fakes.map(fake => fake.close()));
        throw error;
    }
};

const liveFailover = async options => {
    const { fakes } = await prepare(options);
    const measures = [];
    try {
        for (const mode of ['ok', 'fail', 'silent', 'cut']) {
            await fetch(new URL(`ctl?mode=${mode === 'cut' ? 'ok' : mode}`, fakes[0].url));
            const openedBefore = await Promise.all(fakes.map(fake => requestJson(new URL('ctl', fake.url))));
            const startedAt = Date.now();
            const response = await fetch(apiUrl(options.baseUrl, `api/streams/live/${options.channelId}/original`));
            let firstByteAt = null;
            const reader = response.body?.getReader();
            if (reader) {
                const deadline = Date.now() + options.duration * 1000;
                try {
                    const first = await Promise.race([reader.read(), new Promise(resolve => setTimeout(() => resolve({ timeout: true }), options.duration * 1000))]);
                    if (!first.done) firstByteAt = Date.now();
                    if (mode === 'cut' && firstByteAt !== null) await fetch(new URL('ctl?mode=cut', fakes[0].url));
                } finally { await reader.cancel().catch(() => {}); }
                if (Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, deadline - Date.now()));
            }
            const counts = await Promise.all(fakes.map(fake => requestJson(new URL('ctl', fake.url))));
            measures.push({ mode, status: response.status, firstDataSeconds: firstDataSeconds(startedAt, firstByteAt), connectedTo: counts.filter((count, index) => count.opened > openedBefore[index].opened).map(count => count.label), upstreamRemaining: counts.reduce((sum, count) => sum + count.live, 0) });
        }
    } finally { await Promise.all(fakes.map(fake => fake.close())); }
    return result('live-failover', measures.every(item => item.status === 200 && item.firstDataSeconds !== null && item.upstreamRemaining === 0), { measures }, null);
};

const recordingFailover = async options => {
    if (!Number.isFinite(options.startAt) || !Number.isFinite(options.endAt) || options.endAt <= options.startAt) throw new Error('recording-failover は未来の --start-at/--end-at (Unix ms) が必要です');
    const { fakes } = await prepare(options);
    try {
        // 作成前に利用者が指定した未来の枠だけを対象にする。予約作成・録画完了は API で追跡する。
        const created = await fetch(apiUrl(options.baseUrl, 'api/reserves'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ allowEndLack: false, timeSpecifiedOption: { channelId: options.channelId, startAt: options.startAt, endAt: options.endAt, name: 'Playback harness failover' } }) });
        if (!created.ok) throw new Error(`時刻指定録画の予約に失敗: HTTP ${created.status}`);
        const reserve = await created.json();
        await waitForRecording(options, fakes);
        const results = await requestJson(apiUrl(options.baseUrl, `api/recording-results?from=${options.startAt}&to=${options.endAt}&isHalfWidth=false`));
        const item = results.items?.find(value => value.session?.reserveId === reserve.reserveId) ?? results.items?.[0];
        if (!item?.session?.id) throw new Error('録画結果が API に見つかりません');
        const detail = await requestJson(apiUrl(options.baseUrl, `api/recording-results/${item.session.id}`));
        const videoFileId = detail.session?.videoFileId;
        if (!videoFileId) throw new Error('録画結果に videoFileId がありません');
        const file = await fetch(apiUrl(options.baseUrl, `api/streams/recorded/${videoFileId}/original`));
        if (!file.ok || !file.body) throw new Error(`録画ストリーム取得失敗: HTTP ${file.status}`);
        const reader = file.body.getReader();
        const chunks = [];
        let totalBytes = 0;
        const readUntil = Date.now() + options.duration * 1000;
        try {
            while (Date.now() < readUntil) {
                const next = await Promise.race([reader.read(), new Promise(resolve => setTimeout(() => resolve({ timeout: true }), Math.max(1, readUntil - Date.now())))]);
                if (next.timeout || next.done) break;
                chunks.push(Buffer.from(next.value));
                totalBytes += next.value.length;
            }
        } finally { await reader.cancel().catch(() => {}); }
        const bytes = Buffer.concat(chunks, totalBytes);
        const metrics = transportStreamMetrics(bytes);
        const gaps = deriveRecordingGaps(detail.attempts ?? []);
        const gapSec = gaps.some(gap => gap.endAt === undefined) ? null : gaps.reduce((sum, gap) => sum + Math.max(0, gap.endAt - gap.startAt), 0) / 1000;
        return result('recording-failover', metrics.mod188 === 0 && metrics.syncByteErrors === 0, { ...metrics, attempts: detail.attempts?.map(attempt => ({ backendId: attempt.backendId, failoverReason: attempt.failoverReason })) ?? [], gapSec }, null);
    } finally { await Promise.all(fakes.map(fake => fake.close())); }
};

const waitForRecording = async (options, fakes) => {
        const triggerAt = Math.max(0, options.startAt - Date.now() + 3000);
    if (triggerAt > options.timeoutMs) throw new Error('指定録画の開始が timeout を超えます');
    await new Promise(resolve => setTimeout(resolve, triggerAt));
    await fetch(new URL('ctl?mode=cut', fakes[0].url));
    const remaining = options.endAt - Date.now() + 5000;
    if (remaining > 0) await new Promise(resolve => setTimeout(resolve, Math.min(remaining, options.timeoutMs)));
};

module.exports = { liveFailover, recordingFailover };
