/**
 * ライブ配信の TS から、番組情報・局情報・ロゴなどの表 (SI) を取り出して覚えておき、新しい接続の先頭へ付けて送るための部品。
 *
 * テレビは番組情報 (EIT)・局名 (SDT)・ロゴ (CDT)・時刻 (TDT/TOT) を映像の TS から読み取って表示する。
 * これらは放送波で数秒〜数分おきにしか送られないので、受信し直すたびに表示が遅れる。Panasonic のレコーダーは
 * 保管した表を配信の先頭から送っており、同じ動きにする。映像の本体 (PES) は一切変えない。
 */

export const TS_PACKET_SIZE = 188;

const PID_PAT = 0x0000;
const PID_NIT = 0x0010;
const PID_SDT = 0x0011;
const PID_EIT = 0x0012;
const PID_TDT = 0x0014;
const PID_BIT = 0x0024;
export const PID_CDT = 0x0029;

const TABLE_PAT = 0x00;
const TABLE_PMT = 0x02;
const TABLE_NIT_ACTUAL = 0x40;
const TABLE_SDT_ACTUAL = 0x42;
const TABLE_EIT_PRESENT_FOLLOWING = 0x4e;
const TABLE_BIT = 0xc4;
/** EIT[schedule] (自ストリーム) の表 ID。番組の詳しい説明 (拡張イベント記述子) は、ここにしか無いことが多い */
const TABLE_EIT_SCHEDULE_FIRST = 0x50;
const TABLE_EIT_SCHEDULE_LAST = 0x5f;
const TABLE_CDT = 0xc8;

/** 現在と次の番組 (EIT p/f) は、これより古いものを先頭へ付けない (番組が変わっているかもしれない) */
const EIT_MAX_AGE_MS = 30 * 1000;
/** 番組表 (EIT[schedule]) は 30 分以内のものを使う */
const EIT_SCHEDULE_MAX_AGE_MS = 30 * 60 * 1000;
/** 先頭へ付ける番組表の大きさの上限 */
const MAX_SCHEDULE_PREFIX_BYTES = 320 * 1024;
/** 保管する表の上限。壊れたストリームで膨らまないようにする */
const MAX_SECTIONS = 1024;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024;

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** MPEG-2 の CRC-32 (多項式 0x04C11DB7、初期値 0xFFFFFFFF、反転なし)。正しい表は全体の CRC が 0 になる */
const CRC_TABLE = ((): Uint32Array => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let value = i << 24;
        for (let bit = 0; bit < 8; bit++) value = value & 0x80000000 ? (value << 1) ^ 0x04c11db7 : value << 1;
        table[i] = value >>> 0;
    }
    return table;
})();

export const crc32Mpeg = (data: Uint8Array): number => {
    let crc = 0xffffffff;
    for (const byte of data) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ byte) & 0xff]) >>> 0;
    return crc >>> 0;
};

interface StoredSection {
    data: Buffer;
    at: number;
}

/**
 * 1 つのサービスの SI を覚える。チャンネルごとに 1 つ持ち、接続をまたいで使い回す
 */
export class DlnaSiTracker {
    private readonly buffers = new Map<number, Buffer>();
    private readonly sections = new Map<string, StoredSection>();
    private pmtPid: number | null = null;
    private totalBytes = 0;
    private dirty = false;

    /**
     * @param serviceId: number 対象のサービス ID (チャンネル ID の下位 5 桁)
     * @param normalize: boolean 先頭へ付ける表を「1 サービスだけの TS」の形に整える (既定 true)
     */
    constructor(
        private readonly serviceId: number,
        private readonly normalize = true,
    ) {}

    private isWanted(pid: number): boolean {
        return (
            pid === PID_PAT ||
            pid === PID_NIT ||
            pid === PID_SDT ||
            pid === PID_EIT ||
            pid === PID_BIT ||
            pid === PID_CDT ||
            pid === this.pmtPid
        );
    }

