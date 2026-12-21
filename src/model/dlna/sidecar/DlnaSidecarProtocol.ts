/**
 * DLNA sidecar (pydtcpip を載せた Python プロセス) との JSON Lines RPC の型と解析。
 *
 * 契約: doc/next-gen/CONTRACTS.md「3. DLNA sidecar」/ doc/next-gen/PYDTCPIP_FEATURE_MATRIX.md (B 節・G 節)
 * - 要求 (Node → sidecar、stdin の 1 行): {"id": number, "method": string, "params": {...}}
 * - 応答 (sidecar → Node、stdout の 1 行): {"id": number, "result": {...}} または {"id": number, "error": {code, message, data?}}
 * - 通知 (sidecar → Node、id を持たない): {"event": "transfer", ...}
 *
 * 録画本体は RPC に載せず、sidecar が保存先ファイルへ直接書く。RPC は制御と進捗だけを運ぶ。
 * 結果の型は TypeScript の型だけで、実行時の検証はしない (sidecar 側の実装と食い違うと型が嘘になる)。
 */

/** sidecar の RPC 仕様バージョン。ping で一致を確認する */
export const DLNA_SIDECAR_PROTOCOL_VERSION = 1;

/** 呼び出せるメソッド名 */
export type DlnaSidecarMethod =
    | 'ping'
    | 'discover'
    | 'describe'
    | 'browse'
    | 'getMetadata'
    | 'probe'
    | 'startMove'
    | 'startSave'
    | 'resumeMove'
    | 'cancel'
    | 'startReceive'
    | 'stopReceive'
    | 'startPlayback'
    | 'stopPlayback'
    | 'startDtcpSource'
    | 'registerDtcpContent'
    | 'stopDtcpSource';

/**
 * 機能 (Move など) の対応状況の三値。
 * - supported: 機器が対応と示した
 * - unsupported: 機器が非対応と示した (または形式を解釈できなかった)
 * - unknown: 機器が値を省略した・未観測。非対応とは限らないため、拒否の根拠にしない
 */
export type DlnaSupportStatus = 'supported' | 'unsupported' | 'unknown';

/** 機能の対応状況。source は取得元 (unknown のときは null) */
export interface DlnaSupportValue {
    status: DlnaSupportStatus;
    source: string | null;
}

/**
 * 機器が報告したコピー回数などの保護情報。「不明」と「0」を区別するため known を持つ。
 */
export interface DlnaProtectionValue {
    /**
     * 残りコピー回数 (最後の Move を除いた値)。
     * null = 不明 (機器が返さない・省略・非対応)。
     * 0 = 残りコピー不可 (最後の Move のみ残る。移動すると録画が削除される)。
     * known が false のときは必ず null。
     */
    copyCount: number | null;
    /** 機器が値を報告したか */
    known: boolean;
    /**
     * 取得元 (pydtcpip の ProtectionValue.source。metadata / protocol_info / http_header / pcp_header)。
     * 取得できなかった場合は空文字列。
     */
    source: string;
}

/** 機器 (DLNA MediaServer) の情報 */
export interface DlnaDevice {
    /** 機器記述 URL。以後の RPC で機器を指す値として使う */
    location: string;
    udn: string;
    friendlyName: string;
    manufacturer: string | null;
    modelName: string | null;
    modelNumber: string | null;
    /** pydtcpip の機器プロファイル。unverified は実機検証が不足していること */
    profile: { name: string; unverified: boolean };
}

/** 再生時間範囲 (TimeSeekRange 用、ミリ秒) */
export interface DlnaTimeRange {
    startMs: number;
    endMs: number | null;
}

