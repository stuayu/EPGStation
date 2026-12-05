import { Transform, TransformCallback } from 'node:stream';

/** MPEG-2 TS のパケット長 (188) と、先頭に 4 バイトの時刻を付けた BDAV 形式 (192) */
const PACKET_188 = 188;
const PACKET_192 = 192;
const SYNC_BYTE = 0x47;
/**
 * パケット長を決められないまま溜めてよい上限 (バイト)。超えたら TS ではないとみなして、そのまま流す。
 * TS は先頭のごみを含めても 1.5 KB ほどで判定できる
 */
const MAX_PREBUFFER = 16 * 1024;

/**
 * 外部機器 (DLNA 録画機) の MPEG-TS を、188 バイトの通常の TS パケットへそろえる。
 * 機器は、先頭に 4 バイトの時刻 (TTS / BDAV) を付けた 192 バイトのパケットで送ってくることがある。
 * 後段の ARIB 字幕の変換 (AribSubtitleTimedMetadataTransform / AribId3Extractor) は 188 バイト固定で読むため、
 * 192 バイトのまま渡すと映像・音声のパケットが壊れ、ブロックノイズと音の欠けになる (実機の HLS で確認)。
 * 188 バイトの入力は変えずに通す。パケット長を決められないデータもそのまま通す (壊さない)。
 */
export default class TsPacketNormalizer extends Transform {
    private carry: Buffer = Buffer.alloc(0);
    /** 0 は未確定 */
    private packetSize = 0;
    private passthrough = false;

    public override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
        if (this.passthrough === true) {
            this.push(chunk);
            callback();

            return;
        }
        let data = this.carry.length === 0 ? chunk : Buffer.concat([this.carry, chunk]);
        this.carry = Buffer.alloc(0);

        for (;;) {
            if (this.packetSize === 0) {
                const detected = TsPacketNormalizer.detect(data);
                if (detected === null) {
                    // 同期が取れるまで待つ。溜まりすぎたら、変えずに流す
                    if (data.length > MAX_PREBUFFER) {
                        this.passthrough = true;
                        this.push(data);
                    } else {
                        this.carry = Buffer.from(data);
                    }
                    callback();

                    return;
                }
                this.packetSize = detected.size;
                data = data.subarray(detected.offset);
            }
            const prefix = this.packetSize === PACKET_192 ? 4 : 0;
            let offset = 0;
            let lostSync = false;
            while (offset + this.packetSize <= data.length) {
                if (data[offset + prefix] !== SYNC_BYTE) {
                    lostSync = true;
                    break;
                }
                this.push(Buffer.from(data.subarray(offset + prefix, offset + prefix + PACKET_188)));
                offset += this.packetSize;
            }
            data = data.subarray(offset);
            if (lostSync === true) {
                // 同期が崩れた。1 バイト進めて、パケット長と位置を調べ直す
                this.packetSize = 0;
                data = data.subarray(1);
                continue;
            }
            this.carry = Buffer.from(data);
            callback();

            return;
        }
    }

    public override _flush(callback: TransformCallback): void {
        // 端数 (1 パケットに満たないデータ) は、壊れた TS を作らないよう捨てる。判定できなかった溜め込みだけは流す
        if (this.packetSize === 0 && this.carry.length > 0) this.push(this.carry);
        this.carry = Buffer.alloc(0);
        callback();
    }

    /** 先頭付近から、パケット長と最初のパケットの位置を調べる。決められなければ null */
    public static detect(data: Buffer): { size: number; offset: number } | null {
        for (const size of [PACKET_188, PACKET_192]) {
            const syncAt = size === PACKET_192 ? 4 : 0;
            if (data.length < size * 6 + syncAt) continue;
            for (let offset = 0; offset < size; offset++) {
                let ok = true;
                for (let i = 0; i < 5 && ok; i++) ok = data[offset + syncAt + i * size] === SYNC_BYTE;
                if (ok) return { size, offset };
            }
        }

        return null;
    }
}