    /**
     * 188 バイト単位の TS を読み、表を覚える
     * @return boolean このチャンクにロゴのデータ (CDT の PID) が含まれていたか
     */
    public feed(bytes: Buffer, now: number): boolean {
        let sawCdt = false;
        for (let offset = 0; offset + TS_PACKET_SIZE <= bytes.length; offset += TS_PACKET_SIZE) {
            const pid = ((bytes[offset + 1] & 0x1f) << 8) | bytes[offset + 2];
            if (pid === PID_CDT) sawCdt = true;
            if (!this.isWanted(pid) || (bytes[offset + 1] & 0x80) !== 0) continue;
            const adaptation = (bytes[offset + 3] >> 4) & 0x3;
            if ((adaptation & 0x1) === 0) continue;
            let start = offset + 4;
            if (adaptation & 0x2) start += 1 + bytes[offset + 4];
            if (start >= offset + TS_PACKET_SIZE) continue;
            const payload = bytes.subarray(start, offset + TS_PACKET_SIZE);
            if (bytes[offset + 1] & 0x40) {
                const pointer = payload[0];
                if (1 + pointer > payload.length) continue;
                const tail = payload.subarray(1, 1 + pointer);
                if (tail.length > 0 && this.buffers.has(pid))
                    this.buffers.set(pid, Buffer.concat([this.buffers.get(pid) as Buffer, tail]));
                this.drain(pid, now);
                this.buffers.set(pid, Buffer.from(payload.subarray(1 + pointer)));
            } else if (this.buffers.has(pid)) {
                this.buffers.set(pid, Buffer.concat([this.buffers.get(pid) as Buffer, payload]));
            } else {
                continue;
            }
            this.drain(pid, now);
        }
        return sawCdt;
    }

    private drain(pid: number, now: number): void {
        let buffer = this.buffers.get(pid);
        while (buffer !== undefined && buffer.length >= 3) {
            if (buffer[0] === 0xff) {
                buffer = undefined;
                break;
            }
            const length = 3 + (((buffer[1] & 0x0f) << 8) | buffer[2]);
            if (buffer.length < length) break;
            this.accept(pid, Buffer.from(buffer.subarray(0, length)), now);
            buffer = buffer.subarray(length);
        }
        if (buffer === undefined || buffer.length === 0) this.buffers.delete(pid);
        else this.buffers.set(pid, Buffer.from(buffer));
    }

    private accept(pid: number, section: Buffer, now: number): void {
        if ((section[1] & 0x80) === 0 || crc32Mpeg(section) !== 0) return; // 長い形式 (CRC 付き) の正しい表だけ
        const table = section[0];
        const extension = (section[3] << 8) | section[4];
        const sectionNumber = section[6];
        let key: string | null = null;
        if (pid === PID_PAT && table === TABLE_PAT) {
            for (let pos = 8; pos + 4 <= section.length - 4; pos += 4) {
                if (((section[pos] << 8) | section[pos + 1]) === this.serviceId)
                    this.pmtPid = ((section[pos + 2] & 0x1f) << 8) | section[pos + 3];
            }
            key = 'pat';
        } else if (pid === this.pmtPid && table === TABLE_PMT && extension === this.serviceId) key = 'pmt';
        else if (pid === PID_NIT && table === TABLE_NIT_ACTUAL) key = `nit-${sectionNumber}`;
        else if (pid === PID_SDT && table === TABLE_SDT_ACTUAL) key = `sdt-${sectionNumber}`;
        else if (pid === PID_EIT && table === TABLE_EIT_PRESENT_FOLLOWING && extension === this.serviceId)
            key = `eit-${sectionNumber}`;
        else if (
            pid === PID_EIT &&
            table >= TABLE_EIT_SCHEDULE_FIRST &&
            table <= TABLE_EIT_SCHEDULE_LAST &&
            extension === this.serviceId
        ) {
            key = `eits-${table.toString(16)}-${sectionNumber.toString(16).padStart(2, '0')}`;
        } else if (pid === PID_BIT && table === TABLE_BIT) key = `bit-${sectionNumber}`;
        else if (pid === PID_CDT && table === TABLE_CDT)
            key = `cdt-${extension}-${sectionNumber}-${section.subarray(8, 24).toString('hex')}`;
        if (key === null) return;
        const previous = this.sections.get(key);
        this.totalBytes += section.length - (previous?.data.length ?? 0);
        this.sections.set(key, { data: section, at: now });
        this.dirty = true;
        while ((this.sections.size > MAX_SECTIONS || this.totalBytes > MAX_TOTAL_BYTES) && this.dropOldest()) {
            // 上限を超えたら古い番組表・ロゴから捨てる
        }
    }