/** 録画の 1 リソース (画質ごとの配信 URL) */
export interface DlnaResource {
    /** 録画内の添字 (1 始まり)。resourceIndex 指定に使う。0 は使わない */
    index: number;
    /**
     * 機器が返した URL。機器・認証の情報を含みうるため、ログや診断へ出さない
     */
    url: string;
    protocolInfo: string;
    isDtcp: boolean;
    /** 原本画質か。null = 確認できない (Original unconfirmed) */
    isOriginal: boolean | null;
    /** 変換版か。null = 確認できない (旧 sidecar は常に bool) */
    isConverted: boolean | null;
    /** 移動専用の版か (pydtcpip の variant.is_move_only)。版の情報が無いときは省略または null。旧 sidecar は省略 */
    isMoveOnly?: boolean | null;
    /** 版の種別 (main / mobile)。版の情報が無いときは省略または null。旧 sidecar は省略 */
    variantKind?: string | null;
    /**
     * DLNA.ORG_OP の時間シーク対応 (機器が広告した場合のみ true)。旧 sidecar は省略。
     * HTTP の Byte Range 対応とは別物
     */
    supportsTimeSeek?: boolean;
    qualityLabel: string | null;
    durationMs: number | null;
    resolution: string | null;
    videoCodec: string | null;
    bitrate: number | null;
    sizeBytes: number | null;
    cleartextSizeBytes: number | null;
}

/** フォルダ (DIDL-Lite container) */
export interface DlnaContainer {
    kind: 'container';
    objectId: string;
    parentId: string | null;
    title: string;
    childCount: number | null;
}

/** 録画 (DIDL-Lite video item) */
export interface DlnaItem {
    kind: 'item';
    objectId: string;
    referenceId: string | null;
    title: string;
    upnpClass: string;
    date: string | null;
    durationMs: number | null;
    /** 録画機の writeStatus (例: WRITABLE / PROTECTED)。機器が返さなければ null */
    writeStatus: string | null;
    isBroadcast: boolean;
    isProtected: boolean;
    resources: DlnaResource[];
    /** 残りコピー回数 (取得状態つき) */
    remainingCopies: DlnaProtectionValue;
    /** 旧フィールド: moveSupport が supported のときだけ true */
    isMoveSupported: boolean;
    /** 旧フィールド: transactionMoveSupport が supported のときだけ true */
    isTransactionMoveSupported: boolean;
    /**
     * Move 対応の三値。旧 sidecar は省略する (利用側は unknown として扱う)。
     * unknown は「機器が広告しなかった」で、非対応とは区別する
     */
    moveSupport?: DlnaSupportValue;
    /** transaction Move 対応の三値。旧 sidecar は省略する */
    transactionMoveSupport?: DlnaSupportValue;
    /** 放送局名 (DIDL-Lite の upnp:channelName)。機器が返さなければ null */
    channelName?: string | null;
    /** チャンネル番号 (upnp:channelNr)。機器の書式のまま */
    channelNumber?: string | null;
    /** 番組概要 (dc:description) */
    description?: string | null;
    /** 番組詳細 (upnp:longDescription) */
    longDescription?: string | null;
    /** 放送予定の開始・終了 (upnp:scheduledStartTime / EndTime)。機器の書式のまま */
    scheduledStartTime?: string | null;
    scheduledEndTime?: string | null;
    genres?: string[];
}

/** ContentDirectory の 1 件 (フォルダまたは録画) */
export type DlnaObject = DlnaContainer | DlnaItem;

/** 章 (推定値かどうかを区別する) */
export interface DlnaChapter {
    positionMs: number;
    /** true のとき機器値ではなく推定 */
    isEstimated: boolean;
}

/** 章の一覧。取得できなかった場合は known: false (chapters は空) */
export interface DlnaChapterList {
    known: boolean;
    chapters: DlnaChapter[];
}

/** 転送前の HEAD 応答から得た情報 */
export interface DlnaProbeResult {
    host: string;
    port: number;
    /** 長さ不明なら null (長さ不明の Move は FINALIZE 前に取り消される) */
    contentLength: number | null;
    isDtcp: boolean;
}

/** Move (録画の移動) の完了結果 */
export interface DlnaMoveResult {
    transferId: string;
    /** 保存先ファイルの絶対パス */
    outputPath: string;
    /** 書き込んだバイト数 */
    bytes: number;
    /** 保存したファイルの SHA-256 (16 進) */
    sha256: string;
}

