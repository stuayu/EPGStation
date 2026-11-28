/**
 * 転送ジョブの型 (クライアント側ローカル定義)。
 *
 * 契約: doc/next-gen/CONTRACTS.md §6 (転送ジョブ)。api.d.ts へはまだ載せていない (統合時に寄せる)。
 * 契約に明記が無く、ここで仮定した形は各型のコメントに「仮定」と書いてある。
 * サーバ実装 (EPGStation-wt/transfer) と食い違ったら、この型を先に直す。
 */

/** 転送の種別。UI は move のみ送る (pydtcpip の sidecar に copy の実装が無いため) */
export type TransferMode = 'move' | 'copy' | 'receive';

/** 転送ジョブの状態 (契約 §6) */
export type TransferJobStatus =
    | 'QUEUED'
    | 'PREPARING'
    | 'TRANSFERRING'
    | 'VERIFYING'
    | 'FINALIZING'
    | 'COMPLETED'
    | 'FAILED'
    | 'CANCELLED'
    | 'RECOVERY_REQUIRED';

/** 事前確認の警告コード (契約 §6 の 3 種類) */
export type TransferWarningCode = 'FINAL_MOVE' | 'COPY_COUNT_UNKNOWN' | 'PROTECTED_RECORDING';

/** 転送ジョブ (GET /api/transfers の 1 件) */
export interface TransferJob {
    id: number;
    deviceId: number;
    objectId: string;
    title: string;
    mode: TransferMode;
    state: TransferJobStatus;
    totalBytes: number | null;
    transferredBytes: number;
    outputPath: string | null;
    sha256: string | null;
    sidecarTransferId: string | null;
    /** true になった後は取り消せない */
    finalizeSent: boolean;
    /** 転送前後の残りコピー回数 (JSON をそのまま。形は DlnaCopyProtection と同じ想定) */
    protectionBefore: unknown;
    protectionAfter: unknown;
    error: string | null;
    /** 取り込み後の録画 ID */
    recordedId: number | null;
    attempts: number;
    createdAt: number;
    updatedAt: number;
    startedAt: number | null;
    finishedAt: number | null;
}

/** 画面で使うジョブ。Socket.IO の進捗で書き換える速度 (バイト / 秒) を持つ */
export interface TransferJobView extends TransferJob {
    /** 直近の進捗通知の速度。通知が無ければ null */
    bytesPerSec: number | null;
}

/** ジョブのイベント (GET /api/transfers/{id} の events) */
export interface TransferJobEvent {
    id: number;
    jobId: number;
    at: number;
    state: TransferJobStatus;
    message: string;
}

/**
 * ジョブの詳細 (GET /api/transfers/{id})。
 * 仮定: 契約は「詳細 + イベント」とだけ書いているため、job と events に分けた形にしている。
 */
export interface TransferJobDetail {
    job: TransferJob;
    events: TransferJobEvent[];
}

/** 一覧の応答。仮定: DlnaItemPage と同じ { total, items } の形 */
export interface TransferJobPage {
    total: number;
    items: TransferJob[];
}

/** 一覧の取得条件 (GET /api/transfers のクエリ) */
export interface TransferJobQuery {
    /** 状態の絞り込み (カンマ区切り)。仮定: 契約の「状態フィルタ」の書式が未定のため */
    state: string | null;
    offset: number;
    limit: number;
}

/** 事前確認の 1 件 (仮定: 契約は警告の種類だけを定めている) */
export interface TransferPreviewEntry {
    objectId: string;
    title: string;
    /** 採用されるリソース (1 始まり)。無ければ null */
    resourceIndex: number | null;
    warnings: string[];
    /** 転送できない理由。転送できるなら null */
    excludedReason: string | null;
}

/** 事前確認の応答 (仮定: { entries } の形) */
export interface TransferPreview {
    entries: TransferPreviewEntry[];
}

/** 事前確認・作成の入力。resourceIndex は省略時 (null) は機器の既定 (原本) */
export interface TransferRequestBody {
    deviceId: number;
    objectIds: string[];
    mode: TransferMode;
    resourceIndex?: number;
}

/** 作成の入力。警告がある場合は acknowledgeWarnings: true が必須 */
export interface TransferCreateBody extends TransferRequestBody {
    acknowledgeWarnings: boolean;
}

/** Socket.IO の transferProgress (契約 §6) */
export interface TransferProgressPayload {
    id: number;
    state: TransferJobStatus;
    transferredBytes: number;
    totalBytes: number | null;
    bytesPerSec: number | null;
}

/**
 * ダビング受信 (レコーダー → EPGStation の宛先待受) の開始入力。
 * 仮定: 契約 §6 に受信 API の記載が無いため、POST /api/transfers/receive として仮置きしている。
 */
export interface TransferReceiveBody {
    /** 待受に使う LAN 側の IPv4 */
    interface: string;
    /** 待受ポート (既定 57000) */
    port: number;
    /** 機器に見せる宛先の名前 */
    name: string;
    /** 受け入れる録画機の IPv4 (1 件以上) */
    allowedSources: string[];
}