    /** 上限を超えたとき、一番古い番組表 (EIT[schedule]) かロゴ (CDT) を捨てる。基本の表 (PAT・PMT・SDT など) は残す */
    private dropOldest(): boolean {
        let oldestKey: string | null = null;
        let oldestAt = Infinity;
        for (const [key, value] of this.sections) {
            if ((key.startsWith('eits-') || key.startsWith('cdt-')) && value.at < oldestAt) {
                oldestKey = key;
                oldestAt = value.at;
            }
        }
        if (oldestKey === null) return false;
        this.totalBytes -= this.sections.get(oldestKey)?.data.length ?? 0;
        this.sections.delete(oldestKey);
        return true;
    }

    /** 保存が必要な変更があったか (保存したら clearDirty) */
    public isDirty(): boolean {
        return this.dirty;
    }

    public clearDirty(): void {
        this.dirty = false;
    }

    /** ファイルへ保存する内容。再起動後の最初の再生から、覚えた表を使えるようにする */
    public exportState(): {
        serviceId: number;
        pmtPid: number | null;
        sections: Array<{ key: string; at: number; hex: string }>;
    } {
        return {
            serviceId: this.serviceId,
            pmtPid: this.pmtPid,
            sections: [...this.sections].map(([key, value]) => ({
                key,
                at: value.at,
                hex: value.data.toString('hex'),
            })),
        };
    }

    /** 保存した内容を読む。CRC が合わない・上限を超える・形式が違うものは捨てる */
    public importState(state: { pmtPid?: unknown; sections?: unknown }): void {
        if (typeof state.pmtPid === 'number') this.pmtPid = state.pmtPid;
        if (!Array.isArray(state.sections)) return;
        for (const entry of state.sections as Array<{ key?: unknown; at?: unknown; hex?: unknown }>) {
            if (typeof entry.key !== 'string' || typeof entry.at !== 'number' || typeof entry.hex !== 'string')
                continue;
            const data = Buffer.from(entry.hex, 'hex');
            if (data.length < 8 || data.length > 4096 || crc32Mpeg(data) !== 0) continue;
            if (this.sections.size >= MAX_SECTIONS || this.totalBytes + data.length > MAX_TOTAL_BYTES) break;
            this.sections.set(entry.key, { data, at: entry.at });
            this.totalBytes += data.length;
        }
    }

    /** 覚えているロゴのデータ (CDT) があるか */
    public hasCdt(): boolean {
        return [...this.sections.keys()].some(key => key.startsWith('cdt-'));
    }

    /**
     * 新しい接続の先頭へ付ける TS パケット列。PAT → PMT → SDT → NIT → 現在時刻 (TDT) → EIT → BIT → CDT の順。
     * 現在と次の番組 (EIT) は 30 秒以内に受け取ったものだけ使う。連続性カウンタは 0 から数え直す
     */
    public buildPrefix(now: number, counters: Map<number, number> = new Map()): Buffer {
        const keys = [...this.sections.keys()];
        const pick = (prefix: string): string[] => keys.filter(key => key.startsWith(prefix)).sort();
        const out: Buffer[] = [];
        const add = (pid: number, section: Buffer): void => {
            out.push(...packetizeSection(pid, section, counters));
        };
        const addStored = (key: string): void => {
            const stored = this.sections.get(key);
            if (stored === undefined) return;
            if (key.startsWith('eit-') && now - stored.at > EIT_MAX_AGE_MS) return;
            const pid = this.pidOf(key);
            const section = this.normalize ? normalizeSection(pid, stored.data, this.serviceId) : stored.data;
            if (section !== null) add(pid, section);
        };
        for (const key of ['pat', 'pmt']) addStored(key);
        add(PID_TDT, buildTdt(now)); // 時刻は保管せず、そのときの日本時間を作る (古い時刻を送らない)
        for (const prefix of ['sdt-', 'nit-', 'eit-']) pick(prefix).forEach(addStored);
        // 番組表 (EIT[schedule]): 古すぎるものは使わず、大きさの上限までにする (番組の詳しい説明が早く出る)
        let scheduleBytes = 0;
        for (const key of pick('eits-')) {
            const stored = this.sections.get(key);
            if (
                stored === undefined ||
                now - stored.at > EIT_SCHEDULE_MAX_AGE_MS ||
                scheduleBytes + stored.data.length > MAX_SCHEDULE_PREFIX_BYTES
            )
                continue;
            scheduleBytes += stored.data.length;
            addStored(key);
        }
        for (const prefix of ['bit-', 'cdt-']) pick(prefix).forEach(addStored);
        return Buffer.concat(out);
    }