/** 転送の状態 */
export type DlnaTransferState =
    'PREPARING' | 'TRANSFERRING' | 'VERIFYING' | 'FINALIZING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';

/** 転送の失敗理由 */
export interface DlnaTransferError {
    code: string;
    message: string;
}

/**
 * 転送の進捗・状態通知 (sidecar が自発的に送る)。
 * transferId は startMove / resumeMove の params と同じ値 (クライアントが採番する)。
 */
export interface DlnaTransferEvent {
    event: 'transfer';
    transferId: string;
    state: DlnaTransferState;
    /** 書き込み済みバイト数 */
    bytes: number;
    /** 総量。不明なら null (進捗率は出せない) */
    total: number | null;
    /**
     * FINALIZE を送信済みか。true になった後は取消できず、途中で切れた場合は再開 (resumeMove) で最終化する。
     */
    finalizeSent: boolean;
    /** 完了時の保存先パス。それ以外は省略または null */
    path?: string | null;
    /** 完了時の保存先ファイルの SHA-256 (16 進)。COMPLETED 以外は省略または null */
    sha256?: string | null;
    /** 失敗時の理由。成功時は省略または null */
    error?: DlnaTransferError | null;
}

/**
 * DTCP-IP の再生 (復号データの中継) の終了通知。startPlayback の後、ストリームが終わったときに 1 回だけ送る。
 * 録画本体は含まない。bytes は復号して渡したバイト数。
 */
export interface DlnaPlaybackEvent {
    event: 'playback';
    playbackId: string;
    state: 'COMPLETED' | 'FAILED' | 'CANCELLED';
    bytes: number;
    /** 失敗時の理由 (秘密・URL・パスを含まない) */
    error?: DlnaTransferError | null;
}

/** sidecar からの転送通知 (従来どおり 'event' で流す) */
export type DlnaSidecarNotification = DlnaTransferEvent;
/** sidecar からの再生終了通知 ('playback' で流す。転送の購読者には混ぜない) */
export type DlnaSidecarPlaybackNotification = DlnaPlaybackEvent;

/** cancel の応答 (sidecar 側の判断)。reason は sidecar が返す理由 (例: FINALIZE_SENT / NOT_FOUND) */
export interface DlnaSidecarCancelResult {
    accepted: boolean;
    reason: string | null;
}

