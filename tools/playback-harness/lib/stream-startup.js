'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { finished } = require('node:stream/promises');
const { result } = require('./output');
const EncodePresets = require('../../../dist/util/EncodePresets').default;
const ProcessUtil = require('../../../dist/util/ProcessUtil').default;
const AudioTrackUtil = require('../../../dist/model/service/stream/util/AudioTrackUtil').default;
const { replaceDeinterlacePlaceholder } = require('../../../dist/util/DeinterlaceUtil');
const { replaceToneMapPlaceholder } = require('../../../dist/util/HDRToneMapUtil');
const { createReadStream: createTailStream } = require('../../../dist/lib/TailStream');

const execFileAsync = promisify(require('node:child_process').execFile);
const DEFAULT_DURATION_SECONDS = 10;
const MAX_DURATION_SECONDS = 15;
const PROCESS_TIMEOUT_MS = 30000;

const run = (command, args, options = {}) =>
    new Promise((resolve, reject) => {
        const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, ...options });
        let stderr = '';
        const timeout = setTimeout(() => {
            child.kill('SIGTERM');
            setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 1500).unref();
        }, PROCESS_TIMEOUT_MS);
        child.stderr?.on('data', chunk => { stderr += chunk.toString(); });
        child.once('error', error => { clearTimeout(timeout); reject(error); });
        child.once('close', code => {
            clearTimeout(timeout);
            code === 0 ? resolve() : reject(new Error(`${command} exit=${code}: ${stderr.trim()}`));
        });
    });

const probe = async (ffprobe, file) => {
    const { stdout } = await execFileAsync(ffprobe, [
        '-v', 'error', '-count_frames', '-show_entries', 'stream=codec_type,codec_name,nb_read_frames', '-of', 'json', file,
    ], { timeout: 15000, maxBuffer: 1024 * 1024 });
    const streams = JSON.parse(stdout).streams ?? [];
    return {
        video: streams.find(stream => stream.codec_type === 'video') ?? null,
        audio: streams.find(stream => stream.codec_type === 'audio') ?? null,
        decodable: streams.some(stream => stream.codec_type === 'video' && Number(stream.nb_read_frames) > 0) &&
            streams.some(stream => stream.codec_type === 'audio' && Number(stream.nb_read_frames) > 0),
    };
};

const runGeneratedCommand = async (profile, options) => {
    const sourceInfo = { codec: 'mpeg2video', fieldOrder: 'progressive', frameRate: '25/1', transport: 'mpegts' };
    let command = profile.cmd
        .replaceAll('%FFMPEG%', options.ffmpeg)
        .replaceAll('%SS%', '0')
        .replaceAll('%INPUT%', options.inputArg ?? ProcessUtil.quoteShellArg(options.input));
    command = replaceDeinterlacePlaceholder(command, sourceInfo);
    command = replaceToneMapPlaceholder(command, sourceInfo);
    command = AudioTrackUtil.replacePlaceholders(command, undefined, 1, 'ts', false, 1, false, profile.container === 'm2tsll');
    const parsed = ProcessUtil.parseCmdStr(command);
    const startedAt = process.hrtime.bigint();
    const child = spawn(parsed.bin, parsed.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    let firstByteMs = null;
    const output = fs.createWriteStream(options.output);
    const outputFinished = finished(output);
    const timeout = setTimeout(() => {
        child.kill('SIGTERM');
        setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 1500).unref();
    }, PROCESS_TIMEOUT_MS);
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    child.stdout.on('data', chunk => {
        if (firstByteMs === null) firstByteMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
        if (!output.write(chunk)) child.stdout.pause(), output.once('drain', () => child.stdout.resume());
    });
    child.stdout.once('end', () => output.end());
    const closed = new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', code => code === 0 ? resolve() : reject(new Error(`generated preset ${profile.id} exit=${code}: ${stderr.trim()}`)));
    });
    const inputStream = options.inputStream ?? null;
    if (inputStream !== null) {
        inputStream.on('error', error => child.stdin.destroy(error));
        inputStream.pipe(child.stdin);
    } else {
        child.stdin.end();
    }
    try {
        await closed;
        await outputFinished;
        return { firstByteMs, elapsedSeconds: Number(process.hrtime.bigint() - startedAt) / 1e9, childExited: true, commandTemplate: profile.cmd };
    } finally {
        clearTimeout(timeout);
        inputStream?.destroy();
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
};