    /** SDT から、対象サービスのサービス記述子 (局名など) を取り出す */
    private serviceDescriptor(): { whole: Buffer; originalNetworkId: number } | null {
        for (const [key, stored] of this.sections) {
            if (!key.startsWith('sdt-')) continue;
            const section = stored.data;
            const originalNetworkId = (section[8] << 8) | section[9];
            for (let pos = 11; pos + 5 <= section.length - 4;) {
                const loop = 5 + (((section[pos + 3] & 0x0f) << 8) | section[pos + 4]);
                if (((section[pos] << 8) | section[pos + 1]) === this.serviceId) {
                    const found = splitDescriptors(section.subarray(pos + 5, pos + loop)).find(
                        d => d.tag === DESC_SERVICE,
                    );
                    if (found !== undefined) return { whole: found.whole, originalNetworkId };
                }
                pos += loop;
            }
        }
        return null;
    }

    /** NIT から、TS 情報記述子 (リモコン番号・局名) を取り出す */
    private tsInformationDescriptor(): Buffer | null {
        for (const [key, stored] of this.sections) {
            if (!key.startsWith('nit-')) continue;
            const section = stored.data;
            const networkLoop = ((section[8] & 0x0f) << 8) | section[9];
            let pos = 10 + networkLoop + 2;
            while (pos + 6 <= section.length - 4) {
                const loop = ((section[pos + 4] & 0x0f) << 8) | section[pos + 5];
                const found = splitDescriptors(section.subarray(pos + 6, pos + 6 + loop)).find(
                    d => d.tag === DESC_TS_INFORMATION,
                );
                if (found !== undefined) return found.whole;
                pos += 6 + loop;
            }
        }
        return null;
    }

