import { Transform, TransformCallback } from 'stream';

const PACKET = 188;
const HEVC_STREAM_TYPE = 0x24;
const NAL_VPS = 32;
const NAL_SPS = 33;
/** 最初のスライスがこの数のパケットで見つからなければ、判定せずに通す */
const MAX_PENDING = 64;
/** 捨てる対象にする高さ。4K (2160) は実時間で変換できるので触らない */
const MIN_HEIGHT = 4320;

/**
 * 8K HEVC の放送 TS から、どのフレームからも参照されないピクチャを取り除く (59.94fps → 29.97fps)。
 *
 * 8K の 60p はハードウェアデコーダーが実時間に追いつかないことがある。放送は時間方向に階層化されていて、
 * 最上位階層の非参照ピクチャ (_N) は捨てても他のピクチャの復号に影響しない。
 * 映像 PID の PES を丸ごと落とし、continuity_counter を振り直す。PCR は残す。
 */
export default class UhdFrameDropTransform extends Transform {
    private remainder: Buffer = Buffer.alloc(0);
    private pmtPid = -1;
    private videoPid = -1;
    private counter = -1;
    private maxTemporalId = 0;
    private height = 0;
    private dropping = false;
    /** 映像 PES の先頭を見てから、捨てるか決まるまでのパケット (順序を保つため全 PID を積む) */
    private pending: Buffer[] | null = null;
    private es: Buffer[] = [];
    private output: Buffer[] = [];