const serveLoopback = async file => {
    let closedRequests = 0;
    const server = http.createServer((request, response) => {
        if (request.method !== 'GET' || request.url !== '/source.ts') {
            response.writeHead(404).end();
            return;
        }
        const stream = fs.createReadStream(file);
        response.writeHead(200, { 'content-type': 'video/mp2t', 'cache-control': 'no-store' });
        stream.pipe(response);
        response.once('close', () => {
            if (response.writableEnded === false) closedRequests += 1;
            stream.destroy();
        });
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || address.address !== '127.0.0.1') throw new Error('loopback server bound outside 127.0.0.1');
    return {
        url: `http://127.0.0.1:${address.port}/source.ts`,
        cancelCount: () => closedRequests,
        close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
    };
};

const downloadLoopback = async (url, destination, cancelAfterFirstChunk = false) => {
    const startedAt = process.hrtime.bigint();
    const response = await fetch(url);
    if (!response.ok || response.body === null) throw new Error(`local HTTP source returned ${response.status}`);
    const file = fs.createWriteStream(destination);
    let firstByteMs = null;
    let bytes = 0;
    const reader = response.body.getReader();
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (firstByteMs === null) firstByteMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
            bytes += value.byteLength;
            if (cancelAfterFirstChunk) {
                await reader.cancel('startup cancellation probe');
                break;
            }
            if (!file.write(Buffer.from(value))) await new Promise(resolve => file.once('drain', resolve));
        }
    } finally {
        file.end();
        await new Promise(resolve => file.once('close', resolve));
    }
    return { firstByteMs, bytes, cancelled: cancelAfterFirstChunk };
};

const buildPresetEvidence = () => {
    const expansion = EncodePresets.expand({ hwaccel: 'software', codecs: ['h264'], qualities: ['240p'], targets: ['liveHLS', 'recordedStreaming'] });
    const find = (profiles, container) => profiles.find(profile => profile.container === container);
    const liveHls = find(expansion.live, 'hls');
    const recordedHls = find(expansion.recordedTs, 'hls');
    const recordedMp4 = find(expansion.recordedTs, 'mp4');
    const recordedWebm = find(expansion.recordedTs, 'webm');
    return {
        generatedPresetIds: [liveHls, recordedHls, recordedMp4, recordedWebm].filter(Boolean).map(profile => profile.id),
        generatedCommands: [liveHls, recordedHls, recordedMp4, recordedWebm].filter(Boolean).map(profile => ({ id: profile.id, container: profile.container, cmd: profile.cmd })),
        note: 'EncodePresets.expand() の生成プロファイルを記録。測定はテンプレートの全置換や StreamBaseModel/HTTP API を通らず、FFmpeg 直接起動で各コンテナの初回バイトと ffprobe を測る。',
    };
};