    /**
     * SIT (選択情報表、PID 0x1f) を作る。現在の番組の記述子 (EIT の現在の番組と同じもの) と、サービス記述子 (局名)、
     * 部分 TS の時刻を、サービスのループへ並べる。現在の番組 (30 秒以内に受け取ったもの) が無ければ null
     */
    public buildSit(now: number): Buffer | null {
        const eit = this.sections.get('eit-0');
        if (eit === undefined || now - eit.at > EIT_MAX_AGE_MS) return null;
        const event = eit.data;
        if (14 + 12 > event.length - 4) return null; // 現在の番組が空
        const eventLoop = ((event[24] & 0x0f) << 8) | event[25];
        const eventDescriptors = splitDescriptors(event.subarray(26, 26 + eventLoop));
        const service = this.serviceDescriptor();
        const originalNetworkId = service?.originalNetworkId ?? (event[10] << 8) | event[11];
        const tsInformation = this.tsInformationDescriptor();

        const networkIdentification = Buffer.concat([
            Buffer.from(`JPN${mediaTypeOf(originalNetworkId)}`, 'latin1'),
            Buffer.from([originalNetworkId >> 8, originalNetworkId & 0xff]),
        ]);
        const transmission = Buffer.concat([
            descriptor(DESC_PARTIAL_TS, PARTIAL_TS_DESCRIPTOR_DATA),
            descriptor(DESC_NETWORK_IDENTIFICATION, networkIdentification),
            ...(tsInformation === null ? [] : [tsInformation]),
        ]);
        // 部分 TS の時刻記述子: 版 0、番組の開始時刻 (5)、長さ (3)、オフセット 0 (3)、フラグ (他の記述子あり、JST 時刻なし)
        const partialTime = descriptor(
            DESC_PARTIAL_TS_TIME,
            Buffer.concat([
                Buffer.from([0x00]),
                event.subarray(16, 21),
                event.subarray(21, 24),
                Buffer.from([0x00, 0x00, 0x00, 0xfa]),
            ]),
        );
        const withoutCopyControl = eventDescriptors.filter(d => d.tag !== DESC_DIGITAL_COPY_CONTROL).map(d => d.whole); // コピー制御は PMT にある
        let serviceLoop = Buffer.concat([
            partialTime,
            ...(service === null ? [] : [service.whole]),
            ...withoutCopyControl,
        ]);
        const fixed = 10 + transmission.length + 4 + 4;
        if (fixed + serviceLoop.length > SIT_MAX_BYTES) {
            // 大きすぎるときは、拡張形式イベント (長い説明) から減らす
            const smaller = eventDescriptors
                .filter(d => d.tag !== DESC_DIGITAL_COPY_CONTROL && d.tag !== 0x4e)
                .map(d => d.whole);
            const kept = [partialTime, ...(service === null ? [] : [service.whole]), ...smaller];
            serviceLoop = Buffer.concat(kept);
            if (fixed + serviceLoop.length > SIT_MAX_BYTES) return null;
        }
        const length = 7 + transmission.length + 4 + serviceLoop.length + 4;
        return sealSection(
            Buffer.concat([
                Buffer.from([TABLE_SIT, 0xf0 | ((length >> 8) & 0x0f), length & 0xff, 0xff, 0xff, 0xc1, 0x00, 0x00]),
                Buffer.from([0xf0 | ((transmission.length >> 8) & 0x0f), transmission.length & 0xff]),
                transmission,
                Buffer.from([
                    this.serviceId >> 8,
                    this.serviceId & 0xff,
                    0x80 | ((serviceLoop.length >> 8) & 0x0f),
                    serviceLoop.length & 0xff,
                ]),
                serviceLoop,
            ]),
        );
    }

    /** SIT 形式の先頭: PAT (プログラム 0 = SIT) → PMT → SIT。SDT・EIT・時刻などは付けない */
    public buildSitPrefix(now: number, counters: Map<number, number> = new Map()): Buffer {
        const out: Buffer[] = [];
        const pat = this.sections.get('pat');
        const sitPat = pat === undefined ? null : buildSitPat(pat.data, this.serviceId);
        if (sitPat !== null) out.push(...packetizeSection(PID_PAT, sitPat, counters));
        const pmt = this.sections.get('pmt');
        if (pmt !== undefined && this.pmtPid !== null) out.push(...packetizeSection(this.pmtPid, pmt.data, counters));
        const sit = this.buildSit(now);
        if (sit !== null) out.push(...packetizeSection(PID_SIT, sit, counters));
        return Buffer.concat(out);
    }

    /** 覚えているロゴ (CDT) のパケット列。呼ぶたびに PID 0x29 の連続性カウンタを進める */
    public buildCdt(counters: Map<number, number>): Buffer {
        const out: Buffer[] = [];
        for (const [key, stored] of [...this.sections.entries()].sort(([a], [b]) => a.localeCompare(b))) {
            if (key.startsWith('cdt-')) out.push(...packetizeSection(PID_CDT, stored.data, counters));
        }
        return Buffer.concat(out);
    }

    private pidOf(key: string): number {
        if (key === 'pat') return PID_PAT;
        if (key === 'pmt') return this.pmtPid ?? 0x1fff;
        if (key.startsWith('nit-')) return PID_NIT;
        if (key.startsWith('sdt-')) return PID_SDT;
        if (key.startsWith('eit-') || key.startsWith('eits-')) return PID_EIT;
        if (key.startsWith('bit-')) return PID_BIT;
        return PID_CDT;
    }
}

