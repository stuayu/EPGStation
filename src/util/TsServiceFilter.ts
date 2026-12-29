import { Transform, TransformCallback } from 'node:stream';

/** MPEG-2 TS のパケット長 (188) と、先頭に 4 バイトの時刻を付けた BDAV 形式 (192) */
const PACKET_188 = 188;
const PACKET_192 = 192;
/** サービスを決めるための PAT / PMT を待つ間に溜めてよい上限 (バイト)。超えたらフィルターせずそのまま流す */
const MAX_PREBUFFER = 4 * 1024 * 1024;
/** 番組・局・時刻の解析に使う SI。通常の配信・ドロップ検査では従来どおり除外する */
const BROADCAST_SI_PIDS = new Set([0x10, 0x11, 0x12, 0x14, 0x26, 0x27]);

/** MPEG-2 の CRC-32 (PSI セクション用) */
const crcTable = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i << 24;
        for (let j = 0; j < 8; j++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
        table[i] = c >>> 0;
    }

    return table;
})();

export const mpegCrc32 = (data: Uint8Array): number => {
    let crc = 0xffffffff;
    for (const byte of data) crc = ((crc << 8) ^ crcTable[((crc >>> 24) ^ byte) & 0xff]) >>> 0;

    return crc >>> 0;
};

/**
 * 全サービス (複数番組) を含む MPEG-2 TS から、指定した 1 サービスだけを残す。
 * PAT をそのサービス 1 つだけの内容に作り直し、そのサービスの PMT・映像・音声・字幕・PCR だけを通す。
 * 他のサービス (ワンセグなど) が混ざると、再生側が意図しないサービスを選ぶことがある。
 * 188 バイトと 192 バイト (BDAV) のどちらでも扱い、192 バイトの先頭 4 バイトは保つ。
 * PAT / PMT が見つからない・指定のサービスが無いときは、データを変えずに流す。
 */
export default class TsServiceFilter extends Transform {
    private carry: Buffer = Buffer.alloc(0);
    private packetSize = 0;
    private prefix = 0;
    private resolved = false;
    private passthrough = false;
    private failure: Error | null = null;
    private pending: Buffer[] = [];
    private pendingBytes = 0;
    private pmtPid: number | null = null;
    private transportStreamId = 0;
    private patVersion = 0;
    private keep = new Set<number>();
    private patBuffer: Buffer | null = null;
    private pmtBuffer: Buffer | null = null;
    private patCounter = 0;

    /** 指定のサービスが見つからず、そのまま流しているか (診断用) */
    public get isPassthrough(): boolean {
        return this.passthrough;
    }

    public constructor(
        private readonly serviceId: number,
        private readonly failIfServiceNotFound: boolean = false,
        private readonly preserveBroadcastSi: boolean = false,
    ) {
        super();
    }