const streamStartup = async options => {
    if (options.baseUrl !== undefined || process.env.EPGSTATION_BASE_URL !== undefined) throw new Error('stream-startup は --base-url / EPGSTATION_BASE_URL を受け付けません');
    if (options.duration !== undefined && (!Number.isFinite(Number(options.duration)) || Number(options.duration) < 3 || Number(options.duration) > MAX_DURATION_SECONDS)) {
        throw new Error(`duration は 3〜${MAX_DURATION_SECONDS} 秒で指定してください`);
    }
    const duration = Number(options.duration ?? DEFAULT_DURATION_SECONDS);
    const ffmpeg = options.ffmpeg ?? 'ffmpeg';
    const ffprobe = options.ffprobe ?? 'ffprobe';
    const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'epgstation-stream-startup-'));
    let server = null;
    const routes = [];
    const childrenExited = [];
    let tempDirectoryRemoved = false;
    let serverClosed = false;
    let sourceProbe = null;
    let measuredPassed = false;
    try {
        const source = path.join(directory, 'synthetic-source.ts');
        await run(ffmpeg, [
            '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25',
            '-f', 'lavfi', '-i', 'sine=frequency=997:sample_rate=48000', '-t', String(duration), '-map', '0:v:0', '-map', '1:a:0',
            '-c:v', 'mpeg2video', '-b:v', '900k', '-g', '25', '-c:a', 'aac', '-b:a', '96k', '-f', 'mpegts', source,
        ]);
        sourceProbe = await probe(ffprobe, source);
        if (!sourceProbe.decodable) throw new Error('合成 TS で映像・音声の ffprobe frame decode が成立しません');

        server = await serveLoopback(source);
        const directPath = path.join(directory, 'direct.ts');
        const direct = await downloadLoopback(server.url, directPath);
        const directProbe = await probe(ffprobe, directPath);
        routes.push({ route: '録画直接配信 (loopback HTTP TS stub)', firstByteMs: Number(direct.firstByteMs.toFixed(1)), bytes: direct.bytes, ffprobe: directProbe, passed: directProbe.decodable,
            implementationDifference: '本番のRange/認証/RecordedStream routeは通らない。loopbackで本文転送とreader closeのみ測定。' });

        const cancelPath = path.join(directory, 'cancelled.ts');
        const cancellation = await downloadLoopback(server.url, cancelPath, true);
        await new Promise(resolve => setImmediate(resolve));
        const cancellationPassed = cancellation.cancelled && server.cancelCount() === 1;
        routes.push({ route: 'HTTP reader cancellation', firstByteMs: Number(cancellation.firstByteMs.toFixed(1)), bytesBeforeCancel: cancellation.bytes, serverClosedReader: server.cancelCount() === 1, passed: cancellationPassed });

        const expansion = EncodePresets.expand({ hwaccel: 'software', codecs: ['h264'], qualities: ['240p'], targets: ['liveHLS', 'recordedStreaming'] });
        const profile = (profiles, container) => profiles.find(item => item.container === container);
        const generated = [
            { route: 'ライブ LL-HLS (EncodePresets liveHLS command)', profile: profile(expansion.live, 'hls'), source: source, inputStream: fs.createReadStream(source) },
            { route: '録画 TS M2TSLL (EncodePresets recordedTs command)', profile: profile(expansion.recordedTs, 'm2tsll'), source },
            { route: '録画 TS MP4 (EncodePresets recordedTs command)', profile: profile(expansion.recordedTs, 'mp4'), source },
            { route: '録画 TS HLS/fMP4 pipe (EncodePresets recordedTs command)', profile: profile(expansion.recordedTs, 'hls'), source },
        ];
        for (let index = 0; index < generated.length; index += 1) {
            const item = generated[index];
            if (item.profile === undefined) throw new Error(`generated preset missing: ${item.route}`);
            const file = path.join(directory, `generated-${index}.${item.profile.container === 'hls' || item.profile.container === 'mp4' ? 'mp4' : 'ts'}`);
            const measurement = await runGeneratedCommand(item.profile, { ffmpeg, input: item.source, inputStream: item.inputStream, output: file });
            childrenExited.push(measurement.childExited);
            const routeProbe = await probe(ffprobe, file);
            const stat = await fsp.stat(file);
            routes.push({ route: item.route, presetId: item.profile.id, firstByteMs: measurement.firstByteMs === null ? null : Number(measurement.firstByteMs.toFixed(1)), elapsedSeconds: Number(measurement.elapsedSeconds.toFixed(3)), outputBytes: stat.size, ffprobe: routeProbe, passed: routeProbe.decodable,
                implementationDifference: '自動生成cmdと共通placeholder展開を実行。StreamBaseModelのHTTP route、認可、実際のMirakurun/録画source lease、HLS store/playlist配信は通らない。' });
        }

        const growingPath = path.join(directory, 'growing-recording.ts');
        await fsp.writeFile(growingPath, Buffer.alloc(0));
        let writerDone = false;
        const tailStream = createTailStream(growingPath, { shouldKeepWaiting: () => !writerDone, maxIdleMs: 30000 });
        const chaseProfile = profile(expansion.recordedTs, 'm2tsll');
        const chaseOutput = path.join(directory, 'recording-chase.ts');
        const chasePromise = runGeneratedCommand(chaseProfile, { ffmpeg, input: source, inputArg: '-', inputStream: tailStream, output: chaseOutput });
        const sourceBytes = await fsp.readFile(source);
        try {
            for (let offset = 0; offset < sourceBytes.length; offset += 18_800) {
                await fsp.appendFile(growingPath, sourceBytes.subarray(offset, Math.min(sourceBytes.length, offset + 18_800)));
                await new Promise(resolve => setTimeout(resolve, 25));
            }
        } finally {
            writerDone = true;
        }
        const chaseMeasurement = await chasePromise;
        childrenExited.push(chaseMeasurement.childExited);
        const chaseProbe = await probe(ffprobe, chaseOutput);
        const chaseStat = await fsp.stat(chaseOutput);
        routes.push({ route: '録画中追いかけ (TailStream + append TS + generated recordedTs M2TSLL cmd)', presetId: chaseProfile.id,
            firstByteMs: chaseMeasurement.firstByteMs === null ? null : Number(chaseMeasurement.firstByteMs.toFixed(1)), elapsedSeconds: Number(chaseMeasurement.elapsedSeconds.toFixed(3)), outputBytes: chaseStat.size,
            ffprobe: chaseProbe, passed: chaseProbe.decodable, implementationDifference: '本番TailStream readerを使用。recording DBの継続状態判定/録画file lock/service modelは未経由。' });
        childrenExited.push(true);

        measuredPassed = routes.every(route => route.passed);
    } finally {
        if (server !== null) {
            await server.close();
            serverClosed = true;
        }
        await fsp.rm(directory, { recursive: true, force: true });
        try {
            await fsp.access(directory);
        } catch (error) {
            if (error.code === 'ENOENT') tempDirectoryRemoved = true;
            else throw error;
        }
    }
    const cleanup = { tempDirectoryRemoved, serverClosed, childProcessesExited: childrenExited.every(Boolean) };
    const passed = measuredPassed && cleanup.tempDirectoryRemoved && cleanup.serverClosed && cleanup.childProcessesExited;
    return result('stream-startup', passed, {
        source: { generator: 'FFmpeg testsrc2 + 997 Hz sine', durationSeconds: duration, ...sourceProbe },
        bindAddress: '127.0.0.1', routes,
        generatedPresetIds: routes.map(route => route.presetId).filter(Boolean),
        measuredRoutes: routes.map(route => route.route),
        unmeasuredRoutes: ['ライブ M2TSLL/M2TS/MP4/WebM (実際のMirakurun入力とStreamProfileManageModel経由)', 'ディスクHLS (RecordedHLSのファイル配置/削除・playlist API)', '録画WebM (自動生成TS profilesには生成なし)', '録画直接Range/認可'],
        cleanup,
    }, passed ? null : 'decode または cleanup 条件を確認できない');
};

module.exports = streamStartup;