// ---- SIT (選択情報表) 形式: Panasonic のレコーダーが REGZA へ送る「部分 TS」の形 ----
// Panasonic の TS には SDT・EIT・NIT・TOT がなく、番組情報は PID 0x1f の SIT (table_id 0x7f) に入っている。
// PAT のプログラム 0 が SIT の PID を指し、SIT のサービスのループに、現在の番組の記述子 (EIT と同じもの) が並ぶ
export const PID_SIT = 0x001f;
const TABLE_SIT = 0x7f;
const DESC_PARTIAL_TS = 0x63;
const DESC_NETWORK_IDENTIFICATION = 0xc2;
const DESC_PARTIAL_TS_TIME = 0xc3;
const DESC_TS_INFORMATION = 0xcd;
const DESC_SERVICE = 0x48;
const DESC_DIGITAL_COPY_CONTROL = 0xc1;
// 部分 TS 記述子の中身 (Panasonic の実機と同じ値: 最大レート 3.3MB/s 相当、他は規定なし)
const PARTIAL_TS_DESCRIPTOR_DATA = Buffer.from([0xc1, 0x04, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff]);
const SIT_MAX_BYTES = 4096;
/** SIT 形式で配信から取り除く SI の PID (NIT・SDT・EIT・RST・TDT/TOT・BIT・CDT) */
const SIT_DROP_PIDS = new Set([PID_NIT, PID_SDT, PID_EIT, 0x0013, PID_TDT, PID_BIT, PID_CDT]);

const descriptor = (tag: number, data: Buffer): Buffer => Buffer.concat([Buffer.from([tag, data.length]), data]);

/** 記述子の並び (tag, length, data...) を取り出す。壊れていたら、そこまでを返す */
const splitDescriptors = (bytes: Buffer): Array<{ tag: number; whole: Buffer }> => {
    const out: Array<{ tag: number; whole: Buffer }> = [];
    for (let pos = 0; pos + 2 <= bytes.length;) {
        const end = pos + 2 + bytes[pos + 1];
        if (end > bytes.length) break;
        out.push({ tag: bytes[pos], whole: bytes.subarray(pos, end) });
        pos = end;
    }
    return out;
};

/** original_network_id から、ネットワーク識別記述子の種別 (TB: 地上波、BS、CS) */
const mediaTypeOf = (originalNetworkId: number): string =>
    originalNetworkId === 4 ? 'BS' : [6, 7, 10].includes(originalNetworkId) ? 'CS' : 'TB';

const RUNNING_STATUS_NOT_RUNNING = 1;
const RUNNING_STATUS_RUNNING = 4;

/** CRC-32 を末尾に付け直す。section[1..2] の長さは、すでに CRC 込みの長さになっていること */
const sealSection = (body: Buffer): Buffer => {
    const out = Buffer.alloc(body.length + 4);
    body.copy(out);
    out.writeUInt32BE(crc32Mpeg(body), body.length);
    return out;
};

/**
 * 放送波の SI を「1 サービスだけの TS」の形に整える (Panasonic のレコーダーが作り直した TS に合わせる)。
 * - SDT: 対象サービスだけを残す。他のサービスや他の TS の SDT・BAT は捨てる
 * - EIT: 対象サービスの表だけを残し、現在の番組 (section 0) を実行中 (4)、次の番組 (section 1) を未実行 (1) にする
 * - それ以外の表はそのまま
 * 捨てる場合は null。CRC は付け直す
 */
