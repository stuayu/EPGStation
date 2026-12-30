// KonomiTV (MIT, Copyright (c) 2021-2026 tsukumi) の CtrlCmdUtil を移植した
// EDCB (EpgTimerSrv) CtrlCmd バイナリプロトコルのリトルエンディンコーデック。
// 参照: ref/CtrlCmdUtil.py の __writeByte/__readByte 等のプリミティブ群。
// フィールドの順序・型・サイズは参照実装と一致させること。

/** コーデックの読み書きに失敗したときに投げるエラー */
export class CtrlCmdCodecError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'CtrlCmdCodecError';
    }
}

/** EDCB の日付は OS のタイムゾーンに関わらず常に UTC+9 (参照: CtrlCmdUtil.TZ) */
export const EDCB_JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 読み取った日付が不正なときや既定値に使う UNIX エポックの UnixtimeMS (参照: UNIX_EPOCH) */
export const EDCB_UNIX_EPOCH_MS = 0;

/** SYSTEMTIME の日付部 (曜日フィールドを除く)。参照実装の書き側と同じ項目 */
export interface EdcbSystemTimeParts {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
}

/**
 * EDCB の SYSTEMTIME 相当の値を曜日フィールド込みで表す。
 * 曜日はこのリポジトリの計算ではなく参照実装と同じ
 * (Python の isoweekday() % 7。日曜 0、月曜 1 ～ 土曜 6) にする。
 */
export interface EdcbSystemTime extends EdcbSystemTimeParts {
    dayOfWeek: number;
}

/**
 * UnixtimeMS を EDCB の SYSTEMTIME 成分へ変換する。
 * サーバのローカルタイムゾーンに依存せず、UTC に +9 して getUTC* を使う。
 * 参照実装の曜日計算 (isoweekday() % 7) は JS の getUTCDay() と同じ値になる。
 * @param unixMs: number Unix エポックからのミリ秒
 * @return EdcbSystemTime JST 基準の成分
 */
export const edcbUnixMsToSystemTime = (unixMs: number): EdcbSystemTime => {
    if (!Number.isFinite(unixMs)) {
        return edcbUnixMsToSystemTime(EDCB_UNIX_EPOCH_MS);
    }
    const d = new Date(unixMs + EDCB_JST_OFFSET_MS);
    return {
        year: d.getUTCFullYear(),
        month: d.getUTCMonth() + 1,
        dayOfWeek: d.getUTCDay(),
        day: d.getUTCDate(),
        hour: d.getUTCHours(),
        minute: d.getUTCMinutes(),
        second: d.getUTCSeconds(),
    };
};

/** 月ごとの日数 (うるう年を含む)。不正な年は 31 として扱う検証用に返す */
const daysInMonth = (year: number, month: number): number => {
    switch (month) {
        case 1:
        case 3:
        case 5:
        case 7:
        case 8:
        case 10:
        case 12:
            return 31;
        case 4:
        case 6:
        case 9:
        case 11:
            return 30;
        case 2:
            return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
        default:
            return 0;
    }
};

/**
 * EDCB の SYSTEMTIME 成分を UnixtimeMS へ変換する。
 * 成分が不正なときは参照実装 (__readSystemTime の例外時) と同じく UNIX エポックを返す。
 * @param parts: EdcbSystemTime JST 基準の成分
 * @return number UnixtimeMS
 */
export const edcbSystemTimeToUnixMs = (parts: EdcbSystemTimeParts): number => {
    const { year, month, day, hour, minute, second } = parts;
    const maxDay = daysInMonth(year, month);
    if (
        year < 1 ||
        year > 9999 ||
        month < 1 ||
        month > 12 ||
        day < 1 ||
        day > maxDay ||
        hour > 23 ||
        minute > 59 ||
        second > 59
    ) {
        return EDCB_UNIX_EPOCH_MS;
    }
    // Date.UTC は年 0～99 を 1900+年 と誤認するため、必要なら補正する
    let ms = Date.UTC(year, month - 1, day, hour, minute, second);
    if (year < 100) {
        const d = new Date(ms);
        d.setUTCFullYear(year);
        ms = d.getTime();
    }
    return ms - EDCB_JST_OFFSET_MS;
};

/**
 * リトルエンディンのライター。参照実装の __write* 系と同一の出力を作る。
 * 範囲外値 (例如 ushort に 65536) は Buffer の書き込みで例外になる。
 */
export class CtrlCmdWriter {
    private buf: Buffer;
    private len = 0;

    constructor(capacity = 256) {
        this.buf = Buffer.allocUnsafe(Math.max(capacity, 16));
    }

    /** 書き込んだバイト数 */
    get length(): number {
        return this.len;
    }

    private ensure(n: number): void {
        if (this.len + n <= this.buf.length) {
            return;
        }
        let cap = this.buf.length;
        while (cap < this.len + n) {
            cap *= 2;
        }
        const next = Buffer.allocUnsafe(cap);
        this.buf.copy(next, 0, 0, this.len);
        this.buf = next;
    }

