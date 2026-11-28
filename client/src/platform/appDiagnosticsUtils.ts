/**
 * アプリ診断の純粋関数。Capacitor などのネイティブ依存を持たないので、Node の単体テストから直接読み込める。
 * 取得できない値は推測で埋めず、「取得不可」「計測中」などの表示用文言で返す。
 */

/** デコーダ 1 本の能力 (ネイティブ EpgsCodecs.getVideoDecoders() の 1 要素)。取得できない値は null */
export interface VideoDecoderInfo {
    mime: string;
    name: string;
    hardwareAccelerated: boolean | null;
    softwareOnly: boolean | null;
    /** hardwareAccelerated を機種名などから推定した場合 true */
    estimated: boolean;
    maxWidth: number | null;
    maxHeight: number | null;
    maxFps: number | null;
    profileLevels: { profile: number; level: number }[];
}

/** 通信量の累計 (BackgroundAudio.getStats() の戻り値) */
export interface TrafficStatsValues {
    videoBytes: number;
    audioBytes: number;
    otherBytes: number;
    audioOnly: boolean;
}

/** 通信量を 1 回読んだときの合計と時刻 */
export interface TrafficSample {
    totalBytes: number;
    atMs: number;
}

/** MPEG-2 デコーダの判定結果の区分 */
export type Mpeg2DecoderStatus = 'hardware' | 'software' | 'unknown' | 'absent' | 'unavailable';

/** MPEG-2 デコーダの表示用の判定結果 */
export interface Mpeg2DecoderSummary {
    status: Mpeg2DecoderStatus;
    label: string;
    /** 表示の tone (Vuetify の v-alert の type として使う) */
    tone: 'success' | 'warning' | 'info';
}

/** 1 MB とみなすバイト数 (1024 * 1024) */
export const BYTES_PER_MEGABYTE = 1024 * 1024;

/** 値を取得できなかったときの表示 */
export const UNAVAILABLE_LABEL = '取得不可';

/** 2 回目以降の読み取りが無く、速度をまだ計算できないときの表示 */
export const MEASURING_LABEL = '計測中';

/**
 * 値が 0 以上の有限数かどうか。
 * @param value: unknown 判定する値
 * @return boolean 0 以上の有限数なら true
 */
function isNonNegativeNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * 通信量の 3 区分を合計する。どれか 1 つでも不正な値なら null (合計を推測しない)。
 * @param stats: Pick<TrafficStatsValues, 'videoBytes' | 'audioBytes' | 'otherBytes'> 通信量
 * @return number | null 合計バイト数
 */
export function totalTrafficBytes(stats: Pick<TrafficStatsValues, 'videoBytes' | 'audioBytes' | 'otherBytes'>): number | null {
    const values = [stats.videoBytes, stats.audioBytes, stats.otherBytes];
    if (!values.every(isNonNegativeNumber)) return null;

    return values.reduce((sum, value) => sum + value, 0);
}

/**
 * バイト数を MB 表示にする。不正な値は「取得不可」。
 * @param bytes: number | null | undefined バイト数
 * @return string 表示文字列
 */
export function formatMegabytes(bytes: number | null | undefined): string {
    if (!isNonNegativeNumber(bytes)) return UNAVAILABLE_LABEL;

    return `${(bytes / BYTES_PER_MEGABYTE).toFixed(1)} MB`;
}

/**
 * 前回の読み取りとの差から平均のビットレート (Mbps) を求める。
 * 前回が無い・時刻が進んでいない・累計が減った (ネイティブ側の再起動など) 場合は null を返す。
 * @param previous: TrafficSample | null 前回の読み取り
 * @param current: TrafficSample 今回の読み取り
 * @return number | null Mbps (10^6 bit/s)
 */
export function calcMbps(previous: TrafficSample | null, current: TrafficSample): number | null {
    if (previous === null) return null;

    const elapsedMs = current.atMs - previous.atMs;
    if (!(elapsedMs > 0)) return null;

    const deltaBytes = current.totalBytes - previous.totalBytes;
    if (!isNonNegativeNumber(deltaBytes)) return null;

    const bitsPerSecond = (deltaBytes * 8) / (elapsedMs / 1000);

    return bitsPerSecond / 1_000_000;
}

