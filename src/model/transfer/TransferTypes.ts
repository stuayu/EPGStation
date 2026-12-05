/**
 * 転送ジョブ (レコーダー → EPGStation の Move / ダビング受信) の型と共通定数。
 * 契約: doc/next-gen/CONTRACTS.md §6。Node API を含まないので Service / Operator の両方から import できる。
 */

/**
 * 転送の種別。
 * - move: 機器から移動する (コピーを消費する。最後の 1 回は機器の録画が消える)
 * - stream: 機器が配信する原本画質のストリームを保存する。機器の録画もコピー回数も変わらない (許可の判定は StreamSavePolicy)
 * - receive: 機器からのダビング受信
 * - copy: sidecar に未実装のため作成時に拒否する (契約上の枠だけ持つ)
 */
export type TransferMode = 'move' | 'copy' | 'receive' | 'stream';

export const TRANSFER_STATES = [
    'QUEUED',
    'PREPARING',
    'TRANSFERRING',
    'VERIFYING',
    'FINALIZING',
    'COMPLETED',
    'FAILED',
    'CANCELLED',
    'RECOVERY_REQUIRED',
] as const;

export type TransferState = (typeof TRANSFER_STATES)[number];

/** 完了・失敗・取消で終わった状態。ここから QUEUED へ戻すのは retry だけ */
export const TERMINAL_TRANSFER_STATES: readonly TransferState[] = ['COMPLETED', 'FAILED', 'CANCELLED'];

/** 未完了の状態。(deviceId, objectId) の二重作成を防ぐ判定に使う */
export const UNFINISHED_TRANSFER_STATES: readonly TransferState[] = TRANSFER_STATES.filter(
    state => TERMINAL_TRANSFER_STATES.includes(state) === false,
);

/** 事前確認で出す警告 (作成には acknowledgeWarnings が要る) */
export type TransferWarningCode =
    // 保護録画 (DTCP-IP 保護)
    | 'PROTECTED_RECORDING'
    // 残りコピー回数が不明 (機器が値を返さない)
    | 'COPY_COUNT_UNKNOWN'
    // 残りコピー 0 = この Move が最後。移動すると機器から録画が消える
    | 'LAST_MOVE'
    // 容量を推定できない (機器が長さを返さない)
    | 'SIZE_UNKNOWN'
    // 保存先の空き容量を取得できない
    | 'SPACE_UNKNOWN';

/** 事前確認で作成を拒否する理由 */
export type TransferRejectCode =
    | 'ITEM_NOT_FOUND'
    | 'NOT_AN_ITEM'
    | 'MOVE_NOT_SUPPORTED'
    | 'COPY_NOT_ALLOWED'
    | 'COPY_NOT_IMPLEMENTED'
    // ストリーム保存の許可条件を満たさない (StreamSavePolicy.canSaveStream が false)
    | 'STREAM_SAVE_NOT_ALLOWED'
    | 'INSUFFICIENT_SPACE'
    | 'NO_RECORDED_DIR'
    | 'PROBE_FAILED'
    | 'ALREADY_UNFINISHED';

/** 機器が報告した残りコピー回数 (DlnaProtectionValue と同じ形) */
export interface TransferProtection {
    copyCount: number | null;
    known: boolean;
    source: string;
}

/**
 * 転送処理の失敗。message は code と同じ値にする (IPC は message 文字列しか運ばないため、
 * Service 側で code をそのまま判別できるように)。詳細はログへ出す detail に入れる。
 */
export class TransferError extends Error {
    public readonly code: string;
    public readonly status: number;
    public readonly detail: string | undefined;

    /**
     * @param code: string 利用者・API 向けのコード (秘密情報を含めない)
     * @param status: number HTTP ステータス (既定 409)
     * @param detail?: string ログ向けの詳細 (API 応答には出さない)
     */
    constructor(code: string, status: number = 409, detail?: string) {
        super(code);
        this.name = 'TransferError';
        this.code = code;
        this.status = status;
        this.detail = detail;
    }
}

