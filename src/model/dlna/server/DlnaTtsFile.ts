import { Transform, TransformCallback } from 'stream';

export const TS_PACKET = 188;
export const TTS_PACKET = 192;
const DEFAULT_BITRATE = 20_000_000;
const ATS_MODULO = 0x40000000;
const CLOCK_HZ = 27_000_000;

/** 録画 (188 バイトの TS) を、配信時に 4 バイトのタイムスタンプ付き (192 バイト) の TS として見せるための寸法と変換 */
export interface TtsLayout {
    /** 元ファイルのバイト数 */
    sourceSize: number;
    /** 見せる (192 バイト単位の) バイト数 */
    virtualSize: number;
    /** 到着時刻の刻みを決める平均ビットレート (bit/s) */
    bitrate: number;
}

/**
 * 寸法を決める。端数 (188 バイト未満) は捨てる。ビットレートは録画の長さから決め、同じ録画なら常に同じ値になる
 * @param sourceSize: number 元ファイルのバイト数
 * @param durationMs: number 録画の長さ。分からなければ 0
 * @return TtsLayout
 */
export const createTtsLayout = (sourceSize: number, durationMs: number): TtsLayout => {
    const packets = Math.floor(sourceSize / TS_PACKET);
    const bitrate =
        durationMs > 0 && sourceSize > 0 ? Math.max(1, Math.round((sourceSize * 8000) / durationMs)) : DEFAULT_BITRATE;
    return { sourceSize, virtualSize: packets * TTS_PACKET, bitrate };
};

/**
 * パケット番号 index の到着時刻 (27 MHz、30 bit)。ビットレート一定として決める。同じ index なら Range 要求でも同じ値になる
 * @param index: number
 * @param bitrate: number
 * @return number
 */
export const arrivalTimestamp = (index: number, bitrate: number): number => {
    return Math.floor((index * TS_PACKET * 8 * CLOCK_HZ) / bitrate) % ATS_MODULO;
};

export interface TtsSourceRange {
    /** 元ファイルから読む範囲 (両端を含む) */
    start: number;
    end: number;
    /** 最初のパケットの番号 */
    firstPacket: number;
    /** 変換後のバイト列のうち捨てる先頭のバイト数 */
    skip: number;
    /** 返すバイト数 */
    length: number;
}

/**
 * 見せるバイト範囲 (virtualStart..virtualEnd、両端を含む) を、元ファイルの読み出し範囲に直す
 * @param virtualStart: number
 * @param virtualEnd: number
 * @return TtsSourceRange
 */
export const mapTtsRange = (virtualStart: number, virtualEnd: number): TtsSourceRange => {
    const first = Math.floor(virtualStart / TTS_PACKET);
    const last = Math.floor(virtualEnd / TTS_PACKET);
    return {
        start: first * TS_PACKET,
        end: (last + 1) * TS_PACKET - 1,
        firstPacket: first,
        skip: virtualStart - first * TTS_PACKET,
        length: virtualEnd - virtualStart + 1,
    };
};

/**
 * 188 バイトの TS の流れを 192 バイトにする Transform。範囲の先頭を捨て、length バイトで止める。
 * 同期バイトが崩れたら (TS ではないファイル) エラーにする
 */
export class TtsTransform extends Transform {
    private tail = Buffer.alloc(0);
    private packet: number;
    private skip: number;
    private remaining: number;

    constructor(
        private readonly bitrate: number,
        range: Pick<TtsSourceRange, 'firstPacket' | 'skip' | 'length'>,
    ) {
        super();
        this.packet = range.firstPacket;
        this.skip = range.skip;
        this.remaining = range.length;
    }

    public _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
        const bytes = this.tail.length > 0 ? Buffer.concat([this.tail, chunk]) : chunk;
        const count = Math.floor(bytes.length / TS_PACKET);
        const out = Buffer.allocUnsafe(count * TTS_PACKET);
        for (let i = 0; i < count; i++) {
            if (bytes[i * TS_PACKET] !== 0x47) {
                callback(new Error('Unsupported recorded transport'));
                return;
            }
            out.writeUInt32BE(arrivalTimestamp(this.packet++, this.bitrate), i * TTS_PACKET);
            bytes.copy(out, i * TTS_PACKET + 4, i * TS_PACKET, (i + 1) * TS_PACKET);
        }
        this.tail = Buffer.from(bytes.subarray(count * TS_PACKET));
        this.emit_(out, callback);
    }

    public _flush(callback: TransformCallback): void {
        callback();
    }

    private emit_(out: Buffer, callback: TransformCallback): void {
        let data = out;
        if (this.skip > 0) {
            const drop = Math.min(this.skip, data.length);
            data = data.subarray(drop);
            this.skip -= drop;
        }
        if (data.length > this.remaining) data = data.subarray(0, this.remaining);
        this.remaining -= data.length;
        callback(null, data.length > 0 ? data : undefined);
    }
}