/**
 * Mbps を表示にする。null は「計測中」(まだ 2 回読めていない) として扱う。
 * @param mbps: number | null Mbps
 * @return string 表示文字列
 */
export function formatMbps(mbps: number | null): string {
    if (mbps === null || !Number.isFinite(mbps)) return MEASURING_LABEL;

    return `${mbps.toFixed(2)} Mbps`;
}

/**
 * MIME が MPEG-2 のデコーダかどうか。Android の MediaCodec は video/mpeg2 を使う。
 * @param mime: string MIME 種別
 * @return boolean MPEG-2 なら true
 */
function isMpeg2Mime(mime: string): boolean {
    const normalized = mime.trim().toLowerCase();

    return normalized === 'video/mpeg2' || normalized === 'video/mpeg';
}

/**
 * MPEG-2 のハードウェアデコーダの有無を判定し、表示用の文言を返す。
 * 一覧そのものが取れなかった場合は「取得できません」、MPEG-2 のデコーダが一覧に無い場合は「見つかりません」とする。
 * @param decoders: VideoDecoderInfo[] | null デコーダ一覧 (取得できなかったときは null)
 * @return Mpeg2DecoderSummary 判定結果
 */
export function summarizeMpeg2Decoder(decoders: readonly VideoDecoderInfo[] | null): Mpeg2DecoderSummary {
    if (decoders === null) {
        return { status: 'unavailable', label: 'デコーダ情報を取得できません', tone: 'info' };
    }

    const mpeg2 = decoders.filter(decoder => isMpeg2Mime(decoder.mime));
    if (mpeg2.length === 0) {
        return { status: 'absent', label: 'MPEG-2 のデコーダは見つかりません', tone: 'warning' };
    }

    const hardware = mpeg2.find(decoder => decoder.hardwareAccelerated === true);
    if (hardware !== undefined) {
        const suffix = hardware.estimated ? '（推定）' : '';

        return { status: 'hardware', label: `ハードウェアデコーダあり${suffix}`, tone: 'success' };
    }

    if (mpeg2.some(decoder => decoder.hardwareAccelerated === false)) {
        return { status: 'software', label: 'ハードウェアデコーダなし（ソフトウェアのみ）', tone: 'warning' };
    }

    return { status: 'unknown', label: UNAVAILABLE_LABEL, tone: 'info' };
}

/**
 * ハードウェア区分の表示。推定値は「（推定）」を付け、取得できない値は「取得不可」。
 * @param decoder: VideoDecoderInfo デコーダ
 * @return string 表示文字列
 */
export function formatHardwareFlag(decoder: VideoDecoderInfo): string {
    if (decoder.hardwareAccelerated === null) return UNAVAILABLE_LABEL;

    const base = decoder.hardwareAccelerated ? 'ハードウェア' : 'ソフトウェア';

    return decoder.estimated ? `${base}（推定）` : base;
}

/**
 * 最大解像度の表示。幅か高さのどちらかが無ければ「取得不可」。
 * @param width: number | null 最大幅
 * @param height: number | null 最大高さ
 * @return string 表示文字列
 */
export function formatResolution(width: number | null, height: number | null): string {
    if (!isNonNegativeNumber(width) || !isNonNegativeNumber(height)) return UNAVAILABLE_LABEL;

    return `${width}×${height}`;
}

/**
 * 最大フレームレートの表示。
 * @param fps: number | null 最大 fps
 * @return string 表示文字列
 */
export function formatMaxFps(fps: number | null): string {
    if (!isNonNegativeNumber(fps)) return UNAVAILABLE_LABEL;

    return `${fps} fps`;
}

/**
 * デコーダ一覧を MIME ごとにまとめる。出現順は元の一覧の順を保つ。
 * @param decoders: readonly VideoDecoderInfo[] デコーダ一覧
 * @return { mime: string; items: VideoDecoderInfo[] }[] MIME ごとのグループ
 */
export function groupDecodersByMime(decoders: readonly VideoDecoderInfo[]): { mime: string; items: VideoDecoderInfo[] }[] {
    const groups: { mime: string; items: VideoDecoderInfo[] }[] = [];
    for (const decoder of decoders) {
        const group = groups.find(item => item.mime === decoder.mime);
        if (group) {
            group.items.push(decoder);
        } else {
            groups.push({ mime: decoder.mime, items: [decoder] });
        }
    }

    return groups;
}