/** 転送 API が 404 で返すコード */
const TRANSFER_NOT_FOUND_CODES: readonly string[] = ['TRANSFER_NOT_FOUND', 'DEVICE_NOT_FOUND', 'ITEM_NOT_FOUND'];
/** 転送 API が 400 で返すコード (入力の形の誤り) */
const TRANSFER_BAD_REQUEST_CODES: readonly string[] = [
    'INVALID_MODE',
    'INVALID_INTERFACE',
    'INVALID_ACTION',
    'INVALID_OBJECT_IDS',
    'INVALID_RESOURCE_INDEX',
];
/** 転送 API が 503 で返すコード (sidecar が使えない) */
const TRANSFER_UNAVAILABLE_CODES: readonly string[] = ['SIDECAR_UNAVAILABLE', 'DLNA_DISABLED'];
/** 転送 API が 409 で返すコード (状態・条件が合わない) */
const TRANSFER_CONFLICT_CODES: readonly string[] = [
    'ALREADY_UNFINISHED',
    'FINALIZE_SENT',
    'NOT_CANCELABLE',
    'NOT_RETRYABLE',
    'RETRY_REFUSED',
    'NOT_RESOLVABLE',
    'NOT_RESUMABLE',
    'RESUME_UNAVAILABLE',
    'DEVICE_BUSY',
    'NO_OUTPUT',
    'FILE_MISSING',
    'EMPTY_FILE',
    'VERIFY_SIZE_MISMATCH',
    'VERIFY_SHA256_MISMATCH',
    'OUTPUT_OUTSIDE_RECORDED_DIR',
    'CHANNEL_UNRESOLVED',
    'NO_RECORDED_DIR',
    'INSUFFICIENT_SPACE',
    'TRANSFER_REJECTED',
    'WARNINGS_NOT_ACKNOWLEDGED',
    'RECEIVE_RUNNING',
    'NO_ALLOWED_SOURCE',
    'INVALID_TRANSITION',
];

/**
 * 転送 API のエラーコード (message) から HTTP ステータスを決める。未知のコードは 500
 * @param code: string TransferError / DlnaDisabled などの message
 * @return number
 */
export const transferErrorStatus = (code: string): number => {
    if (TRANSFER_NOT_FOUND_CODES.includes(code)) return 404;
    if (TRANSFER_BAD_REQUEST_CODES.includes(code)) return 400;
    if (TRANSFER_CONFLICT_CODES.includes(code)) return 409;
    if (TRANSFER_UNAVAILABLE_CODES.includes(code)) return 503;

    return 500;
};

/** 転送ジョブの API 表現 (Service が DB から組み立てて返す) */
export interface TransferJobView {
    id: number;
    deviceId: number | null;
    objectId: string | null;
    resourceIndex: number | null;
    title: string;
    mode: TransferMode;
    state: TransferState;
    totalBytes: number | null;
    transferredBytes: number;
    outputPath: string | null;
    sha256: string | null;
    finalizeSent: boolean;
    protectionBefore: TransferProtection | null;
    protectionAfter: TransferProtection | null;
    meta: TransferJobMeta | null;
    error: string | null;
    recordedId: number | null;
    attempts: number;
    createdAt: number;
    updatedAt: number;
    startedAt: number | null;
    finishedAt: number | null;
}

/** 取り込みに使う番組情報 (外部録画の DIDL 由来。取れなかった項目は null) */
export interface TransferJobMeta {
    channelName: string | null;
    startAt: number | null;
    durationSec: number | null;
    description: string | null;
}

/** 転送イベント (状態遷移と重要な出来事) */
export interface TransferEventView {
    id: number;
    jobId: number;
    at: number;
    state: TransferState;
    message: string | null;
}

/** 進捗通知 (Socket.IO transferProgress) */
export interface TransferProgressEvent {
    id: number;
    state: TransferState;
    transferredBytes: number;
    totalBytes: number | null;
    bytesPerSec: number;
}

/** 事前確認の 1 件の結果 */
export interface TransferPreviewItem {
    objectId: string;
    title: string;
    totalBytes: number | null;
    protection: TransferProtection | null;
    warnings: TransferWarningCode[];
    rejects: TransferRejectCode[];
}

export interface TransferPreviewResult {
    deviceId: number;
    mode: TransferMode;
    // 1 件でも拒否があれば作成できない
    canCreate: boolean;
    // 警告があるときは作成時に acknowledgeWarnings が必要
    requiresAcknowledgement: boolean;
    items: TransferPreviewItem[];
}
