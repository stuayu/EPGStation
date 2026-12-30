import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
    ContinuationFileReadDependencies,
    ContinuationReadResources,
    reserveContinuationReadSlot,
    disposeContinuationReadResources,
    verifyContinuationOpen,
} from '../ContinuationFileRead';
import { collectBroadcastEvidence } from './ContinuationBroadcastEvidence';
import { selectPreview, PreviewSelection } from './ContinuationPreviewStream';

// Strictly offline. No route consumes this table or interprets it as a playable generation.
// 8 MiB and two decoder runs limit initial work; larger/corrupt/changed recordings refuse.
const LIMIT = 8 * 1024 * 1024,
    W = 2 ** 33;
function check(v: unknown, msg: string): asserts v {
    if (!v) throw Error('seek evidence: ' + msg);
}
function positive(n: unknown): n is number {
    return typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
}
const digest = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

export async function boundedMediaPipe(
    tool: 'ffmpeg' | 'ffprobe',
    args: string[],
    bytes: Buffer,
    signal: AbortSignal,
): Promise<Buffer> {
    signal.throwIfAborted();
    return await new Promise<Buffer>((resolve, reject) => {
        const child = spawn(tool, args, { stdio: ['pipe', 'pipe', 'pipe'], shell: false });
        let closed = false,
            failed = false,
            n = 0;
        const out: Buffer[] = [];
        const stop = (): void => {
            failed = true;
            if (!closed) child.kill('SIGKILL');
        };
        const timeout = setTimeout(stop, 10000);
        signal.addEventListener('abort', stop, { once: true });
        if (signal.aborted) stop();
        child.stdout.on('data', (b: Buffer) => {
            n += b.length;
            if (n > 4 * 1024 * 1024) {
                stop();
                return;
            }
            out.push(b);
        });
        // A zero exit with decoding errors is not evidence of a complete A/V timeline.
        child.stderr.on('data', stop);
        child.on('error', () => {
            failed = true;
        });
        child.stdin.on('error', () => {
            failed = true;
        });
        child.stdin.end(bytes);
        child.once('close', code => {
            closed = true;
            clearTimeout(timeout);
            signal.removeEventListener('abort', stop);
            if (failed || code !== 0 || signal.aborted) reject(Error('seek evidence: media probe failed or cancelled'));
            else resolve(Buffer.concat(out));
        });
    });
}
async function pipeTool(
    tool: 'ffmpeg' | 'ffprobe',
    args: string[],
    bytes: Buffer,
    signal: AbortSignal,
): Promise<string> {
    return (await boundedMediaPipe(tool, args, bytes, signal)).toString('utf8');
}
export interface SeekBuildMaterial {
    full: Buffer;
    restart: Buffer;
    proof: SeekTrialProof;
    audioCodec: string;
    restartVideoIndex: number;
    sourceAudioSample: number;
    restartAudioSample: number;
    rate: number;
    channels: number;
    sourceRemainingSamples: number;
    videoTimeline: { pts: number; duration: number }[];
    width: number;
    height: number;
}
interface Stream {
    codec_type: string;
    codec_name: string;
    id: string;
    time_base: string;
    sample_rate?: string;
    channels?: number;
    width?: number;
    height?: number;
}
interface Frame {
    key_frame: number;
    pts: number;
    pkt_pos: string;
    pict_type: string;
}
interface Fingerprint {
    pts: number;
    duration: number;
    size: number;
    hash: string;
}
interface Restart {
    tick: number;
    position: number;
    pat: number;
    pmt: number;
}
interface Table {
    recordedId: number;
    videoFileId: number;
    sessionId: number;
    segmentNo: number;
    serviceId: number;
    generation: string;
    bytes: number;
    sha256: string;
    origin90k: number;
    frames: number;
}
export interface SeekTrialProof extends Table {
    selection: 'measured-audio-video-only';
    requestedLocal90k: number;
    snapBackTicks: number;
    targetFrame: number;
    targetPts90k: number;
    restartPts90k: number;
    restartByte: number;
    targetVideoHash: string;
    targetAudioHash: string;
    targetAudioPts90k: number;
    verifiedVideoFrames: number;
    verifiedAudioBlocks: number;
}
function hashRows(text: string): [Fingerprint[], Fingerprint[]] {
    for (const h of [
        '#tb 0: 1/90000',
        '#tb 1: 1/90000',
        '#media_type 0: video',
        '#media_type 1: audio',
        '#hash: SHA256',
    ])
        check(text.split('\n').includes(h), 'unexpected decoded format');
    const rows: [Fingerprint[], Fingerprint[]] = [[], []];
    for (const line of text.split('\n')) {
        if (!line || line.startsWith('#')) continue;
        const v = line.split(',').map(s => s.trim());
        check(v.length === 6 && (v[0] === '0' || v[0] === '1') && /^[a-f0-9]{64}$/.test(v[5]), 'decoded frame');
        const a = rows[v[0] === '0' ? 0 : 1],
            pts = Number(v[2]),
            dur = Number(v[3]),
            size = Number(v[4]);
        check(
            Number.isSafeInteger(pts) &&
                pts >= 0 &&
                pts < W &&
                positive(dur) &&
                dur <= 90000 &&
                positive(size) &&
                a.length < 24000,
            'invalid decoded ranges',
        );
        const prev = a.at(-1);
        check(
            !prev || (pts > prev.pts && Math.abs(pts - prev.pts - prev.duration) <= 2),
            'missing, reset or ambiguous presentation interval',
        );
        a.push({ pts, duration: dur, size, hash: v[5] });
    }
    check(rows[0].length >= 1 && rows[1].length >= 1, 'selected A/V missing');
    return rows;
}
async function decode(
    bytes: Buffer,
    service: number,
    ac: string,
    signal: AbortSignal,
): Promise<[Fingerprint[], Fingerprint[]]> {
    // Floating-point decode avoids the MP2 integer decoder's start-dependent dither;
    // compare actual PCM samples, not packet timestamps alone.
    const t = await pipeTool(
        'ffmpeg',
        [
            '-nostdin',
            '-v',
            'error',
            '-xerror',
            '-copyts',
            '-threads',
            '1',
            '-max_pixels',
            '2073600',
            '-c:a',
            ac,
            '-protocol_whitelist',
            'pipe',
            '-f',
            'mpegts',
            '-i',
            'pipe:0',
            '-map',
            '0:p:' + service + ':v:0',
            '-map',
            '0:p:' + service + ':a:0',
            '-threads',
            '1',
            '-c:v',
            'rawvideo',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'pcm_f32le',
            '-fps_mode:v',
            'passthrough',
            '-enc_time_base:v',
            '1/90000',
            '-enc_time_base:a',
            '1/90000',
            '-f',
            'framehash',
            '-hash',
            'sha256',
            'pipe:1',
        ],
        bytes,
        signal,
    );
    return hashRows(t);
}
function checkpoints(bytes: Buffer, frames: Frame[], serviceId: number, videoPid: number, audioPid: number): Restart[] {
    let pat = -1,
        pmt = -1,
        pmtPid = -1,
        lastAudio: number | undefined;
    const wanted = new Map<number, number>(),
        result: Restart[] = [];
    for (const f of frames)
        if (f.key_frame === 1 && f.pict_type === 'I') {
            const pos = Number(f.pkt_pos);
            check(
                Number.isSafeInteger(pos) && pos >= 0 && pos % 188 === 0 && pos < bytes.length && !wanted.has(pos),
                'ambiguous random access position',
            );
            wanted.set(pos, f.pts);
        }
    for (let at = 0; at < bytes.length; at += 188) {
        const p = bytes.subarray(at, at + 188),
            pid = p.readUInt16BE(1) & 8191,
            flags = (p[3] >> 4) & 3;
        if (pid === audioPid) {
            check(
                flags &&
                    (p[1] & 128) === 0 &&
                    (p[3] & 192) === 0 &&
                    (!(flags & 2) || (p[4] <= 183 && (!p[4] || !(p[5] & 128)))),
                'audio transport discontinuity',
            );
            if (flags & 1) {
                check(lastAudio === undefined || ((lastAudio + 1) & 15) === (p[3] & 15), 'audio transport loss');
                lastAudio = p[3] & 15;
            }
        }
        if (flags & 1 && p[1] & 64) {
            const start = flags & 2 ? 5 + p[4] : 4;
            if (pid === 0 || pid === pmtPid) {
                const s = start + 1 + p[start],
                    end = s + 3 + (p.readUInt16BE(s + 1) & 4095) - 4;
                if (pid === 0) {
                    for (let i = s + 8; i + 4 <= end; i += 4)
                        if (p.readUInt16BE(i) === serviceId) {
                            pmtPid = p.readUInt16BE(i + 2) & 8191;
                            pat = at;
                        }
                } else if (p[s] === 2 && p.readUInt16BE(s + 3) === serviceId) pmt = at;
            }
            if (wanted.has(at)) {
                check(
                    pid === videoPid && pat >= 0 && pmt >= 0 && pat < at && pmt < at,
                    'missing selected header or random access PES',
                );
                result.push({ tick: wanted.get(at)!, position: at, pat, pmt });
            }
        }
    }
    check(result.length > 0 && result.length === wanted.size, 'unbound keyframes');
    return result;
}
// Half-open observed intervals; a new PTS takes precedence over up to two
// overlapping rounding ticks. A gap remains unknown, including the tail past EOF.
export function selectObservedFrame(rows: ReadonlyArray<{ pts: number; duration: number }>, point: number): number {
    if (!Number.isSafeInteger(point) || rows.length === 0) return -1;
    let l = 0,
        r = rows.length;
    while (l < r) {
        const m = (l + r) >> 1;
        if (rows[m].pts <= point) l = m + 1;
        else r = m;
    }
    const i = l - 1;
    return i >= 0 && point < rows[i].pts + rows[i].duration ? i : -1;
}
function exactSuffix(full: Fingerprint[], part: Fingerprint[], point: number): { count: number; first: Fingerprint } {
    const i = selectObservedFrame(full, point);
    check(i >= 0, 'target not covered');
    const j = part.findIndex(r => r.pts === full[i].pts);
    check(j >= 0 && full.length - i === part.length - j, 'missing restart suffix');
    for (let k = i; k < full.length; k++) {
        const a = full[k],
            b = part[j + k - i];
        check(
            a.pts === b.pts && a.duration === b.duration && a.size === b.size && a.hash === b.hash,
            'decoded suffix differs',
        );
    }
    return { count: full.length - i, first: full[i] };
}
export async function verifyPinnedSeekTrial(
    deps: ContinuationFileReadDependencies,
    selection: PreviewSelection,
    segmentNo: number,
    generation: string,
    localTicks: number,
    signal: AbortSignal,
    reserve: () => (() => void) | null,
    oldSourceSha256: string,
    build?: (material: SeekBuildMaterial) => Promise<void>,
): Promise<SeekTrialProof> {
    check(
        process.platform !== 'win32' &&
            /^[a-f0-9]{64}$/.test(oldSourceSha256) &&
            /^[0-9a-f-]{36}$/.test(generation) &&
            Number.isSafeInteger(localTicks) &&
            localTicks >= 0 &&
            selection.segments.includes(segmentNo),
        'unsupported selection',
    );
    const current = async (): Promise<void> => {
        signal.throwIfAborted();
        const c = await selectPreview(deps, selection.sessionId, signal);
        check(
            c.sourceFingerprint === selection.sourceFingerprint &&
                c.recordedId === selection.recordedId &&
                c.videoFileId === selection.videoFileId &&
                c.reserveId === selection.reserveId &&
                c.channelId === selection.channelId &&
                c.segments.join() === selection.segments.join(),
            'source selection changed',
        );
    };
    await current();
    const worker = reserve();
    check(worker, 'no spare non-preemptive slot');
    const resources: ContinuationReadResources = {};
    let slot: (() => void) | undefined,
        uncertain = false;
    try {
        slot = reserveContinuationReadSlot();
        const meta = await verifyContinuationOpen(
            selection.sessionId,
            segmentNo,
            {
                ...deps,
                acquire: async id => {
                    try {
                        return await deps.acquire(id);
                    } catch (error) {
                        uncertain = !(error instanceof Error && error.message === 'RecordingFileReferenceBusy');
                        throw error;
                    }
                },
            },
            () => signal.aborted,
            resources,
        );
        check(
            meta &&
                resources.handle &&
                meta.recordedId === selection.recordedId &&
                meta.videoFileId === selection.videoFileId &&
                meta.size <= LIMIT,
            'source not verified or exceeds budget',
        );
        const handle = resources.handle,
            bytes = Buffer.alloc(meta.size);
        for (let at = 0; at < bytes.length;) {
            signal.throwIfAborted();
            const { bytesRead } = await handle.read(bytes, at, Math.min(188 * 512, bytes.length - at), at);
            check(bytesRead > 0, 'truncated source');
            at += bytesRead;
        }
        await meta.assertUnchanged();
        await current();
        const service = selection.channelId % 100000,
            src = collectBroadcastEvidence(bytes, service, segmentNo, selection.recordedId);
        check(src.sha256 === oldSourceSha256, 'content differs from original playback');
        const common = [
            '-v',
            'error',
            '-threads',
            '1',
            '-max_pixels',
            '2073600',
            '-protocol_whitelist',
            'pipe',
            '-f',
            'mpegts',
            '-i',
            'pipe:0',
        ];
        const streams: Stream[] = JSON.parse(
            await pipeTool(
                'ffprobe',
                [
                    ...common,
                    '-select_streams',
                    'p:' + service,
                    '-show_streams',
                    '-show_entries',
                    'stream=codec_type,codec_name,id,time_base,width,height,sample_rate,channels',
                    '-of',
                    'json',
                ],
                bytes,
                signal,
            ),
        ).streams;
        const v = streams.filter(s => s.codec_type === 'video'),
            a = streams.filter(s => s.codec_type === 'audio');
        check(
            v.length === 1 &&
                a.length === 1 &&
                Number(v[0].id) === src.videoPid &&
                v[0].codec_name === 'mpeg2video' &&
                v[0].time_base === '1/90000' &&
                positive(v[0].width) &&
                positive(v[0].height) &&
                v[0].width * v[0].height <= 2073600 &&
                ['mp2', 'aac'].includes(a[0].codec_name),
            'unsupported selected codecs',
        );
        const frames: Frame[] = JSON.parse(
            await pipeTool(
                'ffprobe',
                [
                    ...common,
                    '-select_streams',
                    'p:' + service + ':v:0',
                    '-show_frames',
                    '-show_entries',
                    'frame=key_frame,pict_type,pts,pkt_pos',
                    '-of',
                    'json',
                ],
                bytes,
                signal,
            ),
        ).frames;
        check(frames.length >= 2 && frames.length <= 6000, 'frame count');
        const keys = checkpoints(bytes, frames, service, src.videoPid, Number(a[0].id));
        const ac = a[0].codec_name === 'mp2' ? 'mp2float' : 'aac',
            full = await decode(bytes, service, ac, signal);
        check(
            frames.length === full[0].length &&
                frames.every((v, i) => Number.isSafeInteger(v.pts) && v.pts === full[0][i].pts),
            'decode/source PTS mismatch',
        );
        const point = full[0][0].pts + localTicks,
            fi = selectObservedFrame(full[0], point);
        check(fi >= 0, 'outside observed media');
        const wanted = full[0][fi].pts;
        // One attempt only; never advertise a keyframe marker as independent decoder proof.
        const key = keys.filter(r => r.tick <= wanted).sort((a, b) => b.tick - a.tick)[0];
        check(key, 'no restart');
        // Re-read this exact descriptor through EOF. Confirm both the bounded range and backing
        // identity again before any proof is returned; no path is reopened for media bytes.
        const rest = Buffer.alloc(bytes.length - key.position);
        for (let at = 0; at < rest.length;) {
            signal.throwIfAborted();
            const { bytesRead } = await handle.read(rest, at, Math.min(188 * 512, rest.length - at), key.position + at);
            check(bytesRead > 0, 'truncated range');
            at += bytesRead;
        }
        check(digest(rest) === digest(bytes.subarray(key.position)), 'changed seek range');
        const restart = Buffer.concat([
            bytes.subarray(key.pat, key.pat + 188),
            bytes.subarray(key.pmt, key.pmt + 188),
            rest,
        ]);
        const part = await decode(restart, service, ac, signal);
        const video = exactSuffix(full[0], part[0], wanted),
            audio = exactSuffix(full[1], part[1], wanted);
        await meta.assertUnchanged();
        await current();
        signal.throwIfAborted();
        const proof: SeekTrialProof = {
            selection: 'measured-audio-video-only',
            recordedId: meta.recordedId,
            videoFileId: meta.videoFileId,
            sessionId: selection.sessionId,
            segmentNo,
            serviceId: service,
            generation,
            bytes: meta.size,
            sha256: src.sha256,
            origin90k: full[0][0].pts,
            frames: frames.length,
            requestedLocal90k: localTicks,
            snapBackTicks: point - wanted,
            targetFrame: fi,
            targetPts90k: wanted,
            restartPts90k: key.tick,
            restartByte: key.position,
            targetVideoHash: video.first.hash,
            targetAudioHash: audio.first.hash,
            targetAudioPts90k: audio.first.pts,
            verifiedVideoFrames: video.count,
            verifiedAudioBlocks: audio.count,
        };
        if (build) {
            const rate = Number(a[0].sample_rate),
                channels = a[0].channels;
            check(rate === 48000 && channels === 1, 'candidate audio profile');
            const offset = (track: Fingerprint[]) => {
                const k = selectObservedFrame(track, wanted);
                check(k >= 0, 'audio target outside observed samples');
                const sample = (r: Fingerprint) => {
                    const n = r.size / (4 * channels);
                    check(Number.isSafeInteger(n) && n > 0, 'PCM sample count');
                    return n;
                };
                const within = Math.ceil(((wanted - track[k].pts) * rate) / 90000);
                check(within >= 0 && within < sample(track[k]), 'audio cut not confirmed');
                const before = track.slice(0, k).reduce((n, r) => n + sample(r), 0) + within;
                return { before, count: track.reduce((n, r) => n + sample(r), 0) - before };
            };
            const orig = offset(full[1]),
                cut = offset(part[1]);
            check(orig.count === cut.count, 'different observed audio tail');
            await build({
                full: bytes,
                restart,
                proof,
                audioCodec: ac,
                width: v[0].width!,
                height: v[0].height!,
                rate,
                channels,
                videoTimeline: full[0].slice(fi).map(r => ({ pts: r.pts - wanted, duration: r.duration })),
                restartVideoIndex: part[0].findIndex(r => r.pts === wanted),
                sourceAudioSample: orig.before,
                restartAudioSample: cut.before,
                sourceRemainingSamples: orig.count,
            });
            await meta.assertUnchanged();
            await current();
            signal.throwIfAborted();
        }
        return proof;
    } finally {
        // Uncertain close is never represented as a successful proof or early ref release.
        if (!uncertain) {
            if (slot) await disposeContinuationReadResources(resources, slot);
            worker();
        }
    }
}
