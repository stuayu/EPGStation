import type { JikkyoConnectionState } from './JikkyoConnectionState';

/**
 * 詳細統計パネルの表示用の整形。
 * 取れない値は推測で埋めず「不明」と出す (0 や空文字で代用しない)。
 */

export const UNKNOWN_STAT_TEXT = '不明';

/** 詳細統計パネルへ渡す生の値。取れなかったものは null */
export interface PlaybackStatsInput {
    deliveryLabel: string | null;
    profileLabel: string | null;
    videoCodec: string | null;
    width: number | null;
    height: number | null;
    // 配信プロファイルの目標映像ビットレート (kbps)
    targetBitrateKbps: number | null;
    // mpegts.js 等で実測した受信速度 (kbps)
    measuredBitrateKbps: number | null;
    bufferedAheadSec: number | null;
    liveLatencySec: number | null;
    decodedFrames: number | null;
    droppedFrames: number | null;
    stallCount: number;
    jikkyoState: JikkyoConnectionState | null;
    commentStats: { received: number; rendered: number; muted: number; queued: number; failed: number } | null;
}

export interface PlaybackStatRow {
    label: string;
    value: string;
}

/**
 * 数値を整数・小数の桁数付きの文字列にする。null / NaN / 無限大は「不明」。
 * @param value: number | null | undefined 値
 * @param digits: number 小数の桁数
 * @param unit: string 単位 (省略可)
 * @return string
 */
export function formatNumberStat(value: number | null | undefined, digits: number = 0, unit: string = ''): string {
    if (typeof value !== 'number' || !Number.isFinite(value)) return UNKNOWN_STAT_TEXT;

    return `${value.toFixed(digits)}${unit}`;
}

/**
 * 解像度を「1920x1080」にする。幅か高さが無い・0 以下なら不明。
 * @param width: number | null
 * @param height: number | null
 * @return string
 */
export function formatResolutionStat(width: number | null, height: number | null): string {
    if (width === null || height === null || !(width > 0) || !(height > 0)) return UNKNOWN_STAT_TEXT;

    return `${Math.round(width)}x${Math.round(height)}`;
}

/**
 * ビットレート (kbps) を読みやすい単位にする。1000 kbps 以上は Mbps。
 * @param kbps: number | null
 * @return string 例: 「8.50 Mbps」「640 kbps」
 */
export function formatBitrateStat(kbps: number | null): string {
    if (kbps === null || !Number.isFinite(kbps) || kbps < 0) return UNKNOWN_STAT_TEXT;
    if (kbps >= 1000) return `${(kbps / 1000).toFixed(2)} Mbps`;

    return `${Math.round(kbps)} kbps`;
}

/**
 * mpegts.js の statisticsInfo.speed (KB/s、1KB = 1024 byte) を kbps へ換算する。
 * 0 以下や NaN は測れていないものとして null。
 * @param speedKbPerSecond: number | null
 * @return number | null
 */
export function speedKbPerSecondToKbps(speedKbPerSecond: number | null | undefined): number | null {
    if (typeof speedKbPerSecond !== 'number' || !Number.isFinite(speedKbPerSecond) || speedKbPerSecond <= 0) return null;

    // KB/s * 1024 byte * 8 bit / 1000 = kbps
    return (speedKbPerSecond * 1024 * 8) / 1000;
}

/**
 * 秒数を「1.5 秒」にする。
 * @param sec: number | null
 * @return string
 */
export function formatSecondsStat(sec: number | null): string {
    return formatNumberStat(sec, 1, ' 秒');
}

/**
 * デコード済み・ドロップのフレーム数を 1 行にする。
 * デコード数が無ければドロップも不明扱い (ドロップだけ出すと割合が分からない)。
 * @param decoded: number | null
 * @param dropped: number | null
 * @return string 例: 「12,345 枚 / ドロップ 3 枚 (0.02%)」
 */