export const normalizeSection = (pid: number, section: Buffer, serviceId: number): Buffer | null => {
    if (pid === PID_SDT) {
        if (section[0] !== TABLE_SDT_ACTUAL) return null;
        const loops: Buffer[] = [];
        let pos = 11;
        while (pos + 5 <= section.length - 4) {
            const loopLength = 5 + (((section[pos + 3] & 0x0f) << 8) | section[pos + 4]);
            if (pos + loopLength > section.length - 4) return null;
            if (((section[pos] << 8) | section[pos + 1]) === serviceId)
                loops.push(section.subarray(pos, pos + loopLength));
            pos += loopLength;
        }
        if (loops.length === 0) return null;
        const body = Buffer.concat([section.subarray(0, 11), ...loops]);
        const length = body.length - 3 + 4;
        body[1] = (section[1] & 0xf0) | ((length >> 8) & 0x0f);
        body[2] = length & 0xff;
        return sealSection(body);
    }
    if (pid === PID_EIT) {
        const table = section[0];
        if (table === TABLE_EIT_PRESENT_FOLLOWING) {
            if (((section[3] << 8) | section[4]) !== serviceId) return null;
            const body = Buffer.from(section.subarray(0, section.length - 4));
            const status = section[6] === 0 ? RUNNING_STATUS_RUNNING : RUNNING_STATUS_NOT_RUNNING;
            let pos = 14;
            while (pos + 12 <= body.length) {
                body[pos + 10] = (body[pos + 10] & 0x1f) | (status << 5);
                pos += 12 + (((body[pos + 10] & 0x0f) << 8) | body[pos + 11]);
            }
            return sealSection(body);
        }
        if (
            table >= TABLE_EIT_SCHEDULE_FIRST &&
            table <= TABLE_EIT_SCHEDULE_LAST &&
            ((section[3] << 8) | section[4]) === serviceId
        )
            return section;
        return null; // 別の TS (0x4f, 0x60〜) や別のサービスの EIT は付けない
    }
    return section;
};

/** PAT を「プログラム 0 = SIT の PID、対象サービス = その PMT」だけの形にする (Panasonic の PAT と同じ)。CRC は付け直す */
export const buildSitPat = (section: Buffer, serviceId: number): Buffer | null => {
    let pmtPid: number | null = null;
    for (let pos = 8; pos + 4 <= section.length - 4; pos += 4) {
        if (((section[pos] << 8) | section[pos + 1]) === serviceId)
            pmtPid = ((section[pos + 2] & 0x1f) << 8) | section[pos + 3];
    }
    if (pmtPid === null) return null;
    const body = Buffer.concat([
        section.subarray(0, 8),
        Buffer.from([
            0x00,
            0x00,
            0xe0 | (PID_SIT >> 8),
            PID_SIT & 0xff,
            serviceId >> 8,
            serviceId & 0xff,
            0xe0 | (pmtPid >> 8),
            pmtPid & 0xff,
        ]),
    ]);
    const length = body.length - 3 + 4;
    body[1] = (section[1] & 0xf0) | ((length >> 8) & 0x0f);
    body[2] = length & 0xff;
    return sealSection(body);
};

/**
 * 流れてくる TS の SDT・EIT のパケットを取り除き、整えた表を作り直して同じ位置へ入れる (映像などのパケットはそのまま)。
 * 連続性カウンタは、先頭へ付けた表と共通の counters で数える
 */
export class DlnaSiRewriter {
    private readonly buffers = new Map<number, Buffer>();

    /**
     * @param sit: boolean true で SIT 形式 (Panasonic と同じ部分 TS): NIT・SDT・EIT・時刻・BIT・CDT のパケットを取り除き、
     *     PAT のプログラム 0 を SIT の PID へ付け替える。false は放送波の SI を 1 サービス分に整える
     */
    constructor(
        private readonly serviceId: number,
        private readonly counters: Map<number, number>,
        private readonly sit = false,
    ) {}

    public process(bytes: Buffer): Buffer {
        const out: Buffer[] = [];
        let copyFrom = 0;
        for (let offset = 0; offset + TS_PACKET_SIZE <= bytes.length; offset += TS_PACKET_SIZE) {
            const pid = ((bytes[offset + 1] & 0x1f) << 8) | bytes[offset + 2];
            const handled = this.sit ? pid === PID_PAT || SIT_DROP_PIDS.has(pid) : pid === PID_SDT || pid === PID_EIT;
            if (!handled) continue;
            if (offset > copyFrom) out.push(bytes.subarray(copyFrom, offset));
            copyFrom = offset + TS_PACKET_SIZE;
            if (this.sit && pid !== PID_PAT) continue; // 取り除くだけ
            for (const section of this.collect(pid, bytes, offset)) {
                const normalized = this.sit
                    ? buildSitPat(section, this.serviceId)
                    : normalizeSection(pid, section, this.serviceId);
                if (normalized !== null) out.push(...packetizeSection(pid, normalized, this.counters));
            }
        }
        if (copyFrom < bytes.length) out.push(bytes.subarray(copyFrom));
        return Buffer.concat(out);
    }