    writeByte(v: number): void {
        if (!Number.isInteger(v) || v < 0 || v > 255) {
            throw new CtrlCmdCodecError(`CtrlCmdWriter: byte 範囲外 ${v}`);
        }
        this.ensure(1);
        this.buf[this.len++] = v;
    }

    writeUshort(v: number): void {
        this.ensure(2);
        this.buf.writeUIntLE(v, this.len, 2);
        this.len += 2;
    }

    writeInt(v: number): void {
        this.ensure(4);
        this.buf.writeIntLE(v, this.len, 4);
        this.len += 4;
    }

    writeUint(v: number): void {
        this.ensure(4);
        this.buf.writeUIntLE(v, this.len, 4);
        this.len += 4;
    }

    writeLong(v: bigint): void {
        this.ensure(8);
        this.buf.writeBigInt64LE(v, this.len);
        this.len += 8;
    }

    writeRaw(b: Buffer): void {
        this.ensure(b.length);
        b.copy(this.buf, this.len);
        this.len += b.length;
    }

    /**
     * 参照実装の __writeString と同じ形式: 長さ前置 (6 + UTF-16LE バイト数)、
     * 本体、NUL (ushort 0)。
     * @param v: string
     */
    writeString(v: string): void {
        const vv = Buffer.from(v, 'utf16le');
        this.writeInt(6 + vv.length);
        this.writeRaw(vv);
        this.writeUshort(0);
    }

    /**
     * 参照実装の __writeSystemTime と同じ形式: 年・月・曜日・日・時・分・秒・毫秒
     * (すべて ushort)。曜日は参照と同じ計算 (日曜 0、月曜 1 ～ 土曜 6)。
     * @param unixMs: number JST 基準の時刻
     */
    writeSystemTime(unixMs: number): void {
        const v = edcbUnixMsToSystemTime(unixMs);
        this.writeUshort(v.year);
        this.writeUshort(v.month);
        this.writeUshort(v.dayOfWeek);
        this.writeUshort(v.day);
        this.writeUshort(v.hour);
        this.writeUshort(v.minute);
        this.writeUshort(v.second);
        this.writeUshort(0);
    }

    /**
     * 構造体・ベクトルの先頭に置く長さ前置のプレースホルダ (int 0) を書き、
     *  その位置を返す。参照実装の pos = len(buf); __writeInt(buf, 0) に対応する。
     * @return number 前置の位置
     */
    reserveLengthPlaceholder(): number {
        const pos = this.len;
        this.writeInt(0);
        return pos;
    }

    /** reserveLengthPlaceholder() が返した位置に長さを後から書き込む */
    patchLength(pos: number, v: number): void {
        this.buf.writeIntLE(v, pos, 4);
    }

    /**
     * 参照実装の __writeVector と同じ形式: 長さ前置・要素数・要素列。
     * @param writeElement: (w: CtrlCmdWriter, e: T) => void
     * @param v: T[]
     */
    writeVector<T>(writeElement: (w: CtrlCmdWriter, e: T) => void, v: T[]): void {
        const pos = this.reserveLengthPlaceholder();
        this.writeInt(v.length);
        for (const e of v) {
            writeElement(this, e);
        }
        this.patchLength(pos, this.len - pos);
    }

    /** 書き込み位置から切り出したバッファを返す (内部バッファは使い回すため複製する) */
    toBuffer(): Buffer {
        return Buffer.from(this.buf.subarray(0, this.len));
    }
}

/**
 * リトルエンディンのリーダ。参照実装の __read* 系と同じ範囲検査をする。
 * 範囲外読み取り・不正サイズは CtrlCmdCodecError (無限ループや巨大確保をしない)。
 */
export class CtrlCmdReader {
    private pos = 0;
    private end: number;
    private readonly limitStack: number[] = [];

    /**
     * @param data: Buffer 読み取り対象
     * @param end: number 有効範囲の終端 (省略時はバッファ全体)
     */
    constructor(
        private readonly data: Buffer,
        end?: number,
    ) {
        this.end = end ?? data.length;
    }

    /** 現在の読み取り位置 */
    get position(): number {
        return this.pos;
    }

    /** 現在の境界まで残りのバイト数 */
    get remaining(): number {
        return this.end - this.pos;
    }

    private need(n: number): void {
        if (this.end - this.pos < n) {
            throw new CtrlCmdCodecError(`CtrlCmdReader: ${n} バイト必要だが残り ${this.end - this.pos} バイト`);
        }
    }

    readByte(): number {
        this.need(1);
        return this.data[this.pos++];
    }

    readUshort(): number {
        this.need(2);
        const v = this.data.readUIntLE(this.pos, 2);
        this.pos += 2;
        return v;
    }

    readInt(): number {
        this.need(4);
        const v = this.data.readIntLE(this.pos, 4);
        this.pos += 4;
        return v;
    }