export function formatFrameStat(decoded: number | null, dropped: number | null): string {
    if (decoded === null || !Number.isFinite(decoded)) return UNKNOWN_STAT_TEXT;
    const decodedText = `${Math.round(decoded).toLocaleString('en-US')} 枚`;
    if (dropped === null || !Number.isFinite(dropped)) return decodedText;
    // totalVideoFrames / NativePlayer.totalFrames はドロップ分を含む総数。
    const ratio = decoded > 0 ? ` (${((dropped / decoded) * 100).toFixed(2)}%)` : '';

    return `${decodedText} / ドロップ ${Math.round(dropped).toLocaleString('en-US')} 枚${ratio}`;
}

/**
 * 映像コーデックの表記。既知の値は見出し付きにし、未知は大文字化して出す。
 * @param codec: string | null
 * @return string
 */
export function formatCodecStat(codec: string | null): string {
    if (codec === null || codec.trim() === '') return UNKNOWN_STAT_TEXT;
    const normalized = codec.trim().toLowerCase();
    if (normalized === 'hevc' || normalized === 'h265' || normalized === 'hvc1') return 'HEVC (H.265)';
    if (normalized === 'h264' || normalized === 'avc' || normalized === 'avc1') return 'H.264 (AVC)';
    if (normalized === 'mpeg2video' || normalized === 'mpeg2') return 'MPEG-2';

    return codec.trim().toUpperCase();
}

const JIKKYO_STATE_LABELS: Record<JikkyoConnectionState, string> = {
    idle: '待機中',
    'connecting-watch': '接続中',
    'fetching-room': '接続中 (部屋の取得)',
    'connecting-comment': '接続中 (コメント)',
    syncing: '同期中',
    live: '接続済み',
    reconnecting: '再接続を試行中',
    failed: '接続できません',
    closed: '停止中',
};

/**
 * 実況の接続状態を日本語にする。取得できなかった (null) ときは不明。
 * @param state: JikkyoConnectionState | null
 * @return string
 */
export function formatJikkyoStateStat(state: JikkyoConnectionState | null): string {
    if (state === null) return UNKNOWN_STAT_TEXT;

    return JIKKYO_STATE_LABELS[state] ?? UNKNOWN_STAT_TEXT;
}

/**
 * 実況コメントの統計を 1 行にする。
 * @param stats: { received, rendered, muted, queued, failed } | null
 * @return string
 */
export function formatCommentStatsStat(stats: PlaybackStatsInput['commentStats']): string {
    if (stats === null) return UNKNOWN_STAT_TEXT;

    return `受信 ${stats.received} / 表示 ${stats.rendered} / ミュート ${stats.muted} / 待機 ${stats.queued} / 失敗 ${stats.failed}`;
}

/**
 * 詳細統計パネルの行を作る。取れない値は「不明」の行として残す (行ごと消さない)。
 * @param input: PlaybackStatsInput 生の値
 * @return PlaybackStatRow[]
 */
export function buildPlaybackStatRows(input: PlaybackStatsInput): PlaybackStatRow[] {
    return [
        { label: '配信方式', value: input.deliveryLabel ?? UNKNOWN_STAT_TEXT },
        { label: '画質', value: input.profileLabel ?? UNKNOWN_STAT_TEXT },
        { label: '映像コーデック', value: formatCodecStat(input.videoCodec) },
        { label: '解像度', value: formatResolutionStat(input.width, input.height) },
        { label: '目標ビットレート', value: formatBitrateStat(input.targetBitrateKbps) },
        { label: '受信ビットレート', value: formatBitrateStat(input.measuredBitrateKbps) },
        { label: 'バッファ量', value: formatSecondsStat(input.bufferedAheadSec) },
        { label: 'ライブ遅延', value: formatSecondsStat(input.liveLatencySec) },
        { label: 'フレーム', value: formatFrameStat(input.decodedFrames, input.droppedFrames) },
        { label: '停止回数 (この視聴)', value: `${input.stallCount} 回` },
        { label: '実況の接続', value: formatJikkyoStateStat(input.jikkyoState) },
        { label: '実況コメント', value: formatCommentStatsStat(input.commentStats) },
    ];
}
