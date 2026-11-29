export type KeyframeKind = 'idr' | 'cra' | 'i';
export type KeyframeCodec = 'mpeg2video' | 'h264' | 'hevc';
export interface KeyframeIndexEntry {
    offset: number;
    ptsMs: number;
    timeMs: number;
    epoch: number;
    kind: KeyframeKind;
}

interface Program {
    id: number;
    pid: number;
    video?: number;
    type?: number;
    pcr?: number;
}
interface PendingPes {
    offset: number;
    data: string;
    emitted: boolean;
}
export interface KeyframeIndexBuilderState {
    version: 1;
    requestedServiceId: number | null;
    bytes: number;
    buffer: string;
    synced: boolean;
    programs: Program[];
    sections: Record<string, string>;
    selected: number | null;
    videoPid: number | null;
    pcrPid: number | null;
    streamType: number | null;
    pes: PendingPes | null;
    lastPts: number | null;
    lastTime: number;
    epoch: number;
    discontinuity: boolean;
    intervals: number[];
    truncatedPes?: number;
}

/** 映像 PES の開始位置と時刻を増分解析する。外部 IO を行わない。 */
export default class KeyframeIndexBuilder {
    private state: KeyframeIndexBuilderState;

    public constructor(serviceId?: number) {
        this.state = {
            version: 1,
            requestedServiceId: serviceId ?? null,
            bytes: 0,
            buffer: '',
            synced: false,
            programs: [],
            sections: {},
            selected: null,
            videoPid: null,
            pcrPid: null,
            streamType: null,
            pes: null,
            lastPts: null,
            lastTime: 0,
            epoch: 0,
            discontinuity: false,
            intervals: [],
            truncatedPes: 0,
        };
    }

    public get serviceId(): number | null {
        return this.state.selected;
    }
    public get truncatedPes(): number {
        return this.state.truncatedPes ?? 0;
    }
    public get pcrPid(): number | null {
        return this.state.pcrPid;
    }
    public get codec(): KeyframeCodec | null {
        return this.state.streamType === 2
            ? 'mpeg2video'
            : this.state.streamType === 0x1b
              ? 'h264'
              : this.state.streamType === 0x24
                ? 'hevc'
                : null;
    }

    /** JSON に変換可能な途中状態を返す。 */
    public exportState(): KeyframeIndexBuilderState {
        return JSON.parse(JSON.stringify(this.state)) as KeyframeIndexBuilderState;
    }
    public static restore(state: KeyframeIndexBuilderState): KeyframeIndexBuilder {
        if (state.version !== 1) throw new Error('Invalid keyframe builder state');
        const builder = new KeyframeIndexBuilder();
        builder.state = JSON.parse(JSON.stringify(state)) as KeyframeIndexBuilderState;
        return builder;
    }

    /** 入力の絶対位置を維持しながら完全パケットを処理する。 */
    public push(chunk: Buffer): KeyframeIndexEntry[] {
        const previous = Buffer.from(this.state.buffer, 'base64');
        const data = previous.length === 0 ? chunk : Buffer.concat([previous, chunk]);
        const base = this.state.bytes - previous.length;
        this.state.bytes += chunk.length;
        const out: KeyframeIndexEntry[] = [];
        let pos = 0;
        while (pos + 188 <= data.length) {
            if (!this.state.synced) {
                if (pos + 376 >= data.length) break;
                if (data[pos] !== 0x47 || data[pos + 188] !== 0x47 || data[pos + 376] !== 0x47) {
                    pos++;
                    continue;
                }
                this.state.synced = true;
            }
            if (data[pos] !== 0x47) {
                this.state.synced = false;
                pos++;
                continue;
            }
            this.packet(data.subarray(pos, pos + 188), base + pos, out);
            pos += 188;
        }
        this.state.buffer = data.subarray(pos).toString('base64');
        return out;
    }

    /** 保留中の不完全なパケットや PES を変更せず、追記を可能に保つ。 */
    public finish(): KeyframeIndexEntry[] {
        return [];
    }

