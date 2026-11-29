/**
 * 録画品質の自動検査 (SERIES-05) の純粋な判定規則。
 * 検査状態の値・再検査の要否・失敗の待ち時間・設定値の正規化をここに集約する (DB・ffprobe・ファイル I/O に依存しない)。
 * 判定本体 (録画品質の level) は src/util/RecordedQualityUtil.ts の evaluateRecordedQuality() が行い、ここは「検査結果の材料」だけを扱う。
 */
import type { RecordedQualityInspection, RecordedQualityReasonCode } from '../../../api';

/**
 * 検査の判定ロジックの版。検査で見る項目や判定の意味を変えたら増やす。
 * 版が保存済みの値と違う行は、ファイルが変わっていなくても再検査する
 */
export const QUALITY_INSPECTION_ANALYSIS_VERSION = 1;

/**
 * Stage 3 (TS 構造の確認・対象区間の読み取り・デコード可能性) の拡張点のフラグ。既定では無効。
 * 現在は Stage 3 の実装を持たず、このフラグを読む箇所も無い (将来の拡張のための予約)。
 * 値を true にしても動作は変わらない
 */
export const QUALITY_INSPECTION_DEEP_STAGE_ENABLED = false;

/**
 * 検査状態
 * - pending: まだ検査していない (または再検査待ち)
 * - running: 今この録画のファイルを検査中 (異常終了で残った場合は次回の実行開始時に pending へ戻す)
 * - inspected: 検査が完了した (結果の要約を保持する)
 * - transient-failed: ffprobe のタイムアウトなど一時的な失敗。nextAttemptAt まで再試行しない (指数バックオフ)
 * - storage-offline: 保存先のディレクトリ自体が無い・アクセスできない。削除扱いにせず nextAttemptAt まで待つ
 * - analysis-failed: ffprobe が失敗した、またはファイルが無い。recheckDays の期限で一度だけ再確認する
 * - excluded: 録画または動画ファイルが無くなっていて対象外
 */
export type QualityInspectionState =
    'pending' | 'running' | 'inspected' | 'transient-failed' | 'storage-offline' | 'analysis-failed' | 'excluded';

export const QUALITY_INSPECTION_STATES: readonly QualityInspectionState[] = [
    'pending',
    'running',
    'inspected',
    'transient-failed',
    'storage-offline',
    'analysis-failed',
    'excluded',
];

/**
 * 検査の失敗理由。ffprobe のタイムアウト・ffprobe の失敗・ファイル欠落・保存先の切断を区別する
 */
export type QualityInspectionReason =
    // ffprobe が時間内に終わらなかった (NAS の応答遅延など)
    | 'timeout'
    // ffprobe が失敗した (壊れたファイル・非対応形式など)
    | 'ffprobe-error'
    // 保存先ディレクトリは見えるがファイルが無い
    | 'missing-file'
    // 保存先のディレクトリ自体が無い・アクセスできない
    | 'storage-offline'
    // 連続失敗が上限に達した
    | 'retry-exhausted'
    // 想定外の例外 (検査の途中で落ちた)
    | 'error';

/** 連続して一時失敗してよい回数。超えたら analysis-failed へ移し、recheckDays 後に一度だけ再確認する */
export const MAX_QUALITY_INSPECTION_TRANSIENT_ATTEMPTS = 5;
/** 一時失敗の基準待ち時間 (ms)。試行ごとに 2 倍する */
export const QUALITY_INSPECTION_BASE_BACKOFF_MS = 60 * 60 * 1000;
/** 指数バックオフの上限 (ms) */
export const QUALITY_INSPECTION_MAX_BACKOFF_MS = 24 * 60 * 60 * 1000;
/** 保存先オフラインの再試行待ち (ms)。切断は短時間で戻ることが多いので短めにする */
export const QUALITY_INSPECTION_STORAGE_OFFLINE_RETRY_MS = 30 * 60 * 1000;

/**
 * 同じファイルか (サイズ・更新時刻・検査版が一致するか) を判定するための、保存済みの検査行の一部
 */
export interface QualityInspectionStoredRow {
    state: QualityInspectionState;
    fileSize: number | null;
    fileMtimeMs: number | null;
    analysisVersion: number;
    attemptCount: number;
    nextAttemptAt: number | null;
}

/**
 * 今のファイルの状態 (ディスクを stat した結果)
 */
export interface QualityInspectionFileStat {
    size: number;
    mtimeMs: number;
}

/**
 * 検査するかどうかの判定結果
 * - inspect: 検査する (未検査・ファイル変化・版違い・再試行期限を過ぎた失敗)
 * - skip-current: 検査済みで、ファイルも版も変わっていない (再検査しない)
 * - skip-backoff: 失敗の再試行期限より前 (今回は触らない)
 */
export type QualityInspectionDecision = 'inspect' | 'skip-current' | 'skip-backoff';