/** 各メソッドの params */
export interface DlnaSidecarParams {
    ping: Record<string, never>;
    discover: {
        timeoutMs: number;
        /** 検索に使うローカル IPv4。null は OS 任せ */
        interface: string | null;
        /** UDP 応答ポート。0 は OS 任せ */
        port: number;
        includeAnnouncements: boolean;
    };
    describe: { location: string };
    browse: { location: string; objectId: string; start: number; count: number };
    getMetadata: { location: string; objectId: string; withChapters: boolean };
    probe: {
        location: string;
        objectId: string;
        /** 1 始まり。null は既定 (原本) */
        resourceIndex: number | null;
        timeRange: DlnaTimeRange | null;
    };
    startMove: {
        /** クライアントが生成する ID。進捗イベントと cancel の宛先の対応に使う */
        transferId: string;
        location: string;
        objectId: string;
        /** 1 始まり。null は既定 (原本) */
        resourceIndex: number | null;
        /** 保存先ファイル。sidecar が直接書く */
        outputPath: string;
        reconnectWithoutAuthentication: boolean;
        finalizeDelaySec: number;
    };
    /**
     * ストリーム保存。機器が配信する原本画質のストリームを保存先へ保存する (Move ではない。機器の録画もコピー回数も変わらない)。
     * DTCP-IP の録画は pydtcpip の save_stream、保護されていない録画は HTTP の複製で保存する。完了まで応答を保留する。
     * 許可の判定は呼び出し側 (StreamSavePolicy) で済ませてから送る。
     */
    startSave: {
        /** クライアントが生成する ID。進捗イベントと cancel の宛先の対応に使う */
        transferId: string;
        location: string;
        objectId: string;
        /** 1 始まり。null は既定 (原本) */
        resourceIndex: number | null;
        /** 保存先ファイル。sidecar が直接書く */
        outputPath: string;
    };
    resumeMove: { transferId: string; outputPath: string };
    /** 取消対象の RPC の id (クライアントが採番したもの) */
    cancel: { targetId: number };
    startReceive: {
        receiveId: string;
        /** 待受に使う私的 IPv4 アドレス (必須。null と 0.0.0.0 は sidecar が拒否する) */
        interface: string;
        port: number;
        name: string;
        /**
         * 受け入れる録画機の私的 IPv4 アドレス。1 件以上必須 (空配列は送らない)。
         * 型で空配列を防ぐため先頭要素を必須にしている
         */
        allowedSources: [string, ...string[]];
        outputDir: string;
    };
    stopReceive: { receiveId: string };
    startPlayback: {
        /** Service が採番する再生 ID (UUID)。stopPlayback と通知の宛先に使う */
        playbackId: string;
        /** 機器記述 URL (Operator が DB から取り出したもの。ブラウザへ渡さない) */
        location: string;
        objectId: string;
        /** 1 始まり。DTCP-IP の resource であること */
        resourceIndex: number;
        /** Service が 127.0.0.1 で待つ受け口のポート。sidecar はこの 1 か所へだけ接続する */
        feedPort: number;
        /** 受け口へ接続したときの先頭 64 文字の 16 進トークン (1 回限り) */
        feedToken: string;
        /** 再生する時間範囲 (DLNA の TimeSeekRange)。null は先頭から全体。HTTP の Range とは別 */
        timeRange: DlnaTimeRange | null;
    };
    stopPlayback: { playbackId: string };
    /** DTCP-IP 送出 (Source) を開始する。認証情報は sidecar の環境変数 (DTCP_SOURCE_CERTIFICATE / DTCP_SOURCE_PRIVATE_KEY) から読む */
    startDtcpSource: {
        interface: string;
        akePort?: number;
        httpPort?: number;
        liveUpstreamPort?: number;
        stateFile?: string;
    };
    /** 配信するファイルを登録する (contentId は英数字・_・- のみ、path は絶対パス、liveUrl は EPGStation 自身の /live/{id}.ts、mediaUrl は /media/{id}.m2ts。最大 1000 件) */
    registerDtcpContent: {
        items: Array<{ contentId: string } & ({ path: string } | { liveUrl: string } | { mediaUrl: string })>;
    };
    stopDtcpSource: Record<string, never>;
}

/** 各メソッドの result */
export interface DlnaSidecarResults {
    ping: { protocolVersion: number; pydtcpipVersion: string };
    discover: { devices: DlnaDevice[] };
    describe: { device: DlnaDevice };
    browse: {
        objects: DlnaObject[];
        numberReturned: number;
        totalMatches: number;
        updateId: number | null;
    };
    getMetadata: { object: DlnaObject; chapters: DlnaChapterList | null };
    probe: { probe: DlnaProbeResult };
    startMove: DlnaMoveResult;
    /** ストリーム保存の結果 (Move と同じ形。finalize は送らない) */
    startSave: DlnaMoveResult;
    resumeMove: DlnaMoveResult;
    cancel: DlnaSidecarCancelResult;
    startReceive: { receiveId: string; baseUrl: string | null };
    stopReceive: { stopped: boolean };
    /** 接続して復号を始めたら返す。以後の終了は playback 通知で知らせる */
    startPlayback: { playbackId: string };
    stopPlayback: { stopped: boolean };
    startDtcpSource: { akePort: number; httpPort: number; protocolInfo: string };
    registerDtcpContent: { registered: number };
    stopDtcpSource: { stopped: boolean };
}

