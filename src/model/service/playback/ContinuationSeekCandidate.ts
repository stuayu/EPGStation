import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import HLSMemoryStoreModel from '../stream/util/HLSMemoryStoreModel';
import ILoggerModel from '../../ILoggerModel';
import Fmp4Packager from '../stream/llhls/Fmp4Packager';
import { boundedMediaPipe, SeekBuildMaterial } from './ContinuationSeekEvidence';
function check(v: unknown, m: string): asserts v {
    if (!v) throw Error('seek candidate: ' + m);
}
export interface CandidateOracle {
    video: Buffer;
    audio: Buffer;
    frames: number;
    priorFrames: number;
    samples: number;
    videoTimeline: { pts: number; duration: number }[];
}
export type CandidateMetrics = {
    frames: number;
    samples: number;
    peakLag: number[];
    corr: number[];
    maxVideoRms: number;
};
function sourceArgs(m: SeekBuildMaterial): string[] {
    return [
        '-nostdin',
        '-v',
        'error',
        '-xerror',
        '-threads',
        '1',
        '-max_pixels',
        '2073600',
        '-c:a',
        m.audioCodec,
        '-protocol_whitelist',
        'pipe',
        '-f',
        'mpegts',
        '-i',
        'pipe:0',
    ];
}
export async function buildCandidate(
    m: SeekBuildMaterial,
    logger: ILoggerModel,
    signal: AbortSignal,
): Promise<{ store: HLSMemoryStoreModel; oracle: CandidateOracle; digests: Map<string, string> }> {
    check(
        m.proof.targetFrame > 0 &&
            m.proof.verifiedVideoFrames >= 3 &&
            m.proof.verifiedVideoFrames <= 120 &&
            m.sourceRemainingSamples >= 10000 &&
            m.sourceRemainingSamples <= 240000 &&
            m.width * m.height <= 640 * 360,
        'bounded final fragment only',
    );
    const input = sourceArgs(m),
        vmap = '0:p:' + m.proof.serviceId + ':v:0',
        amap = '0:p:' + m.proof.serviceId + ':a:0';
    const video = await boundedMediaPipe(
        'ffmpeg',
        [
            ...input,
            '-map',
            vmap,
            '-vf',
            'trim=start_frame=' + (m.proof.targetFrame - 1) + ',scale=64:32:flags=area,format=gray',
            '-threads',
            '1',
            '-fps_mode',
            'passthrough',
            '-f',
            'rawvideo',
            'pipe:1',
        ],
        m.full,
        signal,
    );
    const audio = await boundedMediaPipe(
        'ffmpeg',
        [
            ...input,
            '-map',
            amap,
            '-af',
            'atrim=start_sample=' + m.sourceAudioSample,
            '-c:a',
            'pcm_f32le',
            '-f',
            'f32le',
            'pipe:1',
        ],
        m.full,
        signal,
    );
    check(
        audio.length === m.sourceRemainingSamples * 4 && video.length === (m.proof.verifiedVideoFrames + 1) * 2048,
        'sequential oracle lengths',
    );
    const encoded = await boundedMediaPipe(
        'ffmpeg',
        [
            ...input,
            '-map',
            vmap,
            '-map',
            amap,
            '-sn',
            '-dn',
            '-map_metadata',
            '-1',
            '-vf',
            'trim=start_frame=' + m.restartVideoIndex + ',setpts=PTS-STARTPTS',
            '-af',
            'atrim=start_sample=' + m.restartAudioSample + ',asetpts=N/SR/TB',
            '-threads',
            '1',
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '12',
            '-pix_fmt',
            'yuv420p',
            '-bf',
            '0',
            '-sc_threshold',
            '0',
            '-force_key_frames',
            'expr:gte(t,n_forced*0.5)',
            '-c:a',
            'aac',
            '-b:a',
            '192k',
            '-movflags',
            '+frag_keyframe+delay_moov+default_base_moof',
            '-use_editlist',
            '1',
            '-f',
            'mp4',
            'pipe:1',
        ],
        m.restart,
        signal,
    );
    const store = new HLSMemoryStoreModel(logger),
        p = new Fmp4Packager({ mode: 'recorded', partsPerSegment: 1, strictFinalization: true });
    const inits: Buffer[] = [],
        pieces: Buffer[] = [];
    let init = false,
        count = 0;
    store.create(0, 'recorded');
    const fail = (): void => {
        p.destroy(Error('seek candidate: invalid packaged output'));
    };
    p.on('halted', fail);
    p.on('multiTrack', fail);
    p.on('init', b => {
        if (init || b.length > 1048576) {
            fail();
            return;
        }
        init = true;
        inits.push(b);
        store.setInit(0, b);
    });
    p.on('segment', s => {
        if (!init || ++count > 12 || !Number.isFinite(s.duration) || s.duration <= 0 || s.duration > 5) {
            fail();
            return;
        }
        pieces.push(s.data);
    });
    try {
        await pipeline(Readable.from([encoded]), p, { signal });
        check(init && count > 0, 'no media');
        let elapsed = 0;
        for (const piece of pieces) {
            const probed = JSON.parse(
                (
                    await boundedMediaPipe(
                        'ffprobe',
                        [
                            '-v',
                            'error',
                            '-protocol_whitelist',
                            'pipe',
                            '-f',
                            'mov',
                            '-i',
                            'pipe:0',
                            '-select_streams',
                            'v:0',
                            '-show_frames',
                            '-show_entries',
                            'frame=pts_time,duration_time',
                            '-of',
                            'json',
                        ],
                        Buffer.concat([inits[0], piece]),
                        signal,
                    )
                ).toString(),
            );
            const frames = probed.frames as { pts_time: string; duration_time: string }[];
            check(frames.length > 0, 'fragment has no displayed video');
            const first = Number(frames[0].pts_time),
                end = Number(frames.at(-1)!.pts_time) + Number(frames.at(-1)!.duration_time);
            check(
                Number.isFinite(end) && Math.abs(elapsed - first) < 1 / 90000 && end > first && end - first <= 5,
                'fragment presentation boundary',
            );
            store.addSegment(0, piece, end - first);
            elapsed = end;
        }
        check(Math.abs(elapsed - m.sourceRemainingSamples / m.rate) <= 1 / m.rate, 'unconfirmed common media endpoint');
        store.markEnded(0);
        check(store.isReady(0), 'playlist not ready');
    } catch (err) {
        store.delete(0);
        throw err;
    }
    const digests = new Map(
        [inits[0], ...pieces].map((b, i) => [
            i ? 'stream0-' + (i - 1) + '.m4s' : 'stream0-init.mp4',
            createHash('sha256').update(b).digest('hex'),
        ]),
    );
    return {
        store,
        digests,
        oracle: {
            video,
            audio,
            frames: m.proof.verifiedVideoFrames,
            priorFrames: 1,
            samples: m.sourceRemainingSamples,
            videoTimeline: m.videoTimeline,
        },
    };
}
function rms(a: Buffer, aa: number, b: Buffer, bb: number): number {
    let sum = 0;
    for (let i = 0; i < 2048; i++) sum += (a[aa + i] - b[bb + i]) ** 2;
    return Math.sqrt(sum / 2048);
}
function corr(a: Buffer, b: Buffer, pos: number, lag: number): number {
    let xy = 0,
        xx = 0,
        yy = 0,
        ax = 0,
        ay = 0;
    const n = 512;
    for (let i = 0; i < n; i++) {
        const x = a.readFloatLE((pos + i) * 4),
            y = b.readFloatLE((pos + lag + i) * 4);
        xy += x * y;
        xx += x * x;
        yy += y * y;
        ax += x;
        ay += y;
    }
    xx -= (ax * ax) / n;
    yy -= (ay * ay) / n;
    return xx > 1e-7 && yy > 1e-7 ? (xy - (ax * ay) / n) / Math.sqrt(xx * yy) : 0;
}
export async function verifyFetchedCandidate(
    bytes: Buffer,
    expected: CandidateOracle,
    signal: AbortSignal,
): Promise<CandidateMetrics> {
    check(bytes.length > 0 && bytes.length <= 4 * 1024 * 1024, 'readback size');
    const args = [
        '-nostdin',
        '-v',
        'error',
        '-xerror',
        '-threads',
        '1',
        '-max_pixels',
        '2073600',
        '-protocol_whitelist',
        'pipe',
        '-f',
        'mov',
        '-i',
        'pipe:0',
    ];
    const video = await boundedMediaPipe(
        'ffmpeg',
        [
            ...args,
            '-map',
            '0:v:0',
            '-vf',
            'scale=64:32:flags=area,format=gray',
            '-fps_mode',
            'passthrough',
            '-threads',
            '1',
            '-f',
            'rawvideo',
            'pipe:1',
        ],
        bytes,
        signal,
    );
    const audio = await boundedMediaPipe(
        'ffmpeg',
        [...args, '-map', '0:a:0', '-c:a', 'pcm_f32le', '-f', 'f32le', 'pipe:1'],
        bytes,
        signal,
    );
    check(
        video.length === expected.frames * 2048 && audio.length === expected.audio.length,
        'unverified video count or AAC priming/padding',
    );
    const probe = JSON.parse(
        (
            await boundedMediaPipe(
                'ffprobe',
                [
                    '-v',
                    'error',
                    '-protocol_whitelist',
                    'pipe',
                    '-f',
                    'mov',
                    '-i',
                    'pipe:0',
                    '-show_frames',
                    '-show_entries',
                    'frame=media_type,pts_time,duration_time,nb_samples',
                    '-of',
                    'json',
                ],
                bytes,
                signal,
            )
        ).toString(),
    );
    for (const kind of ['video', 'audio']) {
        const f = probe.frames.find((r: { media_type: string }) => r.media_type === kind);
        check(f && Number(f.pts_time) === 0, 'first presentation timestamp');
    }
    const vf = probe.frames.filter((r: { media_type: string }) => r.media_type === 'video') as {
        pts_time: string;
        duration_time: string;
    }[];
    check(
        vf.length === expected.videoTimeline.length &&
            vf.every(
                (f, i) =>
                    Math.abs(Number(f.pts_time) * 90000 - expected.videoTimeline[i].pts) <= 1 &&
                    Math.abs(Number(f.duration_time) * 90000 - expected.videoTimeline[i].duration) <= 1,
            ),
        'readback video presentation timeline',
    );
    let cumulative = 0;
    for (const f of probe.frames.filter((r: { media_type: string }) => r.media_type === 'audio')) {
        check(
            Number.isSafeInteger(f.nb_samples) &&
                f.nb_samples > 0 &&
                Math.abs(Number(f.pts_time) * 48000 - cumulative) < 1 &&
                Math.abs(Number(f.duration_time) * 48000 - f.nb_samples) < 1,
            'readback PCM presentation timeline',
        );
        cumulative += f.nb_samples;
    }
    check(cumulative === expected.samples, 'audio timeline EOF');
    let maxVideoRms = 0;
    for (let i = 0; i < expected.frames; i++)
        maxVideoRms = Math.max(maxVideoRms, rms(expected.video, (i + expected.priorFrames) * 2048, video, i * 2048));
    check(
        maxVideoRms <= 4 &&
            rms(expected.video, 0, video, 0) > maxVideoRms + 5 &&
            rms(expected.video, 2 * 2048, video, 0) > maxVideoRms + 5,
        'ambiguous target picture or changed sequence',
    );
    const peaks: number[] = [],
        scores: number[] = [];
    for (const pos of [1600, Math.floor(expected.samples / 2), expected.samples - 2100]) {
        let best = -2,
            second = -2,
            peak = 0;
        for (let lag = -1536; lag <= 1536; lag++) {
            const score = corr(expected.audio, audio, pos, lag);
            if (score > best) {
                second = best;
                best = score;
                peak = lag;
            } else if (score > second) second = score;
        }
        check(peak === 0 && best >= 0.88 && best - second >= 0.02, 'AAC sample correspondence ambiguous');
        scores.push(best);
        peaks.push(peak);
    }
    check(
        corr(expected.audio, audio, 0, 0) >= 0.8 && corr(expected.audio, audio, expected.samples - 512, 0) >= 0.8,
        'first audible sample window inconsistent',
    );
    return { frames: expected.frames, samples: expected.samples, peakLag: peaks, corr: scores, maxVideoRms };
}
