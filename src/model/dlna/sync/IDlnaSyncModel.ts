import type { DlnaCapability } from '../capability/DlnaCapability';

/**
 * 再生の経路。Service 内部だけで使い、URL を利用者へ返さない。
 * - ok (isDtcp false): 機器の URL を HTTP で中継する (非保護)
 * - dtcp: DTCP-IP の録画を sidecar で復号して中継する (保護)。URL は Operator の内側に留める
 * 保護の有無で拒否はしない。DTCP2 など未対応の方式・認証情報の無い DTCP-IP は conflict 扱い
 */
export type DlnaPlaybackResource =
    | { status: 'ok'; url: string; isDtcp: false; mimeType: string | null; sizeBytes: number | null; location: string }
    | { status: 'dtcp'; isDtcp: true; resourceIndex: number; mimeType: string | null; sizeBytes: number | null }
    | { status: 'notFound' | 'conflict' | 'unavailable' };

/**
 * 再生可否の状態 (GET /api/dlna/devices/{deviceId}/items/{itemId}/playback)
 * - available: 動画の MIME が確認できる再生候補がある
 * - unconfirmed: 候補はあるが再生できるか未確認 (DTCP-IP は実機未検証のためここになる)
 */
export type DlnaPlaybackStatus =
    | 'available'
    | 'unconfirmed'
    | 'no-resource'
    | 'device-offline'
    | 'stale'
    | 'no-credentials'
    | 'sidecar-unavailable'
    | 'not-authorized'
    | 'unsupported-protection';

/** 再生候補の版 (移動専用の版は含まない) */
export interface DlnaPlaybackResourceInfo {
    /** 録画内の番号 (1 始まり)。再生 API の resource に渡す */
    index: number;
    label: string;
    /** 原本か。null = 原本かどうか不明 */
    isOriginal: boolean | null;
    /** 変換版か。null = 不明 */
    isConverted: boolean | null;
    /** 候補には移動専用の版は含めないため常に false (項目の形を揃えるため残す) */
    isMoveOnly: false;
    isDtcp: boolean;
    /** 機器が広告した MIME 型。未指定・不正な値は null */
    mimeType: string | null;
    durationMs: number | null;
    resolution: string | null;
    /** 機器が広告した映像コーデック (例: MPEG-2)。不明は null。ブラウザが復号できない MPEG-2 を端末側で変換するかの判定に使う */
    videoCodec: string | null;
    /** DLNA.ORG_OP の時間シーク対応を機器が広告しているか。確認できなければ false */
    supportsTimeSeek: boolean;
}

/**
 * DTCP-IP の録画の復号に必要な接続情報 (Operator 内部用。API・Service へ返さない)。
 * notDtcp は HTTP 中継でよい版を指定したとき。
 */
export type DlnaPlaybackTarget =
    | { status: 'dtcp'; location: string; objectId: string; resourceIndex: number }
    | { status: 'notFound' | 'conflict' | 'unavailable' | 'notDtcp' };

/** 再生可否の応答 */
export interface DlnaPlaybackAvailability {
    status: DlnaPlaybackStatus;
    /** 利用者向けの説明 (available は null) */
    reason: string | null;
    resources: DlnaPlaybackResourceInfo[];
}

/** sidecar の状態 (API・画面の表示に使う) */
export type DlnaSidecarState = 'disabled' | 'stopped' | 'starting' | 'running' | 'error';

/** 直近の失敗 (利用者向けの説明と、判断に使うコード) */
export interface DlnaLastError {
    code: string;
    message: string;
    occurredAt: number;
}

/** DLNA 機能の状態 (GET /api/dlna/status の応答) */
export interface DlnaStatus {
    enabled: boolean;
    state: DlnaSidecarState;
    sidecarRunning: boolean;
    protocolVersion: number | null;
    pydtcpipVersion: string | null;
    /** 異常終了からの再起動回数 */
    restartCount: number;
    discoverIntervalSec: number;
    lastDiscoverAt: number | null;
    lastError: DlnaLastError | null;
    /** DTCP-IP の認証情報が設定されているか (中身は返さない) */
    dtcpCredentialsConfigured: boolean;
    /**
     * 保護コンテンツの受信・送信が使えるか (サーバ側の resolveDlnaCapability の結果)。
     * 画面は再現せずこの値を優先する
     */
    capability: DlnaCapability;
}

/** 機器探索の結果 (POST /api/dlna/discover の応答) */
export interface DlnaDiscoverResult {
    /** 探索で見つかった機器の数 (UDN で重複除去後) */
    foundCount: number;
    /** 情報を書き換えた機器の数 (新規・内容変更・オンライン復帰) */
    updatedCount: number;
    /** 探索で見つからなくなり、オンラインを外した機器の数 (行は残す) */
    offlineCount: number;
    /** describe に失敗し、探索時の情報で代用した機器の数 */
    describeFailedCount: number;
    discoveredAt: number;
}