/**
 * 保存済みの行と今のファイルを比べて、検査するかを決める。
 * 行が無い・版が違う・サイズか更新時刻が変わっている場合は、旧い結果を使わずに検査する
 * @param row 保存済みの検査行 (無ければ null)
 * @param stat 今のファイル (stat の結果)
 * @param analysisVersion 現在の検査版
 * @param now 現在時刻 (ms)
 * @return QualityInspectionDecision
 */
export function decideQualityInspection(
    row: QualityInspectionStoredRow | null,
    stat: QualityInspectionFileStat,
    analysisVersion: number,
    now: number,
): QualityInspectionDecision {
    if (row === null) return 'inspect';
    if (row.analysisVersion !== analysisVersion) return 'inspect';
    if (row.fileSize !== stat.size || row.fileMtimeMs !== Math.trunc(stat.mtimeMs)) return 'inspect';
    if (row.state === 'inspected') return 'skip-current';
    if (row.nextAttemptAt !== null && row.nextAttemptAt > now) return 'skip-backoff';

    return 'inspect';
}

/**
 * 一時失敗 (timeout) の再試行までの待ち時間 (ms)。attemptCount は今回を含む連続失敗回数 (1 以上)
 * @param attemptCount: number
 * @return number
 */
export function qualityInspectionRetryDelayMs(attemptCount: number): number {
    const exponent = Math.max(0, Math.min(10, Math.floor(attemptCount) - 1));

    return Math.min(QUALITY_INSPECTION_MAX_BACKOFF_MS, QUALITY_INSPECTION_BASE_BACKOFF_MS * 2 ** exponent);
}

/**
 * 検査結果の要約 (ffprobe の値と検査の肯定・否定) を DB へ保存する形。
 * 判定材料として使うのは inspection (RecordedQualityInspection) だけで、他の値は表示・追跡用
 */
export interface QualityInspectionSummary {
    inspection: RecordedQualityInspection;
    formatName: string | null;
    videoCodec: string | null;
    audioCodec: string | null;
    width: number | null;
    height: number | null;
    // 再生時間 (ms)。ffprobe の値。取れなければ null
    durationMs: number | null;
    // 検査したときのファイルサイズ (byte)
    sizeBytes: number;
    // 動画ファイルの DB 上のサイズ (既存メタデータとの整合の記録)。一致しなければ false
    sizeMatchesDb: boolean;
}

/**
 * 要約を保存用の文字列へ変換する
 * @param summary: QualityInspectionSummary
 * @return string
 */
export function serializeQualityInspectionSummary(summary: QualityInspectionSummary): string {
    return JSON.stringify(summary);
}

/**
 * 保存済みの要約文字列を読む。壊れていれば null (検査結果が無いのと同じ扱いにする)
 * @param text: string | null
 * @return QualityInspectionSummary | null
 */
export function parseQualityInspectionSummary(text: string | null): QualityInspectionSummary | null {
    if (text === null || text === '') return null;
    try {
        const value = JSON.parse(text) as unknown;
        if (value === null || typeof value !== 'object') return null;
        const inspection = (value as { inspection?: unknown }).inspection;
        if (inspection === null || typeof inspection !== 'object') return null;

        return value as QualityInspectionSummary;
    } catch {
        return null;
    }
}

/**
 * 検査行の判定に使う項目 (DB の行をそのまま渡せる形。bigint は文字列で来ても Number() で扱う)
 */
export interface QualityInspectionRowLike {
    state: string;
    analysisVersion: number;
    fileSize: number | string | null;
    summaryJson: string | null;
}

/**
 * 録画品質の判定へ渡す検査材料 (ファイル検査・保存先オフライン・解析失敗) の組み立て入力
 */
export interface QualityInspectionEvidence {
    inspection: RecordedQualityInspection | null;
    storageOffline: boolean;
    analysisFailed: boolean;
}

/**
 * 保存済みの検査行から、録画品質の判定へ渡す材料を作る。
 * 検査版が違う、またはファイルサイズが DB 上の値と違う行は古い結果として使わない (inspection null)。
 * storageOffline (保存先の切断) は呼び出し側が実際のアクセス結果から決めるので、ここでは扱わない
 * @param row 保存済みの検査行 (無ければ null)
 * @param dbFileSize 動画ファイルの DB 上のサイズ (byte)
 * @param analysisVersion 現在の検査版
 * @return QualityInspectionEvidence
 */
export function evidenceFromQualityInspectionRow(
    row: QualityInspectionRowLike | null,
    dbFileSize: number,
    analysisVersion: number,
): QualityInspectionEvidence {
    const empty: QualityInspectionEvidence = { inspection: null, storageOffline: false, analysisFailed: false };
    if (row === null) return empty;
    if (Number(row.analysisVersion) !== analysisVersion) return empty;
    if (row.fileSize !== null && Number(row.fileSize) !== dbFileSize) return empty;
    if (row.state === 'analysis-failed') return { ...empty, analysisFailed: true };
    if (row.state !== 'inspected') return empty;
    const summary = parseQualityInspectionSummary(row.summaryJson);

    return { ...empty, inspection: summary?.inspection ?? null };
}

