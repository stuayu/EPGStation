import type { DlnaCapability } from '../capability/DlnaCapability';

/** Service 内部だけで使用し、URL を利用者へ返さない。 */
export type DlnaPlaybackResource =
    | { status: 'ok'; url: string; isDtcp: false; mimeType: string | null; sizeBytes: number | null; location: string }
    | { status: 'notFound' | 'conflict' | 'protected' | 'unavailable' };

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
 * DLNA 機器の探索・同期 (Operator 側)。sidecar の起動・停止と定期探索も担当する。
 * 機器・コンテンツの行は DlnaDB で保存し、Service は DB を読むだけにする。
 */
export default interface IDlnaSyncModel {
    /** 外部録画の指定リソースを sidecar に照会する。 */
    getPlaybackResource(deviceId: number, itemId: number, resourceIndex: number): Promise<DlnaPlaybackResource>;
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
}