    private packet(packet: Buffer, offset: number, out: KeyframeIndexEntry[]): void {
        const pid = ((packet[1] & 31) << 8) | packet[2];
        if ((packet[1] & 0x80) !== 0 || (packet[3] & 0xc0) !== 0) {
            if (pid === this.state.videoPid) this.state.pes = null;
            return;
        }
        const start = (packet[1] & 0x40) !== 0;
        const control = (packet[3] >> 4) & 3;
        let p = 4;
        if ((control & 2) !== 0) {
            const length = packet[p];
            if (p + 1 + length > 188) return;
            if (
                length > 0 &&
                (packet[p + 1] & 0x80) !== 0 &&
                (pid === this.state.videoPid || pid === this.state.pcrPid)
            )
                this.state.discontinuity = true;
            p += 1 + length;
        }
        if ((control & 1) === 0 || p >= 188) return;
        const payload = packet.subarray(p);
        if (pid === 0 || this.state.programs.some(program => program.pid === pid)) this.psi(pid, start, payload);
        if (pid !== this.state.videoPid) return;
        if (start) this.state.pes = { offset, data: '', emitted: false };
        const pes = this.state.pes;
        if (pes === null || pes.emitted) return;
        const prior = Buffer.from(pes.data, 'base64');
        const data = Buffer.concat([prior, payload]);
        const limit = 16 * 1024;
        const prefix = data.subarray(0, limit);
        pes.data = prefix.toString('base64');
        const truncate = (): void => {
            if (data.length >= limit) {
                pes.emitted = true;
                this.state.truncatedPes = (this.state.truncatedPes ?? 0) + 1;
            }
        };
        if (data.length < 14 || data[0] !== 0 || data[1] !== 0 || data[2] !== 1 || (data[7] & 0x80) === 0) {
            truncate();
            return;
        }
        const h = 9 + data[8];
        if (h > data.length || (data[9] & 1) === 0 || (data[11] & 1) === 0 || (data[13] & 1) === 0) {
            truncate();
            return;
        }
        const kind = this.rap(prefix.subarray(h));
        if (kind === null) {
            truncate();
            return;
        }
        const pts =
            (data[9] & 14) * 536870912 +
            data[10] * 4194304 +
            (data[11] & 254) * 16384 +
            data[12] * 128 +
            (data[13] >> 1);
        let time = 0;
        if (this.state.lastPts !== null) {
            let delta = pts - this.state.lastPts;
            if (delta < -4294967296) delta += 8589934592;
            if (delta > 4294967296) delta -= 8589934592;
            if (this.state.discontinuity || delta < 0 || delta > 900000) {
                this.state.epoch++;
                const sorted = [...this.state.intervals].sort((a, b) => a - b);
                const mid = Math.floor(sorted.length / 2);
                const median =
                    sorted.length === 0
                        ? 500
                        : sorted.length % 2 === 0
                          ? (sorted[mid - 1] + sorted[mid]) / 2
                          : sorted[mid];
                time = this.state.lastTime + median;
            } else {
                const ms = Math.max(0, delta / 90);
                time = this.state.lastTime + ms;
                if (ms > 0) {
                    this.state.intervals.push(ms);
                    if (this.state.intervals.length > 31) this.state.intervals.shift();
                }
            }
        }
        this.state.discontinuity = false;
        this.state.lastPts = pts;
        this.state.lastTime = time;
        pes.emitted = true;
        out.push({ offset: pes.offset, ptsMs: pts / 90, timeMs: time, epoch: this.state.epoch, kind });
    }

    private psi(pid: number, start: boolean, payload: Buffer): void {
        let data: Buffer = Buffer.from(this.state.sections[String(pid)] ?? '', 'base64');
        if (start) {
            const pointer = payload[0];
            if (pointer + 1 > payload.length) return;
            if (data.length > 0 && pointer > 0)
                this.sections(pid, Buffer.concat([data, payload.subarray(1, 1 + pointer)]));
            data = payload.subarray(1 + pointer);
        } else data = Buffer.concat([data, payload]);
        this.state.sections[String(pid)] = this.sections(pid, data).toString('base64');
    }

