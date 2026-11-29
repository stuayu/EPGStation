/**
 * 自動メタデータ修復 (SERIES-04) の純粋な判定規則。
 * 状態の値・失敗理由の分類・再試行の間隔・補完の完了判定・設定値の正規化をここに集約する (DB・外部通信に依存しない)
 */

/**
 * 録画ごとの修復状態
 * - pending: 補完の対象として待っている
 * - running: 今この録画を処理中 (異常終了で残った場合は次回の実行開始時に pending へ戻す)
 * - succeeded: 話数・サブタイトル・放送回が揃った
 * - transient-failed: 外部 API の一時障害。nextAttemptAt まで再試行しない (指数バックオフ)
 * - no-data: 情報源に該当する番組情報が無い・欠落が埋まらない。nextAttemptAt の期限で一度だけ再確認する
 * - manual-locked: 手動確定・手動紐付けのため触らない
 * - excluded: 録画またはシリーズが無くなっていて対象外
 */
export type SeriesRepairState =
    'pending' | 'running' | 'succeeded' | 'transient-failed' | 'no-data' | 'manual-locked' | 'excluded';

export const SERIES_REPAIR_STATES: readonly SeriesRepairState[] = [
    'pending',
    'running',
    'succeeded',
    'transient-failed',
    'no-data',
    'manual-locked',
    'excluded',
];

/**
 * 失敗・判定不能の理由。429 / network / timeout / source-no-data を区別する
 */
export type SeriesRepairReason =
    // 外部 API が 429 (レート制限) を返した
    | 'rate-limited'
    // 通信エラー (接続失敗・DNS 失敗・リセットなど)
    | 'network'
    // タイムアウト
    | 'timeout'
    // 外部 API は正常に応答したが、その録画の番組情報が無い (判定不能)
    | 'source-no-data'
    // 外部 API の一時障害 (上記以外の取得失敗)
    | 'source-unavailable'
    // 候補が複数あり確定できない (未確定キュー)
    | 'ambiguous'
    // 放送回の所属が既存のものと違うため、放送回だけ書かなかった
    | 'broadcast-conflict'
    // 書き込み直前の確認で、対象が取得後に変わっていたため書かなかった
    | 'write-conflict'
    // 連続失敗が上限に達したため、次の再確認期限まで待つ
    | 'retry-exhausted'
    // 話数が決まらない (録画タイトルにも放送予定にも話数が無い)
    | 'episode-missing'
    // 話数の番号が無い
    | 'episode-number-missing'
    // 話数のサブタイトルが辞書に無い
    | 'episode-title-missing'
    // 放送回が無い (放送予定が無い・系列キー局の代用などで放送回を作れない)
    | 'broadcast-missing'
    // 録画が放送予定ではなく作品辞書の照合だけで確定したため、放送回の候補が無い
    | 'not-queued'
    // 録画またはシリーズが存在しない
    | 'missing'
    // 手動で確定済み
    | 'manual'
    // 想定外の例外
    | 'error';

const SERIES_REPAIR_POLICY = {
    // 連続してこの回数を超えて一時失敗したら、次の再確認期限まで待つ (無限の即時再試行をしない)
    MAX_TRANSIENT_ATTEMPTS: 5,
    // 一時失敗の基準待ち時間 (ms)。理由ごとに 1 回目の待ちを変え、試行ごとに 2 倍する
    BASE_BACKOFF_MS: 60 * 60 * 1000,
    RATE_LIMIT_BACKOFF_MS: 6 * 60 * 60 * 1000,
    // 指数バックオフの上限 (ms)
    MAX_BACKOFF_MS: 24 * 60 * 60 * 1000,
    // 判定不能 (no-data) の再確認期限の既定値と許容範囲 (日)
    DEFAULT_NO_DATA_RECHECK_DAYS: 14,
    MIN_NO_DATA_RECHECK_DAYS: 7,
    MAX_NO_DATA_RECHECK_DAYS: 30,
} as const;
export const SeriesRepairPolicy = SERIES_REPAIR_POLICY;

/**
 * 外部 API の失敗メッセージ (例外文・照会結果の説明) から、再試行の理由を決める。
 * 判定できない失敗は source-unavailable とする
 * @param text: string 失敗の説明
 * @return 'rate-limited' | 'timeout' | 'network' | 'source-unavailable'
 */
export function classifyFailureReason(
    text: string,
): Extract<SeriesRepairReason, 'rate-limited' | 'timeout' | 'network' | 'source-unavailable'> {
    if (/\b429\b|too many requests|rate.?limit/iu.test(text)) return 'rate-limited';
    if (/timeout|timed out|etimedout|aborterror|aborted/iu.test(text)) return 'timeout';
    if (
        /econnreset|econnrefused|enotfound|eai_again|epipe|socket hang up|network|fetch failed|ehostunreach/iu.test(
            text,
        )
    ) {
        return 'network';
    }

    return 'source-unavailable';
}

/**
 * 一時失敗の再試行までの待ち時間 (ms)。attemptCount は今回を含む連続失敗回数 (1 以上)
 * @param reason: 失敗理由
 * @param attemptCount: number
 * @return number
 */
export function retryDelayMs(reason: SeriesRepairReason, attemptCount: number): number {
    const base =
        reason === 'rate-limited' ? SeriesRepairPolicy.RATE_LIMIT_BACKOFF_MS : SeriesRepairPolicy.BASE_BACKOFF_MS;
    const exponent = Math.max(0, Math.min(10, Math.floor(attemptCount) - 1));

    return Math.min(SeriesRepairPolicy.MAX_BACKOFF_MS, base * 2 ** exponent);
}

