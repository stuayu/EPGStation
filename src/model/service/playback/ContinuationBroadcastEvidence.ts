import { createHash } from 'crypto';
import BroadcastTimeExtractor from '../stream/util/BroadcastTimeExtractor';

// Offline evidence from a bounded, already-authorized byte range. Never opens a path or
// looks up a broadcast schedule. Unsupported transport variants are refused, not guessed.
const WRAP = 2 ** 33;
const MAX_RANGE = 8 * 1024 * 1024;
const MAX_CUES = 512;
const MAX_CLOCKS = 1024;
export interface CaptionPacket {
    pts33: number;
    byteOffset: number;
    dataGroupId: number;
    kind: 'plain-statement-candidate' | 'packet-only';
    bytes: Buffer;
}
interface ClockSample {
    utcMs: number;
    before: number;
    after: number;
}
export interface BroadcastEvidence {
    sha256: string;
    recordedId: number;
    transportId: number;
    generation: number;
    serviceId: number;
    pcrPid: number;
    videoPid: number;
    captionPid: number | null;
    // Evidence covers only bytes after the first validated program map.
    coveredFromByte: number;
    cues: CaptionPacket[];
    clockSamples: ClockSample[];
    clockCoverage: 'bounded' | 'absent-or-insufficient' | 'clock-jump' | 'incomplete';
}
function check(ok: unknown, reason: string): asserts ok {
    if (!ok) throw new Error('continuation evidence: ' + reason);
}
function u12(b: Buffer, i: number): number {
    return b.readUInt16BE(i) & 0xfff;
}
function pidAt(b: Buffer, i: number): number {
    return b.readUInt16BE(i) & 0x1fff;
}
function crc32(b: Buffer): number {
    let c = 0xffffffff;
    for (const v of b) {
        c ^= v << 24;
        for (let i = 0; i < 8; i++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
    }
    return c >>> 0;
}
function crc16(b: Buffer): number {
    let c = 0;
    for (const v of b) {
        c ^= v << 8;
        for (let i = 0; i < 8; i++) c = (c & 0x8000 ? (c << 1) ^ 0x1021 : c << 1) & 0xffff;
    }
    return c;
}
export function signedPtsDelta(a: number, b: number): number {
    return ((a - b + WRAP + WRAP / 2) % WRAP) - WRAP / 2;
}
function section(payload: Buffer, start: boolean): Buffer {
    check(start && payload.length >= 4 && payload[0] === 0, 'split or malformed PSI');
    const n = 3 + u12(payload, 2);
    check(
        n >= 3 && n + 1 <= payload.length && payload.subarray(n + 1).every(x => x === 255),
        'split or multiple PSI sections',
    );
    return payload.subarray(1, 1 + n);
}
function currentTable(s: Buffer, id: number): void {
    check(
        s.length >= 12 &&
            s[0] === id &&
            (s[1] & 0xc0) === 0x80 &&
            (s[5] & 1) === 1 &&
            s[6] === 0 &&
            s[7] === 0 &&
            crc32(s) === 0,
        'unsupported, inactive or corrupt program table',
    );
}
interface Mapping {
    definition: string;
    pcr: number;
    caption: number | null;
    video: number;
}
function mapProgram(s: Buffer, sid: number): Mapping {
    currentTable(s, 2);
    check(s.length >= 16 && s.readUInt16BE(3) === sid, 'unexpected service');
    const end = s.length - 4;
    let at = 12 + u12(s, 10),
        caption: number | null = null,
        video: number | null = null;
    check(at <= end, 'program descriptors');
    while (at < end) {
        check(at + 5 <= end, 'stream header');
        const type = s[at],
            pid = pidAt(s, at + 1),
            lim = at + 5 + u12(s, at + 3);
        check(lim <= end, 'stream descriptors');
        if ([0x02, 0x1b, 0x24].includes(type)) {
            check(video === null, 'ambiguous video');
            video = pid;
        }
        for (let j = at + 5; j < lim;) {
            check(j + 2 <= lim && j + 2 + s[j + 1] <= lim, 'descriptor size');
            if (
                type === 6 &&
                s[j] === 0x52 &&
                s[j + 1] === 1 &&
                ((s[j + 2] >= 0x30 && s[j + 2] <= 0x37) || s[j + 2] === 0x87)
            ) {
                check(caption === null, 'ambiguous captions');
                caption = pid;
            }
            j += 2 + s[j + 1];
        }
        at = lim;
    }
    const pcr = pidAt(s, 8);
    check(
        video !== null &&
            pcr >= 32 &&
            video >= 32 &&
            pcr !== 0x1fff &&
            video !== 0x1fff &&
            (caption === null || (caption >= 32 && caption !== 0x1fff)) &&
            (caption === null || (caption !== video && caption !== pcr)),
        'invalid program PIDs',
    );
    return { pcr, caption, video, definition: s.subarray(8, end).toString('hex') };
}
function readCaption(pes: Buffer, byteOffset: number): CaptionPacket {
    check(
        pes.length >= 17 &&
            pes.readUInt32BE(0) === 0x1bd &&
            (pes[6] & 0xf0) === 0x80 &&
            (pes[7] & 0xc0) === 0x80 &&
            pes[8] >= 5 &&
            9 + pes[8] < pes.length,
        'unsupported caption PES',
    );
    const h = pes.subarray(9, 14);
    check((h[0] & 0xf1) === 0x21 && h[2] & 1 && h[4] & 1, 'invalid caption PTS');
    const pts33 = ((h[0] >> 1) & 7) * 2 ** 30 + h[1] * 2 ** 22 + (h[2] >> 1) * 2 ** 15 + h[3] * 128 + (h[4] >> 1);
    const b = pes.subarray(9 + pes[8]),
        i = 3 + (b[2] & 15);
    check(b[0] === 0x80 && b[1] === 0xff && (b[2] & 0xf0) === 0xf0 && i + 7 <= b.length, 'unsupported B24 header');
    check(
        b[i + 1] === 0 && b[i + 2] === 0 && i + 7 + b.readUInt16BE(i + 3) === b.length && crc16(b.subarray(i)) === 0,
        'split or corrupt B24 group',
    );
    const id = b[i] >> 2,
        body = b.subarray(i + 5, -2);
    // Only first-language, free-timing, single plain double-byte text runs qualify.
    // Keep management, control, DRCS, other languages and timed groups as raw evidence.
    const plain =
        (id === 1 || id === 0x21) &&
        body.length >= 11 &&
        (body[0] & 0xc0) === 0 &&
        body.readUIntBE(1, 3) === body.length - 4 &&
        body[4] === 0x1f &&
        body[5] === 0x20 &&
        body.readUIntBE(6, 3) === body.length - 9 &&
        (body.length - 9) % 2 === 0 &&
        body.subarray(9).every(c => c >= 0x21 && c <= 0x7e);
    return {
        pts33,
        byteOffset,
        dataGroupId: id,
        kind: plain ? 'plain-statement-candidate' : 'packet-only',
        bytes: Buffer.from(b),
    };
}
function clockSecond(s: Buffer): number {
    check(
        (s[1] & 0xf0) === 0x70 &&
            ((s[0] === 0x70 && s.length === 8) ||
                (s[0] === 0x73 && s.length >= 14 && 14 + u12(s, 8) === s.length && crc32(s) === 0)),
        'invalid TDT/TOT',
    );
    const sec = BroadcastTimeExtractor.decodeJstTime(s.subarray(3, 8));
    check(sec !== null && s[7] !== 0x60, 'unknown or leap-second clock');
    return sec;
}

export function collectBroadcastEvidence(
    input: Buffer,
    serviceId: number,
    generation: number,
    recordedId: number,
): BroadcastEvidence {
    check(
        Number.isSafeInteger(recordedId) &&
            recordedId > 0 &&
            Number.isSafeInteger(generation) &&
            generation >= 0 &&
            Number.isInteger(serviceId) &&
            serviceId > 0 &&
            serviceId <= 65535,
        'generation/service',
    );
    check(input.length >= 188 && input.length % 188 === 0 && input.length <= MAX_RANGE, 'range size/alignment');
    let transportId: number | null = null;
    let pmtPid: number | null = null,
        map: Mapping | null = null,
        coveredFromByte = 0;
    let lastRaw: number | null = null,
        lastTick: number | null = null,
        lastPcrByte = -1;
    let pendingClock: number[] = [],
        incomplete = false;
    let chunks: Buffer[] = [],
        used = 0,
        need = 0,
        startedAt = 0;
    const continuity = new Map<number, number>(),
        cues: CaptionPacket[] = [],
        clockSamples: ClockSample[] = [];
    for (let at = 0; at < input.length; at += 188) {
        const p = input.subarray(at, at + 188);
        check(p[0] === 0x47, 'transport sync');
        const pid = pidAt(p, 1),
            start = (p[1] & 0x40) !== 0;
        const current = map as Mapping | null;
        if (
            pid !== 0 &&
            pid !== 0x14 &&
            pid !== pmtPid &&
            pid !== current?.video &&
            pid !== current?.pcr &&
            pid !== current?.caption
        )
            continue;
        const afc = (p[3] >> 4) & 3;
        check((p[1] & 0x80) === 0 && (p[3] & 0xc0) === 0 && afc !== 0, 'damaged selected transport');
        let pos = 4;
        if (afc & 2) {
            pos = 5 + p[4];
            check(
                pos <= 188 && (afc !== 2 || pos === 188) && (pos === 5 || !(p[5] & 0x80)),
                'selected discontinuity/adaptation',
            );
            if (pid === current?.pcr && p[4] >= 1 && p[5] & 0x10) {
                check(p[4] >= 7 && (p[10] & 0x7e) === 0x7e && (((p[10] & 1) << 8) | p[11]) < 300, 'invalid PCR');
                const raw = p.readUInt32BE(6) * 2 + (p[10] >> 7);
                const delta = lastRaw === null ? 0 : signedPtsDelta(raw, lastRaw);
                check(delta >= 0 && delta <= 90000, 'missing/reset PCR');
                const tick: number = lastTick === null ? raw : lastTick + delta;
                if (lastTick !== null && pendingClock.length > 0) {
                    if (delta <= 22500 && at - lastPcrByte <= 1024 * 1024) {
                        for (const utcMs of pendingClock) {
                            check(clockSamples.length < MAX_CLOCKS, 'clock limit');
                            clockSamples.push({ utcMs, before: lastTick, after: tick });
                        }
                    } else incomplete = true;
                }
                pendingClock = [];
                lastRaw = raw;
                lastTick = tick;
                lastPcrByte = at;
            }
        }
        if (!(afc & 1)) continue;
        check(pos < 188, 'empty selected payload');
        const cc = p[3] & 15,
            prev = continuity.get(pid);
        check(prev === undefined || cc === ((prev + 1) & 15), 'selected packet loss/duplicate');
        continuity.set(pid, cc);
        const payload = p.subarray(pos);
        if (pid === 0) {
            const s = section(payload, start);
            currentTable(s, 0);
            const tsid = s.readUInt16BE(3);
            check(transportId === null || transportId === tsid, 'transport ID changed');
            transportId = tsid;
            check((s.length - 12) % 4 === 0, 'PAT size');
            const hits: number[] = [];
            for (let i = 8; i < s.length - 4; i += 4) if (s.readUInt16BE(i) === serviceId) hits.push(pidAt(s, i + 2));
            check(
                hits.length === 1 && hits[0] >= 32 && hits[0] !== 0x1fff && (pmtPid === null || pmtPid === hits[0]),
                'service missing/changed',
            );
            pmtPid = hits[0];
        } else if (pid === pmtPid) {
            const next = mapProgram(section(payload, start), serviceId);
            check(map === null || map.definition === next.definition, 'program map changed');
            if (map === null) coveredFromByte = at + 188;
            map = next;
        } else if (pid === 0x14) {
            const sec = clockSecond(section(payload, start));
            if (lastTick === null) incomplete = true;
            else {
                check(pendingClock.length < 8, 'clock backlog');
                pendingClock.push(sec);
            }
        } else if (pid === current?.caption) {
            if (start) {
                check(
                    !need && payload.length >= 6 && payload.readUInt16BE(4) > 0,
                    'incomplete/unknown caption PES length',
                );
                need = 6 + payload.readUInt16BE(4);
                startedAt = at;
                used = 0;
                chunks = [];
            }
            check(need > 0, 'orphan subtitle continuation');
            const n = Math.min(need - used, payload.length);
            check(
                payload.subarray(n).every(x => x === 0xff),
                'trailing caption data',
            );
            chunks.push(payload.subarray(0, n));
            used += n;
            if (used === need) {
                check(cues.length < MAX_CUES, 'caption limit');
                cues.push(readCaption(Buffer.concat(chunks, need), startedAt));
                need = 0;
                chunks = [];
            }
        }
    }
    check(map !== null && transportId !== null && need === 0, 'missing program or incomplete caption');
    incomplete ||= pendingClock.length > 0;
    const lo = Math.max(...clockSamples.map(s => s.utcMs - (s.after + 1) / 90)),
        hi = Math.min(...clockSamples.map(s => s.utcMs + 1000 - s.before / 90));
    const clockCoverage = incomplete
        ? 'incomplete'
        : clockSamples.length === 0
          ? 'absent-or-insufficient'
          : lo >= hi
            ? 'clock-jump'
            : new Set(clockSamples.map(s => s.utcMs)).size < 2
              ? 'absent-or-insufficient'
              : 'bounded';
    return {
        sha256: createHash('sha256').update(input).digest('hex'),
        generation,
        recordedId,
        transportId,
        serviceId,
        pcrPid: map.pcr,
        videoPid: map.video,
        captionPid: map.caption,
        coveredFromByte,
        cues,
        clockSamples,
        clockCoverage,
    };
}