    /** 1 パケットを読み、完成した表を返す (表は複数のパケットにまたがり、1 パケットに複数の表の切れ目が入ることもある) */
    private collect(pid: number, bytes: Buffer, offset: number): Buffer[] {
        if ((bytes[offset + 1] & 0x80) !== 0) return [];
        const adaptation = (bytes[offset + 3] >> 4) & 0x3;
        if ((adaptation & 0x1) === 0) return [];
        let start = offset + 4;
        if (adaptation & 0x2) start += 1 + bytes[offset + 4];
        if (start >= offset + TS_PACKET_SIZE) return [];
        const payload = bytes.subarray(start, offset + TS_PACKET_SIZE);
        let buffer = this.buffers.get(pid) ?? Buffer.alloc(0);
        const sections: Buffer[] = [];
        const drain = (): void => {
            while (buffer.length >= 3) {
                if (buffer[0] === 0xff) {
                    buffer = Buffer.alloc(0);
                    return;
                }
                const length = 3 + (((buffer[1] & 0x0f) << 8) | buffer[2]);
                if (buffer.length < length) return;
                const section = Buffer.from(buffer.subarray(0, length));
                if ((section[1] & 0x80) !== 0 && crc32Mpeg(section) === 0) sections.push(section);
                buffer = buffer.subarray(length);
            }
        };
        if (bytes[offset + 1] & 0x40) {
            const pointer = payload[0];
            if (1 + pointer <= payload.length) {
                buffer = Buffer.concat([buffer, payload.subarray(1, 1 + pointer)]);
                drain();
                buffer = Buffer.from(payload.subarray(1 + pointer));
            } else {
                buffer = Buffer.alloc(0);
            }
        } else if (buffer.length > 0) {
            buffer = Buffer.concat([buffer, payload]);
        }
        drain();
        this.buffers.set(pid, Buffer.from(buffer));
        return sections;
    }
}

/** 表 (セクション) を TS パケットに分ける。先頭パケットはポインタフィールド 0、余りは 0xFF で埋める */
export const packetizeSection = (pid: number, section: Buffer, counters: Map<number, number>): Buffer[] => {
    const packets: Buffer[] = [];
    const data = Buffer.concat([Buffer.from([0x00]), section]);
    for (let offset = 0; offset < data.length; offset += TS_PACKET_SIZE - 4) {
        const packet = Buffer.alloc(TS_PACKET_SIZE, 0xff);
        const counter = counters.get(pid) ?? 0;
        counters.set(pid, (counter + 1) & 0x0f);
        packet[0] = 0x47;
        packet[1] = ((offset === 0 ? 0x40 : 0x00) | (pid >> 8)) & 0xff;
        packet[2] = pid & 0xff;
        packet[3] = 0x10 | counter;
        data.copy(packet, 4, offset, Math.min(data.length, offset + TS_PACKET_SIZE - 4));
        packets.push(packet);
    }
    return packets;
};

const toBcd = (value: number): number => ((Math.floor(value / 10) % 10) << 4) | (value % 10);

/** 現在時刻 (日本時間) の TDT (時刻日付表)。CRC は持たない短い形式 */
export const buildTdt = (nowMs: number): Buffer => {
    const jst = new Date(nowMs + JST_OFFSET_MS);
    const modifiedJulianDay = Math.floor((nowMs + JST_OFFSET_MS) / 86400000) + 40587;
    return Buffer.from([
        0x70,
        0x70,
        0x05,
        (modifiedJulianDay >> 8) & 0xff,
        modifiedJulianDay & 0xff,
        toBcd(jst.getUTCHours()),
        toBcd(jst.getUTCMinutes()),
        toBcd(jst.getUTCSeconds()),
    ]);
};