/** エラー応答の data (値は文字列・数値・真偽・null のみ) */
export type DlnaSidecarErrorData = Record<string, string | number | boolean | null>;

/** sidecar が返すエラー本体 */
export interface DlnaSidecarErrorBody {
    code: string;
    message: string;
    data?: DlnaSidecarErrorData;
}

/**
 * クライアント側が使うエラーコード。sidecar 由来のコードとは別で、
 * 呼び出し元が「どの段階で止まったか」を判断できるようにする。
 */
export const DLNA_SIDECAR_ERROR_CODE = {
    /** 実行中に sidecar が終了した (再起動は自動で行う) */
    EXITED: 'SIDECAR_EXITED',
    /** 起動していない (再起動待ちを含む) */
    NOT_RUNNING: 'SIDECAR_NOT_RUNNING',
    /** stop() により停止した */
    STOPPED: 'SIDECAR_STOPPED',
    /** 応答待ちがタイムアウトした (cancel を送信する) */
    TIMEOUT: 'SIDECAR_TIMEOUT',
    /** 呼び出し元が Abort で取消した (cancel を送信する) */
    CANCELLED: 'SIDECAR_CANCELLED',
    /** 応答が result でも error でもない形だった */
    PROTOCOL: 'SIDECAR_PROTOCOL_ERROR',
    /** 起動 (spawn) に失敗した */
    START_FAILED: 'SIDECAR_START_FAILED',
} as const;

/** クライアント側が作るエラーコードの union */
export type DlnaSidecarClientErrorCode = (typeof DLNA_SIDECAR_ERROR_CODE)[keyof typeof DLNA_SIDECAR_ERROR_CODE];

/**
 * sidecar が返すエラーコードの一覧 (PROTOCOL.md のエラーコード表が正)。
 * 表に無いコードは sidecar の仕様違反として扱い、INTERNAL_ERROR に寄せる (isDlnaSidecarRemoteErrorCode で判定)。
 */
export const DLNA_SIDECAR_REMOTE_ERROR_CODES = [
    'PARSE_ERROR',
    'INVALID_REQUEST',
    'METHOD_NOT_FOUND',
    'INVALID_PARAMS',
    'URL_NOT_ALLOWED',
    'CREDENTIALS_REQUIRED',
    'INVALID_CREDENTIALS',
    'DLNA_ERROR',
    'DTCP_ERROR',
    'NOT_A_RECORDING',
    'RESOURCE_UNAVAILABLE',
    'OUTPUT_IN_USE',
    'DUPLICATE_ID',
    'DUPLICATE_TRANSFER',
    'TRANSFER_FAILED',
    'NOT_FOUND',
    'RESUME_STATE_INVALID',
    'ALREADY_RUNNING',
    'LISTEN_FAILED',
    'IO_ERROR',
    'CANCELLED',
    'INTERNAL_ERROR',
    // DTCP-IP 送出 (Source)
    'NOT_CONFIGURED',
    'NOT_RUNNING',
    'LIMIT_EXCEEDED',
] as const;

/** sidecar が返すエラーコードの union */
export type DlnaSidecarRemoteErrorCode = (typeof DLNA_SIDECAR_REMOTE_ERROR_CODES)[number];

/** DlnaSidecarError.code に入りうる全コード (クライアント側 + sidecar 側) */
export type DlnaSidecarErrorCode = DlnaSidecarClientErrorCode | DlnaSidecarRemoteErrorCode;

/**
 * 値が sidecar のエラーコード表に載っているかを判定する
 * @param value: string
 * @return boolean
 */
export const isDlnaSidecarRemoteErrorCode = (value: string): value is DlnaSidecarRemoteErrorCode => {
    return (DLNA_SIDECAR_REMOTE_ERROR_CODES as readonly string[]).includes(value);
};

/**
 * sidecar 呼び出しの失敗。code はクライアント側のコード (DLNA_SIDECAR_ERROR_CODE) か、
 * sidecar が返したエラーコード (DLNA_SIDECAR_REMOTE_ERROR_CODES)。data は sidecar が返した詳細。
 */