    readUint(): number {
        this.need(4);
        const v = this.data.readUIntLE(this.pos, 4);
        this.pos += 4;
        return v;
    }

    readLong(): bigint {
        this.need(8);
        const v = this.data.readBigInt64LE(this.pos);
        this.pos += 8;
        return v;
    }

    /** 現在位置から n バイト読んで進める (構造体内的の未知バイトの保持に使う) */
    readRaw(n: number): Buffer {
        this.need(n);
        const b = Buffer.from(this.data.subarray(this.pos, this.pos + n));
        this.pos += n;
        return b;
    }

    /**
     * 参照実装の __readString と同じ形式: 長さ前置 (6 + 本体)・UTF-16LE 本体・NUL。
     * @return string
     */
    readString(): string {
        const vs = this.readInt();
        if (vs < 6 || this.end - this.pos < vs - 4) {
            throw new CtrlCmdCodecError(`CtrlCmdReader: 不正な文字列サイズ ${vs}`);
        }
        const byteLen = vs - 6;
        if (byteLen % 2 !== 0) {
            throw new CtrlCmdCodecError(`CtrlCmdReader: 文字列バイト数が奇数 ${byteLen}`);
        }
        const s = this.data.toString('utf16le', this.pos, this.pos + byteLen);
        this.pos += vs - 4;
        return s;
    }

    /**
     * 参照実装の __readSystemTime と同じ形式: 年・月・曜日・日・時・分・秒・毫秒
     * (各 ushort、計 16 バイト)。曜日と毫秒は無視する。不正な日付は UNIX エポック。
     * @return number UnixtimeMS
     */
    readSystemTime(): number {
        this.need(16);
        const parts: EdcbSystemTimeParts = {
            year: this.data.readUIntLE(this.pos, 2),
            month: this.data.readUIntLE(this.pos + 2, 2),
            day: this.data.readUIntLE(this.pos + 6, 2),
            hour: this.data.readUIntLE(this.pos + 8, 2),
            minute: this.data.readUIntLE(this.pos + 10, 2),
            second: this.data.readUIntLE(this.pos + 12, 2),
        };
        this.pos += 16;
        return edcbSystemTimeToUnixMs(parts);
    }

    /**
     * 構造体の先頭の長さ前置を読み、構造体の終端位置を返す
     * (参照実装の __readStructIntro)。終端位置自体は移動しない。
     * @return number 構造体の終端位置
     */
    readStructIntro(): number {
        const vs = this.readInt();
        if (vs < 4 || this.end - this.pos < vs - 4) {
            throw new CtrlCmdCodecError(`CtrlCmdReader: 不正な構造体サイズ ${vs}`);
        }
        return this.pos + vs - 4;
    }

    /**
     * 参照実装の __readVector と同じ形式: 長さ前置・要素数・要素列。
     * 要素の読み取りはベクトル本体の境界内で行い、終端で位置を戻す。
     * @param readElement: (r: CtrlCmdReader) => T
     * @return T[]
     */
    readVector<T>(readElement: (r: CtrlCmdReader) => T): T[] {
        const vs = this.readInt();
        const vc = this.readInt();
        if (vs < 8 || vc < 0 || this.end - this.pos < vs - 8) {
            throw new CtrlCmdCodecError(`CtrlCmdReader: 不正なベクトルサイズ ${vs} 要素数 ${vc}`);
        }
        // 参照実装と同じく、読み取り終端はベクトル本体の終端 (位置 + vs - 8)
        const innerEnd = this.pos + vs - 8;
        this.pushLimit(innerEnd);
        const items: T[] = [];
        for (let i = 0; i < vc; i++) {
            items.push(readElement(this));
        }
        this.popLimit();
        this.pos = innerEnd;
        return items;
    }

    /** 現在位置を構文スコープの終端へ移す (未知バイトの読み飛ばし) */
    skipTo(pos: number): void {
        if (pos < this.pos || pos > this.end) {
            throw new CtrlCmdCodecError(`CtrlCmdReader: 不正なスキップ先 ${pos}`);
        }
        this.pos = pos;
    }

    /** 直前の読み取りを取り消す (省略可能な構造体の前置を読み直したい場合に使う) */
    rewind(n: number): void {
        if (n < 0 || this.pos - n < 0) {
            throw new CtrlCmdCodecError(`CtrlCmdReader: 不正な巻き戻し ${n}`);
        }
        this.pos -= n;
    }

    /** 読み取り境界を締める (構造体・ベクトルの本体境界)。前の境界は積む */
    pushLimit(end: number): void {
        if (end < this.pos || end > this.end) {
            throw new CtrlCmdCodecError(`CtrlCmdReader: 不正な境界 ${end}`);
        }
        this.limitStack.push(this.end);
        this.end = end;
    }

    /** 読み取り境界を 1 段戻す */
    popLimit(): void {
        const end = this.limitStack.pop();
        if (end === undefined) {
            throw new CtrlCmdCodecError('CtrlCmdReader: 境界スタックが空');
        }
        this.end = end;
    }
}