    private sections(pid: number, input: Buffer): Buffer {
        let data = input;
        while (data.length >= 3 && data[0] !== 0xff) {
            const length = 3 + (((data[1] & 15) << 8) | data[2]);
            if (length > 4096) return Buffer.alloc(0);
            if (data.length < length) return data;
            const section = data.subarray(0, length);
            if ((section[5] & 1) !== 0 && pid === 0 && section[0] === 0 && length >= 12) {
                const programs: Program[] = [];
                for (let p = 8; p + 4 <= length - 4; p += 4) {
                    const id = section.readUInt16BE(p);
                    if (id !== 0) {
                        const programPid = ((section[p + 2] & 31) << 8) | section[p + 3];
                        programs.push(
                            this.state.programs.find(x => x.id === id && x.pid === programPid) ?? {
                                id,
                                pid: programPid,
                            },
                        );
                    }
                }
                this.state.programs = programs;
            } else if (section[0] === 2 && length >= 16) {
                const id = section.readUInt16BE(3);
                const program = this.state.programs.find(x => x.id === id && x.pid === pid);
                if (program && (section[5] & 1) !== 0) {
                    program.pcr = ((section[8] & 31) << 8) | section[9];
                    delete program.video;
                    delete program.type;
                    let p = 12 + (((section[10] & 15) << 8) | section[11]);
                    while (p + 5 <= length - 4) {
                        const type = section[p];
                        if (program.video === undefined && [2, 0x1b, 0x24].includes(type)) {
                            program.type = type;
                            program.video = ((section[p + 1] & 31) << 8) | section[p + 2];
                        }
                        p += 5 + (((section[p + 3] & 15) << 8) | section[p + 4]);
                    }
                    const candidates = this.state.programs.filter(
                        x => this.state.requestedServiceId === null || x.id === this.state.requestedServiceId,
                    );
                    let selected: Program | undefined;
                    for (const candidate of candidates) {
                        // Earlier PAT programs must have a PMT before choosing a later one.
                        if (candidate.pcr === undefined) break;
                        if (candidate.video !== undefined) {
                            selected = candidate;
                            break;
                        }
                    }
                    if (this.state.videoPid !== (selected?.video ?? null)) this.state.pes = null;
                    this.state.selected = selected?.id ?? null;
                    this.state.videoPid = selected?.video ?? null;
                    this.state.pcrPid = selected?.pcr ?? null;
                    this.state.streamType = selected?.type ?? null;
                }
            }
            data = data.subarray(length);
        }
        return data.length > 0 && data[0] !== 0xff ? data : Buffer.alloc(0);
    }

    private rap(data: Buffer): KeyframeKind | null {
        let sequence = false;
        let recovery = false;
        for (let i = 0; i + 4 < data.length; i++) {
            if (data[i] !== 0 || data[i + 1] !== 0 || data[i + 2] !== 1) continue;
            const code = data[i + 3];
            if (this.state.streamType === 2) {
                if (code === 0xb3) sequence = true;
                if (code === 0 && sequence && i + 5 < data.length && ((data[i + 5] >> 3) & 7) === 1) return 'i';
            } else if (this.state.streamType === 0x24) {
                const type = (code >> 1) & 63;
                if (type >= 16 && type <= 23) return type === 21 ? 'cra' : type === 19 || type === 20 ? 'idr' : 'i';
            } else if (this.state.streamType === 0x1b) {
                const type = code & 31;
                if (type === 5) return 'idr';
                if (type === 6 && this.hasRecoveryPoint(data.subarray(i + 4))) recovery = true;
                if (type === 1 && recovery && this.isH264ISlice(data.subarray(i + 4))) return 'i';
            }
        }
        return null;
    }

    private hasRecoveryPoint(data: Buffer): boolean {
        const bytes: number[] = [];
        for (let i = 0; i < data.length; i++) {
            if (i + 2 < data.length && data[i] === 0 && data[i + 1] === 0 && data[i + 2] <= 1) break;
            if (i >= 2 && data[i] === 3 && data[i - 1] === 0 && data[i - 2] === 0) continue;
            bytes.push(data[i]);
        }
        let p = 0;
        while (p + 1 < bytes.length) {
            let type = 0;
            while (p < bytes.length && bytes[p] === 255) {
                type += 255;
                p++;
            }
            if (p >= bytes.length) return false;
            type += bytes[p++];
            let size = 0;
            while (p < bytes.length && bytes[p] === 255) {
                size += 255;
                p++;
            }
            if (p >= bytes.length) return false;
            size += bytes[p++];
            if (p + size > bytes.length) return false;
            if (type === 6 && size > 0) return true;
            p += size;
        }
        return false;
    }

    private isH264ISlice(data: Buffer): boolean {
        let bit = 0;
        const readUe = (): number | null => {
            let zeros = 0;
            while (bit < data.length * 8 && ((data[bit >> 3] >> (7 - (bit & 7))) & 1) === 0) {
                zeros++;
                bit++;
            }
            if (zeros > 30 || bit + zeros >= data.length * 8) return null;
            bit++;
            let value = 0;
            for (let j = 0; j < zeros; j++, bit++) value = value * 2 + ((data[bit >> 3] >> (7 - (bit & 7))) & 1);
            return Math.pow(2, zeros) - 1 + value;
        };
        if (readUe() === null) return false;
        const slice = readUe();
        return slice !== null && slice % 5 === 2;
    }
}