export class DlnaSidecarError extends Error {
    public readonly code: DlnaSidecarErrorCode;
    public readonly data: DlnaSidecarErrorData | undefined;

    /**
     * @param code: DlnaSidecarErrorCode エラーコード
     * @param message: string 利用者・ログ向けの説明 (秘密情報を含めない)
     * @param data?: DlnaSidecarErrorData 詳細
     */
    constructor(code: DlnaSidecarErrorCode, message: string, data?: DlnaSidecarErrorData) {
        super(message);
        this.name = 'DlnaSidecarError';
        this.code = code;
        this.data = data;
    }
}

/** sidecar の 1 行を解析した結果 */
export type DlnaSidecarInboundMessage =
    | { kind: 'result'; id: number; result: unknown }
    | { kind: 'error'; id: number; error: DlnaSidecarErrorBody }
    | { kind: 'malformed'; id: number }
    | { kind: 'notification'; notification: DlnaSidecarNotification }
    | { kind: 'playback'; notification: DlnaSidecarPlaybackNotification }
    | { kind: 'ignored' };

const TRANSFER_STATES: readonly string[] = [
    'PREPARING',
    'TRANSFERRING',
    'VERIFYING',
    'FINALIZING',
    'COMPLETED',
    'FAILED',
    'CANCELLED',
];

/**
 * 値がオブジェクト (配列でない) かを判定する
 * @param value: unknown
 * @return boolean
 */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && Array.isArray(value) === false;
}

/**
 * 転送イベントとして最低限の形を満たすかを判定する
 * @param value: Record<string, unknown>
 * @return boolean
 */
function isPlaybackEvent(value: Record<string, unknown>): boolean {
    return (
        typeof value.playbackId === 'string' &&
        (value.state === 'COMPLETED' || value.state === 'FAILED' || value.state === 'CANCELLED') &&
        typeof value.bytes === 'number'
    );
}

function isTransferEvent(value: Record<string, unknown>): boolean {
    return (
        typeof value.transferId === 'string' &&
        typeof value.state === 'string' &&
        TRANSFER_STATES.includes(value.state) === true &&
        typeof value.bytes === 'number' &&
        (value.total === null || typeof value.total === 'number') &&
        typeof value.finalizeSent === 'boolean'
    );
}

/**
 * sidecar の出力 1 行 (JSON 文字列) を解析する。
 * 不正な JSON や想定外の形は null を返す (呼び出し側が破棄する)。
 * 値そのものは例外・ログに含めない。
 * @param text: string 1 行 (前後の空白は除去済みであること)
 * @return DlnaSidecarInboundMessage | null
 */
export function parseDlnaSidecarLine(text: string): DlnaSidecarInboundMessage | null {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return null;
    }
    if (isRecord(value) === false) {
        return null;
    }

    if (typeof value.id === 'number' && Number.isSafeInteger(value.id) === true) {
        const id = value.id;
        if (isRecord(value.error) === true) {
            if (typeof value.error.code !== 'string' || typeof value.error.message !== 'string') {
                return { kind: 'malformed', id };
            }
            const error: DlnaSidecarErrorBody = { code: value.error.code, message: value.error.message };
            if (isRecord(value.error.data) === true) {
                error.data = value.error.data as DlnaSidecarErrorData;
            }

            return { kind: 'error', id, error };
        }
        if ('result' in value) {
            return { kind: 'result', id, result: value.result };
        }

        return { kind: 'malformed', id };
    }

    if (typeof value.event === 'string') {
        if (value.event === 'transfer' && isTransferEvent(value) === true) {
            return { kind: 'notification', notification: value as unknown as DlnaTransferEvent };
        }
        if (value.event === 'playback' && isPlaybackEvent(value) === true) {
            return { kind: 'playback', notification: value as unknown as DlnaPlaybackEvent };
        }

        return { kind: 'ignored' };
    }

    return null;
}