/**
 * 録画品質の判定で「不足理由」として扱うコード。qualityReasonCodes へ載せる対象
 */
export const QUALITY_UNKNOWN_REASON_CODES: readonly RecordedQualityReasonCode[] = [
    'no-drop-log',
    'no-session',
    'inspection-pending',
    'storage-offline',
    'analysis-failed',
    'insufficient-evidence',
];

/**
 * 品質検査の設定 (config.yml の seriesQualityInspection) を既定値つきの値へ正規化する
 */
export interface SeriesQualityInspectionSettings {
    enable: boolean;
    // サーバー起動から最初の検査までの待ち時間 (ms)
    delayMs: number;
    // 定期検査の間隔 (ms)。直前の実行の終わりから数える
    intervalMs: number;
    // 1 回の実行で検査するファイル数の上限
    maxItemsPerRun: number;
    // 1 ファイルの検査のあとに置く待ち時間 (ms)
    itemIntervalMs: number;
    // analysis-failed の再確認期限 (日)
    recheckDays: number;
}

export const SeriesQualityInspectionSettingsDefault = {
    DELAY_MS: 15 * 60 * 1000,
    INTERVAL_MS: 6 * 60 * 60 * 1000,
    MAX_ITEMS_PER_RUN: 50,
    ITEM_INTERVAL_MS: 1000,
    RECHECK_DAYS: 30,
} as const;

/**
 * 設定値を既定値つき・範囲内へ正規化する。範囲外は安全側へ丸める (ffprobe の負荷と再試行の下限を守るため)
 * @param raw: unknown config.yml の seriesQualityInspection (未指定可)
 * @return SeriesQualityInspectionSettings
 */
export function resolveSeriesQualityInspectionSettings(raw: unknown): SeriesQualityInspectionSettings {
    const value = (raw ?? {}) as Record<string, unknown>;
    const num = (key: string, fallback: number, min: number, max: number): number => {
        const v = value[key];
        if (typeof v !== 'number' || Number.isFinite(v) === false) return fallback;
        return Math.min(max, Math.max(min, Math.floor(v)));
    };

    return {
        enable: value.enable !== false,
        delayMs: num('delayMs', SeriesQualityInspectionSettingsDefault.DELAY_MS, 0, 24 * 60 * 60 * 1000),
        intervalMs: num(
            'intervalMs',
            SeriesQualityInspectionSettingsDefault.INTERVAL_MS,
            60 * 1000,
            7 * 24 * 60 * 60 * 1000,
        ),
        maxItemsPerRun: num('maxItemsPerRun', SeriesQualityInspectionSettingsDefault.MAX_ITEMS_PER_RUN, 1, 1000),
        itemIntervalMs: num('itemIntervalMs', SeriesQualityInspectionSettingsDefault.ITEM_INTERVAL_MS, 0, 60 * 1000),
        recheckDays: num('recheckDays', SeriesQualityInspectionSettingsDefault.RECHECK_DAYS, 7, 90),
    };
}

/**
 * 録画の検査に使う動画ファイルを 1 つ選ぶ。元の TS (type が ts) を優先し、無ければ先頭。
 * 録画品質は録画全体の判定なので、代表として元データを見る
 * @param files: 録画に属する動画ファイル (ID と種別)
 * @return 選んだファイル (無ければ undefined)
 */
export function pickQualityInspectionFile<T extends { type: string }>(files: T[]): T | undefined {
    return files.find(file => file.type === 'ts') ?? files[0];
}

/**
 * 録画 1 件分の検査材料を、動画ファイルの検査行から組み立てる (SeriesEpisodesApiModel / SeriesCollectionApiModel 用)。
 * 検査行は動画ファイル ID で引き、代表ファイル 1 つだけを使う
 * @param files 録画の動画ファイル (保存先の切断で落とす前のもの)
 * @param rowsByFileId 動画ファイル ID → 検査行
 * @param analysisVersion 現在の検査版
 * @return QualityInspectionEvidence
 */
export function qualityEvidenceForRecorded(
    files: { id: number; type: string; size: number }[],
    rowsByFileId: Map<number, QualityInspectionRowLike>,
    analysisVersion: number = QUALITY_INSPECTION_ANALYSIS_VERSION,
): QualityInspectionEvidence {
    const file = pickQualityInspectionFile(files);
    if (file === undefined) return { inspection: null, storageOffline: false, analysisFailed: false };

    return evidenceFromQualityInspectionRow(rowsByFileId.get(file.id) ?? null, file.size, analysisVersion);
}