/**
 * 判定不能 (no-data) の再確認までの待ち時間 (ms)。日数は 7〜30 日に丸める
 * @param days: number | undefined
 * @return number
 */
export function noDataRecheckMs(days: number | undefined): number {
    const value = normalizeNoDataRecheckDays(days);

    return value * 24 * 60 * 60 * 1000;
}

/**
 * 判定不能の再確認期限 (日) を許容範囲へ丸める。未指定・不正値は既定値
 * @param days: unknown
 * @return number
 */
export function normalizeNoDataRecheckDays(days: unknown): number {
    if (typeof days !== 'number' || Number.isFinite(days) === false) {
        return SeriesRepairPolicy.DEFAULT_NO_DATA_RECHECK_DAYS;
    }

    return Math.min(
        SeriesRepairPolicy.MAX_NO_DATA_RECHECK_DAYS,
        Math.max(SeriesRepairPolicy.MIN_NO_DATA_RECHECK_DAYS, Math.floor(days)),
    );
}

/**
 * 録画リンクの補完状況。欠けている項目を理由で返す
 */
export interface SeriesRepairCompleteness {
    complete: boolean;
    // 欠けている理由 (complete が true なら空)。先頭が最も優先される欠落
    missing: SeriesRepairReason[];
}

/**
 * 録画リンクが「話数・サブタイトル・放送回まで揃っている」かを判定する。
 * - 話数 (episodeId) が無い / 話数番号が無い は常に欠落
 * - サブタイトルは作品辞書 (しょぼいカレンダー TID) 由来のため、シリーズに TID が無ければ欠落扱いにしない
 * - 放送回は作品の TID が確定しているシリーズだけ欠落扱いにする (辞書の無い作品には放送予定が引けないため)
 * @param value: 録画リンクとシリーズ・話数の現在値
 * @return SeriesRepairCompleteness
 */
export function evaluateLinkCompleteness(value: {
    link: { episodeId: number | null; broadcastId: number | null };
    episode: { episodeNumber: number | null; title: string | null } | null;
    series: { syobocalTid: number | null };
}): SeriesRepairCompleteness {
    const missing: SeriesRepairReason[] = [];
    if (value.link.episodeId === null || value.episode === null) {
        missing.push('episode-missing');
    } else {
        if (value.episode.episodeNumber === null) missing.push('episode-number-missing');
        if (value.series.syobocalTid !== null && value.episode.title === null) missing.push('episode-title-missing');
    }
    if (value.series.syobocalTid !== null && value.link.broadcastId === null) missing.push('broadcast-missing');

    return { complete: missing.length === 0, missing };
}

/**
 * 修復バッチの設定 (config.yml の seriesRepair) を既定値つきの値へ正規化する。
 * 範囲外の値は安全側の範囲へ丸める (負荷の上限と再試行の下限を守るため)
 */
export interface SeriesRepairSettings {
    enable: boolean;
    // サーバー起動から最初の補完までの待ち時間 (ms)
    delayMs: number;
    // 定期補完の間隔 (ms)
    intervalMs: number;
    // 1 チャンクで取得する録画件数
    chunkSize: number;
    // 1 回の実行で処理する録画件数の上限
    maxItemsPerRun: number;
    // チャンク間の待機時間 (ms)
    chunkIntervalMs: number;
    // 判定不能の再確認期限 (日)
    noDataRecheckDays: number;
}

export const SeriesRepairSettingsDefault = {
    DELAY_MS: 10 * 60 * 1000,
    INTERVAL_MS: 6 * 60 * 60 * 1000,
    CHUNK_SIZE: 25,
    MAX_ITEMS_PER_RUN: 100,
    CHUNK_INTERVAL_MS: 750,
} as const;

/**
 * 設定値を既定値つき・範囲内へ正規化する
 * @param raw: unknown config.yml の seriesRepair (未指定可)
 * @return SeriesRepairSettings
 */
export function resolveSeriesRepairSettings(raw: unknown): SeriesRepairSettings {
    const value = (raw ?? {}) as Record<string, unknown>;
    const num = (key: string, fallback: number, min: number, max: number): number => {
        const v = value[key];
        if (typeof v !== 'number' || Number.isFinite(v) === false) return fallback;
        return Math.min(max, Math.max(min, Math.floor(v)));
    };

    return {
        enable: value.enable !== false,
        delayMs: num('delayMs', SeriesRepairSettingsDefault.DELAY_MS, 0, 24 * 60 * 60 * 1000),
        intervalMs: num('intervalMs', SeriesRepairSettingsDefault.INTERVAL_MS, 60 * 1000, 7 * 24 * 60 * 60 * 1000),
        chunkSize: num('chunkSize', SeriesRepairSettingsDefault.CHUNK_SIZE, 1, 500),
        maxItemsPerRun: num('maxItemsPerRun', SeriesRepairSettingsDefault.MAX_ITEMS_PER_RUN, 1, 10000),
        chunkIntervalMs: num('chunkIntervalMs', SeriesRepairSettingsDefault.CHUNK_INTERVAL_MS, 0, 60 * 1000),
        noDataRecheckDays: normalizeNoDataRecheckDays(value.noDataRecheckDays),
    };
}
