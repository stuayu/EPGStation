const PACKET_SIZE = 188;
const SYNC_BYTE = 0x47;
const PAT_PID = 0x0000;
const PAT_TABLE_ID = 0x00;
const PMT_TABLE_ID = 0x02;
// PMT は通常 100ms 間隔で届く。これを超えて溜まるなら PAT からやり直す (メモリを増やさない)
const MAX_PENDING_PACKETS = 256;

/**
 * 上流を切り替えた直後の TS を、PAT と PMT がそろうまで書かないようにする門。
 *
 * 別バックエンドの上流は途中の PES から始まることがあるため、PAT → PMT を見つけるまで
 * パケットを捨てる。PAT の後に PMT が届いたら、PAT から溜めたパケットをまとめて返す。
 * 入力は 188 byte 境界に揃えた TS パケット列 (TsPacketFramer の出力) のみ。
 * 門が開いた後は門を通さず、通常の書き込みへ戻す。
 */
export default class TsPatPmtGate {
    private state: 'pat' | 'pmt' | 'open' = 'pat';
    private pmtPids = new Set<number>();
    private pending: Buffer[] = [];
    private discardedBytes = 0;

    /** 門が開いたか (開いた後は push を通さずに書き込んでよい) */
    public isOpen(): boolean {
        return this.state === 'open';
    }

    /** 捨てたパケットの byte 数 (欠落の確認用) */
    public getDiscardedBytes(): number {
        return this.discardedBytes;
    }

    /**
     * 188 byte 境界のパケット列を通す。門が開くまでは null を返す。
     * 門が開いた回の戻り値は PAT から溜めたパケットを含む。
     * @param packets: Buffer | null TsPacketFramer の出力
     * @return Buffer | null 書き込んでよいパケット列
     */
    public push(packets: Buffer | null): Buffer | null {
        if (packets === null || packets.length === 0) return null;
        if (this.state === 'open') return packets;

        const count = Math.floor(packets.length / PACKET_SIZE);
        for (let i = 0; i < count; i++) {
            const packet = packets.subarray(i * PACKET_SIZE, (i + 1) * PACKET_SIZE);
            if (packet[0] !== SYNC_BYTE) {
                this.discard(PACKET_SIZE);
                continue;
            }
            const pid = ((packet[1] & 0x1f) << 8) | packet[2];
            const pusi = (packet[1] & 0x40) !== 0;
            if (this.state === 'pat') {
                if (pid === PAT_PID && pusi && this.readTableId(packet) === PAT_TABLE_ID) {
                    this.pmtPids = parsePatPmtPids(packet);
                    if (this.pmtPids.size > 0) {
                        this.pending = [Buffer.from(packet)];
                        this.state = 'pmt';
                    } else {
                        this.discard(PACKET_SIZE);
                    }
                } else {
                    this.discard(PACKET_SIZE);
                }
                continue;
            }

            // state === 'pmt': PAT からのパケットを溜めつつ PMT を待つ
            if (pid === PAT_PID && pusi && this.readTableId(packet) === PAT_TABLE_ID) {
                // PAT が届き直したら、そこから数え直す
                this.discard(this.pendingBytes());
                this.pmtPids = parsePatPmtPids(packet);
                this.pending = [Buffer.from(packet)];
                if (this.pmtPids.size === 0) {
                    this.state = 'pat';
                    this.discard(PACKET_SIZE);
                    this.pending = [];
                }
                continue;
            }
            this.pending.push(Buffer.from(packet));
            if (pusi && this.pmtPids.has(pid) && this.readTableId(packet) === PMT_TABLE_ID) {
                const head = Buffer.concat(this.pending);
                this.pending = [];
                this.state = 'open';
                this.pmtPids = new Set();
                // 門を開けた後の残りも、この入力の続きとして書く
                const rest = packets.subarray((i + 1) * PACKET_SIZE);
                return rest.length === 0 ? head : Buffer.concat([head, rest]);
            }
            if (this.pending.length > MAX_PENDING_PACKETS) {
                // PMT が来ないまま溜めすぎた。PAT 待ちに戻す
                this.discard(this.pendingBytes());
                this.state = 'pat';
                this.pmtPids = new Set();
            }
        }

        return null;
    }

    private pendingBytes(): number {
        return this.pending.reduce((sum, packet) => sum + packet.length, 0);
    }

    private discard(bytes: number): void {
        this.discardedBytes += bytes;
    }

    private readTableId(packet: Buffer): number | null {
        const section = payloadSectionStart(packet);
        return section === null ? null : packet[section];
    }
}

/**
 * パケットの payload 内で、PSI section の先頭 (pointer_field の直後) の位置を返す
 * @param packet: Buffer 188 byte の TS パケット
 * @return number | null payload が無いときは null
 */
function payloadSectionStart(packet: Buffer): number | null {
    const afc = (packet[3] >> 4) & 0x3;
    if ((afc & 0x1) === 0) return null;
    let offset = 4;
    if ((afc & 0x2) !== 0) offset = 5 + packet[4];
    if (offset >= PACKET_SIZE) return null;
    const pointer = packet[offset];
    const section = offset + 1 + pointer;
    return section + 8 < PACKET_SIZE ? section : null;
}

/**
 * PAT の 1 パケットから program_map_PID の集合を返す (NIT を指す program_number 0 は除く)
 * @param packet: Buffer 188 byte の PAT パケット
 * @return Set<number>
 */
export function parsePatPmtPids(packet: Buffer): Set<number> {
    const pids = new Set<number>();
    const section = payloadSectionStart(packet);
    if (section === null || packet[section] !== PAT_TABLE_ID) return pids;
    const sectionLength = ((packet[section + 1] & 0x0f) << 8) | packet[section + 2];
    const end = Math.min(section + 3 + sectionLength - 4, PACKET_SIZE);
    for (let i = section + 8; i + 4 <= end; i += 4) {
        const programNumber = (packet[i] << 8) | packet[i + 1];
        const pid = ((packet[i + 2] & 0x1f) << 8) | packet[i + 3];
        if (programNumber !== 0) pids.add(pid);
    }
    return pids;
}
