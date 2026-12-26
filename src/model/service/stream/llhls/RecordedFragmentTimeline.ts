import Mp4CodecUtil from './Mp4CodecUtil';

interface Box {
    type: string;
    p: number;
    end: number;
}
interface Stamp {
    segment: number;
    p: number;
    wide: boolean;
    value: bigint;
    id: number;
}
const bad = (): never => {
    throw new Error('unsupported continuation media timeline');
};
const ceil = (a: bigint, b: bigint): bigint => (a < 0n ? a / b : (a + b - 1n) / b);

// Strict bounded subset produced by our AV-only FFmpeg pipelines. Unknown time-bearing
// metadata (including emsg, prft and encrypted samples) must NOT survive a timestamp shift.
export default class RecordedFragmentTimeline {
    private ends = new Map<number, bigint>();

    private current: { init: Buffer; rawEnds: Map<number, bigint>; deltas: Map<number, bigint> } | null = null;

    public append(init: Buffer, segments: Buffer[]): Buffer[] {
        return this.rebase(init, segments, 'batch').data;
    }

    /** Incremental strict muxed AV mode. Establish all track offsets on the first
     * segment, then require uninterrupted raw clocks even when later parts omit a track.
     * An incomplete first track set is not guessed at. Failure never advances state. */
    public appendOne(init: Buffer, segment: Buffer, start: boolean): { data: Buffer; duration: number } {
        const result = this.rebase(init, [segment], start ? 'start' : 'continue');
        return { data: result.data[0], duration: result.duration };
    }