    public _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
        const data = this.remainder.length === 0 ? chunk : Buffer.concat([this.remainder, chunk]);
        let offset = 0;
        while (offset + PACKET <= data.length) {
            if (data[offset] !== 0x47) {
                offset++;
                continue;
            }
            this.readPacket(data.subarray(offset, offset + PACKET));
            offset += PACKET;
        }
        this.remainder = Buffer.from(data.subarray(offset));
        this.flushOutput();
        callback();
    }

    public _flush(callback: TransformCallback): void {
        this.decide(false);
        this.flushOutput();
        callback();
    }

    private flushOutput(): void {
        if (this.output.length === 0) return;
        this.push(Buffer.concat(this.output));
        this.output = [];
    }

    private readPacket(packet: Buffer): void {
        const pid = ((packet[1] & 0x1f) << 8) | packet[2];
        const unitStart = (packet[1] & 0x40) !== 0;
        const offset = this.payloadOffset(packet);

        if (pid === 0 && unitStart && offset < PACKET) this.readPat(packet.subarray(offset));
        else if (pid === this.pmtPid && unitStart && offset < PACKET) this.readPmt(packet.subarray(offset));

        if (pid !== this.videoPid) {
            this.emitPacket(packet);
            return;
        }

        if (unitStart) {
            this.decide(false);
            this.dropping = false;
            this.pending = [];
            this.es = [];
        }
        if (this.pending === null) {
            this.emitPacket(packet);
            return;
        }

        this.pending.push(Buffer.from(packet));
        if (offset < PACKET) {
            let payload = packet.subarray(offset);
            // PES ヘッダーを飛ばす
            if (unitStart && payload.length > 9) payload = payload.subarray(9 + payload[8]);
            this.es.push(Buffer.from(payload));
        }
        const drop = this.inspect(Buffer.concat(this.es));
        if (drop !== null) this.decide(drop);
        else if (this.pending.length >= MAX_PENDING) this.decide(false);
    }

    /** 保留中のパケットを、判定に従って出力する */
    private decide(drop: boolean): void {
        if (this.pending === null) return;
        const packets = this.pending;
        this.pending = null;
        this.es = [];
        this.dropping = drop;
        for (const packet of packets) this.emitPacket(packet);
    }

    private emitPacket(packet: Buffer): void {
        const pid = ((packet[1] & 0x1f) << 8) | packet[2];
        if (pid !== this.videoPid) {
            (this.pending ?? this.output).push(Buffer.from(packet));
            return;
        }
        const hasPayload = (packet[3] & 0x10) !== 0;
        if (this.counter < 0) this.counter = (packet[3] & 0x0f) - (hasPayload ? 1 : 0);
        if (this.dropping) {
            const hasPcr = (packet[3] & 0x20) !== 0 && packet[4] >= 7 && (packet[5] & 0x10) !== 0;
            if (hasPcr) this.output.push(this.pcrOnly(packet));
            return;
        }
        const copy = Buffer.from(packet);
        if (hasPayload) this.counter = (this.counter + 1) & 0x0f;
        copy[3] = (copy[3] & 0xf0) | (this.counter & 0x0f);
        this.output.push(copy);
    }

    private pcrOnly(packet: Buffer): Buffer {
        const result = Buffer.alloc(PACKET, 0xff);
        packet.copy(result, 0, 0, 3);
        result[1] &= 0x1f;
        result[3] = 0x20 | (this.counter & 0x0f);
        result[4] = PACKET - 5;
        result[5] = 0x10;
        packet.copy(result, 6, 6, 12);
        return result;
    }

    private payloadOffset(packet: Buffer): number {
        if ((packet[3] & 0x10) === 0) return PACKET;
        return (packet[3] & 0x20) !== 0 ? 5 + packet[4] : 4;
    }

    private readPat(payload: Buffer): void {
        const section = payload.subarray(1 + payload[0]);
        if (section.length < 12 || section[0] !== 0x00) return;
        const end = Math.min(section.length, 3 + (((section[1] & 0x0f) << 8) | section[2]) - 4);
        for (let i = 8; i + 4 <= end; i += 4) {
            if (section.readUInt16BE(i) === 0) continue;
            this.pmtPid = section.readUInt16BE(i + 2) & 0x1fff;
            return;
        }
    }

    private readPmt(payload: Buffer): void {
        const section = payload.subarray(1 + payload[0]);
        if (section.length < 16 || section[0] !== 0x02) return;
        const end = Math.min(section.length, 3 + (((section[1] & 0x0f) << 8) | section[2]) - 4);
        let i = 12 + (section.readUInt16BE(10) & 0x0fff);
        while (i + 5 <= end) {
            if (section[i] === HEVC_STREAM_TYPE) {
                const pid = section.readUInt16BE(i + 1) & 0x1fff;
                if (pid !== this.videoPid) {
                    this.decide(false);
                    this.videoPid = pid;
                    this.counter = -1;
                    this.dropping = false;
                }
                return;
            }
            i += 5 + (section.readUInt16BE(i + 3) & 0x0fff);
        }
    }

    /**
     * PES の先頭から最初のスライスまで読み、捨てるピクチャかどうかを返す。まだ判らなければ null
     */
    private inspect(es: Buffer): boolean | null {
        let start = es.indexOf('000001', 0, 'hex');
        let hasParameterSet = false;
        while (start >= 0 && start + 5 <= es.length) {
            const header = start + 3;
            const type = (es[header] >> 1) & 0x3f;
            if (type < 32) {
                // VPS / SPS を運ぶ PES は落とさない (後続の復号に要る)。PPS は毎ピクチャに付くので対象外
                if (hasParameterSet) return false;
                const temporalId = (es[header + 1] & 0x07) - 1;
                const isSubLayerNonRef = type <= 14 && type % 2 === 0;
                // 階層が 1 つの放送は落とす間隔が揃わないので触らない
                const isLayered = this.maxTemporalId > 0;
                return this.height >= MIN_HEIGHT && isLayered && isSubLayerNonRef && temporalId === this.maxTemporalId;
            }
            const next = es.indexOf('000001', header, 'hex');
            if (type === NAL_VPS || type === NAL_SPS) hasParameterSet = true;
            if (type === NAL_SPS) {
                if (next < 0) return null;
                this.readSps(es.subarray(header + 2, next));
            }
            start = next;
        }
        return null;
    }

    private readSps(raw: Buffer): void {
        const bytes: number[] = [];
        for (let i = 0; i < raw.length; i++) {
            // emulation_prevention_three_byte を除く
            if (i >= 2 && raw[i] === 3 && raw[i - 1] === 0 && raw[i - 2] === 0) continue;
            bytes.push(raw[i]);
        }
        let position = 0;
        const read = (bits: number): number => {
            let value = 0;
            for (let i = 0; i < bits; i++, position++) {
                value = value * 2 + (((bytes[position >> 3] ?? 0) >> (7 - (position & 7))) & 1);
            }
            return value;
        };
        const readUe = (): number => {
            let zeros = 0;
            while (zeros < 31 && read(1) === 0) zeros++;
            return 2 ** zeros - 1 + read(zeros);
        };

        read(4); // sps_video_parameter_set_id
        const maxSubLayers = read(3);
        read(1);
        read(96); // general profile_tier_level
        const present: [number, number][] = [];
        for (let i = 0; i < maxSubLayers; i++) present.push([read(1), read(1)]);
        if (maxSubLayers > 0) read((8 - maxSubLayers) * 2);
        for (const [profile, level] of present) read(profile * 88 + level * 8);
        readUe(); // sps_seq_parameter_set_id
        if (readUe() === 3) read(1); // chroma_format_idc
        readUe(); // pic_width_in_luma_samples
        this.height = readUe();
        this.maxTemporalId = maxSubLayers;
    }
}