/** 機器同期の結果 (POST /api/dlna/devices/{deviceId}/sync の応答) */
export interface DlnaSyncResult {
    deviceId: number;
    /** completed: 全件を見た / partial: 上限・時間切れで途中まで / failed: 機器の応答で中断 */
    status: 'completed' | 'partial' | 'failed';
    /** partial・failed の理由 (ITEM_LIMIT / CONTAINER_LIMIT / DEPTH_LIMIT / TIMEOUT / 機器のエラーコード) */
    reason: string | null;
    /** 今回の同期で見えた行数 (フォルダ・録画の合計) */
    seenCount: number;
    addedCount: number;
    updatedCount: number;
    unchangedCount: number;
    /** 同期後に stale (今回見えなかった) になっている行数 */
    staleCount: number;
    /** 上限・時間切れで途中までか。true の間は stale を立てない */
    truncated: boolean;
    durationMs: number;
    syncedAt: number;
}

/**
 * 1 件の録画の再取得の結果。
 * - refreshed: 機器から取り直して保存した (changed は残りコピー回数が変わったか)
 * - unavailable: DLNA 無効・sidecar 停止・機器や項目が無い・機器が応答しない・録画でなくなった (機器から消えた場合を含む)。保存した内容は変えない
 */
export interface DlnaItemRefreshResult {
    status: 'refreshed' | 'unavailable';
    /** 残りコピー回数が変わったか。unavailable は false */
    changed: boolean;
    /** 取り直す前の残りコピー回数 (不明・保存なしは null。0 と区別する) */
    copyCountBefore: number | null;
    /** 取り直した後の残りコピー回数 (不明・取得できなかったときは null) */
    copyCountAfter: number | null;
}

/** 機器の手動登録の結果 */
export interface DlnaRegisterDeviceResult {
    deviceId: number;
    /** 新しく追加したか。false は UDN が同じ既存の機器を更新した */
    created: boolean;
}

/**
 * DLNA 機器の探索・同期 (Operator 側)。sidecar の起動・停止と定期探索も担当する。
 * 機器・コンテンツの行は DlnaDB で保存し、Service は DB を読むだけにする。
 */
export default interface IDlnaSyncModel {
    /** 外部録画の指定リソースを sidecar に照会する。 */
    getPlaybackResource(deviceId: number, itemId: number, resourceIndex: number): Promise<DlnaPlaybackResource>;
    /**
     * DTCP-IP の録画の接続情報を返す (Operator 内部用)。
     * @param deviceId: number
     * @param itemId: number
     * @param resourceIndex: number
     * @return Promise<DlnaPlaybackTarget>
     */
    getPlaybackTarget(deviceId: number, itemId: number, resourceIndex: number): Promise<DlnaPlaybackTarget>;
    /**
     * 録画の再生可否と再生候補の版を返す。機器・項目が無ければ null。
     * @param deviceId: number
     * @param itemId: number
     * @return Promise<DlnaPlaybackAvailability | null>
     */
    getPlaybackAvailability(deviceId: number, itemId: number): Promise<DlnaPlaybackAvailability | null>;
    /**
     * dlna.enabled が true のときだけ sidecar を起動し、定期探索を始める。無効なら何もしない。
     * @return Promise<void>
     */
    start(): Promise<void>;

    /**
     * sidecar を止め、定期探索を止める。実行中の呼び出しは打ち切られる。
     * @return Promise<void>
     */
    stop(): Promise<void>;

    /**
     * 状態を返す (sidecar の起動状態・バージョン・直近のエラー)
     * @return Promise<DlnaStatus>
     */
    getStatus(): Promise<DlnaStatus>;

    /**
     * SSDP で機器を探し、機器の情報を保存する。同時に 1 件だけ動き、実行中なら同じ結果を待つ。
     * @return Promise<DlnaDiscoverResult>
     */
    discoverNow(): Promise<DlnaDiscoverResult>;

    /**
     * 機器のコンテンツを再帰的に読み、差分を保存する。機器ごとに同時 1 件。
     * @param deviceId: number
     * @return Promise<DlnaSyncResult>
     */
    syncDevice(deviceId: number): Promise<DlnaSyncResult>;

    /**
     * 1 件の録画だけを機器から取り直し、保存内容 (残りコピー回数など) を更新する。転送の完了後に残数を確かめる用途。
     * 失敗しても例外にせず unavailable を返す。機器から消えた録画の stale 化は、次の機器同期に任せる。
     * @param deviceId: number
     * @param objectId: string ContentDirectory の objectId
     * @return Promise<DlnaItemRefreshResult>
     */
    refreshItem(deviceId: number, objectId: string): Promise<DlnaItemRefreshResult>;

    /**
     * 機器記述 URL を指定して機器を登録する (SSDP で見つからない機器用)。UDN が同じ機器は更新する。
     * 機器記述を取得できたときだけ保存し、保存済みの録画やキャッシュには触れない。
     * @param location: string 機器記述 URL
     * @return Promise<DlnaRegisterDeviceResult>
     * @throws Error 'DLNA_DISABLED' / 'SIDECAR_UNAVAILABLE' / 'INVALID_LOCATION' / 'LOCATION_NOT_ALLOWED' / 'DEVICE_UNREACHABLE' / 'INVALID_UDN'
     */
    registerDevice(location: string): Promise<DlnaRegisterDeviceResult>;
}
