import { BroadcastEvidence, CaptionPacket, signedPtsDelta } from './ContinuationBroadcastEvidence';

// Synthetic/offline validation only. The caller must independently decode the visual
// frame identifiers at both ends. Equal counts, decode timestamps, colour alone or
// assigning ordinals by position do not establish correspondence.
export interface FrameMark {
    id: string;
    pts90k: number;
}
export class MeasuredPresentationRun {
    public readonly frames: ReadonlyArray<Readonly<FrameMark>>;
    constructor(
        public readonly recordedId: number,
        public readonly serviceId: number,
        public readonly outputSha256: string,
        frames: FrameMark[],
    ) {
        check(
            integer(recordedId) &&
                recordedId > 0 &&
                integer(serviceId) &&
                serviceId > 0 &&
                serviceId <= 65535 &&
                /^[a-f0-9]{64}$/.test(outputSha256),
            'run identity',
        );
        check(frames.length >= 2 && frames.length <= 20000, 'output count');
        const ids = new Set<string>();
        this.frames = Object.freeze(
            frames.map((f, i) => {
                check(
                    typeof f.id === 'string' &&
                        f.id.length > 0 &&
                        f.id.length <= 128 &&
                        !ids.has(f.id) &&
                        integer(f.pts90k) &&
                        f.pts90k >= 0 &&
                        (!i || f.pts90k > frames[i - 1].pts90k),
                    'output chronology/identity',
                );
                ids.add(f.id);
                return Object.freeze({ ...f });
            }),
        );
        Object.freeze(this);
    }
}
export interface FrameProof {
    sourceSha256: string;
    generation: number;
    serviceId: number;
    source: FrameMark[]; // actual presentation order; wrapped 33-bit source PTS
    run: MeasuredPresentationRun;
    firstFrame: number;
}
type Interval = { earliestMs: number; latestMs: number };
interface ProjectedCue {
    run: MeasuredPresentationRun;
    transportId: number;
    generation: number;
    firstFrame: number;
    endFrame: number;
    cue: CaptionPacket;
    media90k: number | null;
    broadcast: Interval | null;
}
function check(ok: unknown, reason: string): asserts ok {
    if (!ok) throw Error('continuation projection: ' + reason);
}
function integer(n: number): boolean {
    return Number.isSafeInteger(n);
}
function wall(e: BroadcastEvidence, pts33: number): Interval | null {
    if (e.clockCoverage !== 'bounded') return null;
    const first = e.clockSamples[0],
        last = e.clockSamples[e.clockSamples.length - 1];
    const tick = first.before + signedPtsDelta(pts33, first.before % 2 ** 33);
    if (tick < first.before || tick > last.after) return null;
    const lo = Math.max(...e.clockSamples.map(s => s.utcMs + (tick - s.after - 1) / 90));
    const hi = Math.min(...e.clockSamples.map(s => s.utcMs + 1000 + (tick - s.before) / 90));
    return lo < hi ? { earliestMs: Math.floor(lo), latestMs: Math.ceil(hi) } : null;
}
export function projectCaptionEvidence(e: BroadcastEvidence, f: FrameProof): ProjectedCue[] {
    check(
        e.sha256 === f.sourceSha256 && e.generation === f.generation && e.serviceId === f.serviceId,
        'wrong source/program/generation',
    );
    check(
        f.run instanceof MeasuredPresentationRun &&
            f.run.recordedId === e.recordedId &&
            f.run.serviceId === e.serviceId,
        'wrong recording/run',
    );
    check(
        integer(f.firstFrame) &&
            f.firstFrame >= 0 &&
            f.source.length >= 2 &&
            f.firstFrame + f.source.length <= f.run.frames.length,
        'frame count',
    );
    const output = f.run.frames.slice(f.firstFrame, f.firstFrame + f.source.length);
    const scope = {
        run: f.run,
        generation: e.generation,
        transportId: e.transportId,
        firstFrame: f.firstFrame,
        endFrame: f.firstFrame + f.source.length,
    };
    const ids = new Set<string>(),
        ticks: number[] = [];
    for (let i = 0; i < f.source.length; i++) {
        const a = f.source[i],
            b = output[i];
        check(
            a.id.length > 0 && a.id.length <= 128 && b.id === a.id && !ids.has(a.id),
            'ambiguous/different frame identity',
        );
        ids.add(a.id);
        check(
            integer(a.pts90k) && a.pts90k >= 0 && a.pts90k < 2 ** 33 && integer(b.pts90k) && b.pts90k >= 0,
            'bad PTS',
        );
        const d = i ? signedPtsDelta(a.pts90k, f.source[i - 1].pts90k) : 0;
        check(!i || (d > 0 && d <= 90000 && b.pts90k > output[i - 1].pts90k), 'missing or reversed time');
        const tick = i ? ticks[i - 1] + d : 0;
        check(Math.abs(b.pts90k - output[0].pts90k - tick) <= 2, 'nonuniform presentation timeline');
        ticks.push(tick);
    }
    return e.cues.map(cue => {
        const rel = signedPtsDelta(cue.pts33, f.source[0].pts90k);
        // No extrapolation past measured frames. Locate bracketing frames in presentation
        // order; use their actual output timestamps, never an estimated file byte rate.
        if (cue.kind !== 'plain-statement-candidate' || rel < 0 || rel > ticks[ticks.length - 1])
            return { ...scope, cue, media90k: null, broadcast: wall(e, cue.pts33) };
        let l = 0,
            r = ticks.length - 1;
        while (l < r) {
            const m = (l + r) >> 1;
            if (ticks[m] < rel) l = m + 1;
            else r = m;
        }
        const hi = l,
            lo = ticks[hi] === rel ? hi : hi - 1;
        const out =
            lo === hi
                ? output[hi].pts90k
                : output[lo].pts90k +
                  Math.round(((rel - ticks[lo]) * (output[hi].pts90k - output[lo].pts90k)) / (ticks[hi] - ticks[lo]));
        return { ...scope, cue, media90k: out, broadcast: wall(e, cue.pts33) };
    });
}
// A nonoverlapping interval for elapsed wall time minus elapsed displayed media time
// proves a gap/overlap across these two measured instants, not its exact magnitude.
export function compareBroadcastInstants(
    before: ProjectedCue,
    after: ProjectedCue,
): { state: 'unknown' | 'gap' | 'overlap' | 'indeterminate'; deltaMs: Interval | null } {
    if (
        before.run !== after.run ||
        before.transportId !== after.transportId ||
        before.generation + 1 !== after.generation ||
        before.endFrame !== after.firstFrame ||
        !before.broadcast ||
        !after.broadcast ||
        before.media90k === null ||
        after.media90k === null ||
        after.media90k <= before.media90k
    )
        return { state: 'unknown', deltaMs: null };
    const elapsed = (after.media90k - before.media90k) / 90;
    const deltaMs = {
        earliestMs: Math.floor(after.broadcast.earliestMs - before.broadcast.latestMs - elapsed),
        latestMs: Math.ceil(after.broadcast.latestMs - before.broadcast.earliestMs - elapsed),
    };
    return { state: deltaMs.earliestMs > 0 ? 'gap' : deltaMs.latestMs < 0 ? 'overlap' : 'indeterminate', deltaMs };
}