    public override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
        let data = this.carry.length === 0 ? chunk : Buffer.concat([this.carry, chunk]);
        if (this.packetSize === 0) {
            const detected = TsServiceFilter.detect(data);
            if (detected === null) {
                // 同期が取れるまで待つ。溜まりすぎたらそのまま流す
                this.carry = data;
                if (data.length > MAX_PREBUFFER) this.giveUp();
                callback(this.failure ?? undefined);
                return;
            }
            this.packetSize = detected.size;
            this.prefix = detected.size === PACKET_192 ? 4 : 0;
            data = data.subarray(detected.offset);
        }
        const usable = data.length - (data.length % this.packetSize);
        this.carry = Buffer.from(data.subarray(usable));
        for (let offset = 0; offset < usable; offset += this.packetSize) {
            this.handle(data.subarray(offset, offset + this.packetSize));
            if (this.failure !== null) break;
        }
        callback(this.failure ?? undefined);
    }

    public override _flush(callback: TransformCallback): void {
        if (this.resolved === false) this.giveUp();
        callback(this.failure ?? undefined);
    }

    /** 先頭付近から、パケット長と最初の同期位置を調べる。決められなければ null */
    private static detect(data: Buffer): { size: number; offset: number } | null {
        for (const size of [PACKET_188, PACKET_192]) {
            const syncAt = size === PACKET_192 ? 4 : 0;
            const need = size * 5 + syncAt;
            if (data.length < need + size) continue;
            for (let offset = 0; offset < size; offset++) {
                let ok = true;
                for (let i = 0; i < 5 && ok; i++) ok = data[offset + syncAt + i * size] === 0x47;
                if (ok) return { size, offset };
            }
        }

        return null;
    }

    private giveUp(): void {
        if (this.failIfServiceNotFound === true) {
            this.failure = new Error(`TsServiceFilterServiceNotFound:${this.serviceId}`);
            this.resolved = true;
            this.pending = [];
            this.pendingBytes = 0;
            this.carry = Buffer.alloc(0);
            return;
        }
        this.passthrough = true;
        this.resolved = true;
        if (this.carry.length > 0) {
            this.push(this.carry);
            this.carry = Buffer.alloc(0);
        }
        this.flushPending();
    }

    private flushPending(): void {
        for (const packet of this.pending) {
            // 捨てるパケット (null) を push すると、ストリームの終端と取り違えられる
            const out = this.passthrough ? packet : this.route(packet);
            if (out !== null) this.push(out);
        }
        this.pending = [];
        this.pendingBytes = 0;
    }

    private handle(packet: Buffer): void {
        const header = packet.subarray(this.prefix);
        if (header[0] !== 0x47) {
            // 同期が崩れた。そのまま流して続ける
            if (this.resolved) this.push(packet);
            return;
        }
        if (this.resolved === false) {
            this.observe(header);
            if (this.failure !== null) return;
            this.pending.push(Buffer.from(packet));
            this.pendingBytes += packet.length;
            if (this.resolved) {
                this.flushPending();
            } else if (this.pendingBytes > MAX_PREBUFFER) {
                this.giveUp();
            }
            return;
        }
        if (this.passthrough) {
            this.push(Buffer.from(packet));
            return;
        }
        const out = this.route(Buffer.from(packet));
        if (out !== null) this.push(out);
    }

    /** サービスが決まった後の 1 パケットの扱い。通すなら (PAT は作り直して) 返し、捨てるなら null */
    private route(packet: Buffer): Buffer | null {
        const pid = ((packet[this.prefix + 1] & 0x1f) << 8) | packet[this.prefix + 2];
        if (pid === 0) {
            const pusi = (packet[this.prefix + 1] & 0x40) !== 0;

            return pusi ? this.buildPat(packet) : null;
        }
        if (
            pid === this.pmtPid ||
            this.keep.has(pid) ||
            (this.preserveBroadcastSi === true && BROADCAST_SI_PIDS.has(pid))
        ) {
            return packet;
        }

        return null;
    }

    /** PAT / PMT を読んで、通す PID を決める */
    private observe(header: Buffer): void {
        const pid = ((header[1] & 0x1f) << 8) | header[2];
        if (this.pmtPid === null) {
            if (pid !== 0) return;
            const section = this.collect(header, 'pat');
            if (section === null) return;
            this.parsePat(section);

            return;
        }
        if (pid === this.pmtPid) {
            const section = this.collect(header, 'pmt');
            if (section === null) return;
            this.parsePmt(section);
        }
    }

    /** 複数パケットにまたがるセクションを組み立てる。完成したら返す */
    private collect(header: Buffer, kind: 'pat' | 'pmt'): Buffer | null {
        const pusi = (header[1] & 0x40) !== 0;
        const afc = (header[3] >> 4) & 0x3;
        if ((afc & 0x1) === 0) return null;
        let offset = 4;
        if ((afc & 0x2) !== 0) offset += 1 + header[4];
        if (offset >= header.length) return null;
        let payload = header.subarray(offset);
        const key = kind === 'pat' ? 'patBuffer' : 'pmtBuffer';
        if (pusi) {
            const pointer = payload[0];
            payload = payload.subarray(1 + pointer);
            this[key] = Buffer.from(payload);
        } else if (this[key] !== null) {
            this[key] = Buffer.concat([this[key] as Buffer, payload]);
        } else {
            return null;
        }
        const buffer = this[key] as Buffer;
        if (buffer.length < 3) return null;
        const length = ((buffer[1] & 0x0f) << 8) | buffer[2];
        if (buffer.length < 3 + length) return null;
        this[key] = null;

        return buffer.subarray(0, 3 + length);
    }

    private parsePat(section: Buffer): void {
        if (section[0] !== 0x00) return;
        this.transportStreamId = (section[3] << 8) | section[4];
        this.patVersion = (section[5] >> 1) & 0x1f;
        const end = section.length - 4;
        for (let i = 8; i + 4 <= end; i += 4) {
            const program = (section[i] << 8) | section[i + 1];
            const pid = ((section[i + 2] & 0x1f) << 8) | section[i + 3];
            if (program !== 0 && program === this.serviceId) {
                this.pmtPid = pid;

                return;
            }
        }
        // PAT は読めたが、指定のサービスが無い。データを変えずに流す
        this.giveUp();
    }

    private parsePmt(section: Buffer): void {
        if (section[0] !== 0x02) return;
        const pcr = ((section[8] & 0x1f) << 8) | section[9];
        const programInfoLength = ((section[10] & 0x0f) << 8) | section[11];
        let i = 12 + programInfoLength;
        const end = section.length - 4;
        const pids = new Set<number>([pcr]);
        while (i + 5 <= end) {
            pids.add(((section[i + 1] & 0x1f) << 8) | section[i + 2]);
            i += 5 + (((section[i + 3] & 0x0f) << 8) | section[i + 4]);
        }
        this.keep = pids;
        this.resolved = true;
    }

    /** 指定サービス 1 つだけを載せた PAT のパケットを作る */
    private buildPat(original: Buffer): Buffer {
        const section = Buffer.alloc(16);
        section[0] = 0x00;
        section[1] = 0xb0;
        section[2] = 13; // section_length: 5 (固定部) + 4 (1 サービス) + 4 (CRC)
        section.writeUInt16BE(this.transportStreamId, 3);
        section[5] = 0xc1 | (this.patVersion << 1);
        section[6] = 0x00;
        section[7] = 0x00;
        section.writeUInt16BE(this.serviceId, 8);
        section.writeUInt16BE(0xe000 | (this.pmtPid as number), 10);
        section.writeUInt32BE(mpegCrc32(section.subarray(0, 12)), 12);
        const packet = Buffer.alloc(this.packetSize, 0xff);
        if (this.prefix > 0) original.copy(packet, 0, 0, this.prefix);
        const base = this.prefix;
        packet[base] = 0x47;
        packet[base + 1] = 0x40; // PUSI、PID 0
        packet[base + 2] = 0x00;
        packet[base + 3] = 0x10 | (this.patCounter & 0x0f);
        this.patCounter = (this.patCounter + 1) & 0x0f;
        packet[base + 4] = 0x00; // pointer_field
        section.copy(packet, base + 5);

        return packet;
    }
}