    private rebase(
        init: Buffer,
        segments: Buffer[],
        mode: 'batch' | 'start' | 'continue',
    ): { data: Buffer[]; duration: number } {
        const tracks = Mp4CodecUtil.parseContinuationTracks(init);
        if (!tracks || segments.length < 1 || segments.length > 160) return bad();
        const scales = new Map(tracks.map(t => [t.trackId, BigInt(t.timescale)]));
        const first = new Map<number, bigint>(),
            last = new Map<number, bigint>();
        const stamps: Stamp[] = [];
        let budget = 32768,
            durationBudget = 262144;
        function boxes(b: Buffer, start: number, end: number): Box[] {
            const result: Box[] = [];
            for (let at = start; at < end;) {
                if (--budget < 0 || at + 8 > end) return bad();
                const size = b.readUInt32BE(at);
                if (size < 8 || size > end - at) return bad();
                result.push({ type: b.toString('latin1', at + 4, at + 8), p: at + 8, end: at + size });
                at += size;
            }
            return result;
        }
        for (const [segment, b] of segments.entries()) {
            if (b.length === 0 || b.length > 8 * 1024 * 1024) return bad();
            const stamp = (id: number, p: number, end: number, wide: boolean): bigint => {
                if (!scales.has(id) || p + (wide ? 8 : 4) > end) return bad();
                const value = wide ? b.readBigUInt64BE(p) : BigInt(b.readUInt32BE(p));
                stamps.push({ segment, p, wide, value, id });
                return value;
            };
            let waitingForMdat = false,
                pairs = 0;
            for (const top of boxes(b, 0, b.length)) {
                if (waitingForMdat && top.type !== 'mdat') return bad();
                if (top.type === 'mdat') {
                    if (!waitingForMdat || top.end === top.p) return bad();
                    waitingForMdat = false;
                    pairs++;
                    continue;
                }
                if (top.type === 'styp' || top.type === 'free') continue;
                if (top.type === 'sidx') {
                    const p = top.p,
                        wide = b[p] === 1;
                    if (p + (wide ? 32 : 24) > top.end || (!wide && b[p] !== 0) || b.readUIntBE(p + 1, 3) !== 0)
                        return bad();
                    const id = b.readUInt32BE(p + 4);
                    if (scales.get(id) !== BigInt(b.readUInt32BE(p + 8))) return bad();
                    const countAt = p + (wide ? 30 : 22),
                        count = b.readUInt16BE(countAt);
                    if (count === 0 || countAt + 2 + count * 12 !== top.end) return bad();
                    stamp(id, p + 12, top.end, wide);
                    continue;
                }
                if (top.type !== 'moof') return bad();
                waitingForMdat = true;
                const children = boxes(b, top.p, top.end);
                if (
                    children.some(x => x.type !== 'mfhd' && x.type !== 'traf') ||
                    children.filter(x => x.type === 'mfhd').length !== 1 ||
                    !children.some(x => x.type === 'traf')
                )
                    return bad();
                for (const traf of children.filter(x => x.type === 'traf')) {
                    const inner = boxes(b, traf.p, traf.end),
                        h = inner.filter(x => x.type === 'tfhd'),
                        d = inner.filter(x => x.type === 'tfdt'),
                        runs = inner.filter(x => x.type === 'trun');
                    if (h.length !== 1 || d.length !== 1 || !runs.length || inner.length !== runs.length + 2)
                        return bad();
                    const hp = h[0].p,
                        dp = d[0].p;
                    if (
                        hp + 8 > h[0].end ||
                        b[hp] !== 0 ||
                        dp + 8 > d[0].end ||
                        b[dp] > 1 ||
                        b.readUIntBE(dp + 1, 3) !== 0 ||
                        dp + (b[dp] === 1 ? 12 : 8) !== d[0].end
                    )
                        return bad();
                    const flags = b.readUIntBE(hp + 1, 3),
                        id = b.readUInt32BE(hp + 4);
                    // Require moof-relative data offsets. Never repackage absolute-offset fragments.
                    if ((flags & ~0x02003a) !== 0 || !(flags & 0x020000)) return bad();
                    let pos = hp + 8 + (flags & 2 ? 4 : 0);
                    let def = 0;
                    if (flags & 8) {
                        if (pos + 4 > h[0].end) return bad();
                        def = b.readUInt32BE(pos);
                        pos += 4;
                    }
                    if (pos + (flags & 16 ? 4 : 0) + (flags & 32 ? 4 : 0) !== h[0].end) return bad();
                    const start = stamp(id, dp + 4, d[0].end, b[dp] === 1);
                    if (!first.has(id)) first.set(id, start);
                    if (last.has(id) && start !== last.get(id)) return bad();
                    let length = 0n;
                    for (const run of runs) {
                        if (run.p + 8 > run.end || b[run.p] > 1) return bad();
                        const f = b.readUIntBE(run.p + 1, 3),
                            count = b.readUInt32BE(run.p + 4);
                        if ((f & ~0xf05) !== 0 || !count || count > 65536) return bad();
                        const base = run.p + 8 + (f & 1 ? 4 : 0) + (f & 4 ? 4 : 0);
                        const width = 4 * [256, 512, 1024, 2048].filter(bit => f & bit).length;
                        if (base + count * width !== run.end) return bad();
                        if (!(f & 256)) {
                            if (!def) return bad();
                            length += BigInt(def) * BigInt(count);
                            continue;
                        }
                        durationBudget -= count;
                        if (durationBudget < 0) return bad();
                        for (let j = 0; j < count; j++) {
                            const ticks = b.readUInt32BE(base + j * width);
                            if (!ticks) return bad();
                            length += BigInt(ticks);
                        }
                    }
                    last.set(id, start + length);
                }
            }
            if (!pairs || waitingForMdat) return bad();
        }
        const continuing = mode === 'continue' ? this.current : null;
        if (
            (mode === 'continue' && (continuing === null || !continuing.init.equals(init))) ||
            (!continuing && last.size !== scales.size) ||
            (this.ends.size && this.ends.size !== scales.size)
        )
            return bad();
        if (continuing) for (const [id, start] of first) if (start !== continuing.rawEnds.get(id)) return bad();
        // Playlist duration follows the primary video when present, otherwise this audio-only part.
        const primary =
            tracks.find(t => t.codec !== 'mp4a.40.2' && first.has(t.trackId)) ?? tracks.find(t => first.has(t.trackId));
        if (!primary) return bad();
        const duration = Number(last.get(primary.trackId)! - first.get(primary.trackId)!) / primary.timescale;
        if (mode !== 'batch' && (!Number.isFinite(duration) || duration <= 0 || duration > 30)) return bad();
        // One exact rational offset for all tracks. Round upward only once per track
        // (strictly < one tick), preserving inter-track offsets without accumulating float error.
        let n = 0n,
            den = 1n;
        if (!continuing && this.ends.size) {
            let selected = false;
            for (const [id, scale] of scales) {
                const prev = this.ends.get(id),
                    start = first.get(id);
                if (prev === undefined || start === undefined) return bad();
                const gap = prev - start;
                if (!selected || gap * den > n * scale) {
                    n = gap;
                    den = scale;
                    selected = true;
                }
            }
        }
        const deltas = continuing?.deltas ?? new Map([...scales].map(([id, s]) => [id, ceil(n * s, den)]));
        const output = segments.slice(),
            copied = new Set<number>();
        for (const s of stamps) {
            const delta = deltas.get(s.id)!;
            if (delta === 0n) continue;
            const value = s.value + delta;
            if (value < 0n || value > (s.wide ? 0xffffffffffffffffn : 0xffffffffn)) return bad();
            if (!copied.has(s.segment)) {
                output[s.segment] = Buffer.from(output[s.segment]);
                copied.add(s.segment);
            }
            if (s.wide) output[s.segment].writeBigUInt64BE(value, s.p);
            else output[s.segment].writeUInt32BE(Number(value), s.p);
        }
        for (const [id, end] of last) this.ends.set(id, end + deltas.get(id)!);
        this.current =
            mode === 'batch'
                ? null
                : {
                      init: continuing?.init ?? Buffer.from(init),
                      rawEnds: new Map([...(continuing?.rawEnds ?? []), ...last]),
                      deltas,
                  };
        return { data: output, duration };
    }
}
