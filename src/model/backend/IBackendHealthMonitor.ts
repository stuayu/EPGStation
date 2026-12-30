import { BackendBreakerState } from './BackendCircuitBreaker';

export interface BackendHealthMessage {
    origin: 'operator' | 'service';
    instanceId: string;
    backendId: string;
    breakerState: BackendBreakerState;
    openedAt: number | null;
    streamFailedAt: number | null;
    streamSucceededAt: number | null;
    activeUpstreams: number;
    sequence: number;
    at: number;
}

/** バックエンドの健全性。HTTP の状態取得とストリーム取得の結果を組み合わせて決める */
export type BackendHealth = 'healthy' | 'degraded' | 'down';

/** 1 バックエンドの実行時の状態 (Service プロセス内メモリ) */
export interface BackendRuntimeSnapshot {
    backendId: string;
    health: BackendHealth;
    breaker: {
        state: BackendBreakerState;
        consecutiveFailures: number;
        openedAt: number | null;
    };
    /** 直近の getStatus() の結果 (未実施なら null) */
    lastStatus: { ok: boolean; checkedAt: number; error: string | null } | null;
    /** 直近のストリーム取得の結果 (未実施なら null) */
    lastStream: { ok: boolean; at: number; error: string | null } | null;
    /** 今張っている上流の数 (maxConcurrent の判定に使う) */
    activeUpstreams: number;
    /** 直近のエラー (認証情報は伏せてある) */
    lastError: string | null;
}

/**
 * バックエンドの死活監視と遮断器の状態を持つ。
 * 監視は Service プロセスのライブ用だけで動かし、チューナーを占有する処理はしない。
 */
export default interface IBackendHealthMonitor {
    configureSharing(origin: 'operator' | 'service', send: (message: BackendHealthMessage) => void): void;
    receiveSharedHealth(message: unknown): void;
    clearRemoteHealth(): void;
    canAttemptLocally(backendId: string): boolean;
    isRemoteOpen(backendId: string): boolean;

    /**
     * 定期監視を開始する (既に開始済みなら何もしない)。タイマーは unref する
     */
    ensureStarted(): void;

    /**
     * 定期監視を止める
     */
    stop(): void;

    /**
     * 全 enabled バックエンドの getStatus() を 1 回ずつ取る (タイムアウトは 5 秒)
     * @return Promise<void>
     */
    probeAll(): Promise<void>;

    /**
     * 状態のスナップショットを返す。未知の id は既定値 (healthy / closed) を返す
     * @param backendId: string
     * @return BackendRuntimeSnapshot
     */
    getSnapshot(backendId: string): BackendRuntimeSnapshot;

    /**
     * 今この時点で候補に入れてよいか (遮断器が open でなく、half-open の試験中でない)
     * @param backendId: string
     * @return boolean
     */
    canAttempt(backendId: string): boolean;

    /**
     * ストリーム取得を開始したことを記録する (half-open の試験の開始)
     * @param backendId: string
     */
    beginStreamAttempt(backendId: string, owner?: symbol): boolean;
    cancelStreamAttempt?(backendId: string, owner: symbol): void;

    /**
     * ストリーム取得の成功 (初回データを受けた) を記録する
     * @param backendId: string
     */
    reportStreamSuccess(backendId: string): void;

    /**
     * ストリーム取得の失敗 (接続失敗・無データ・配信中の上流切断) を記録する
     * @param backendId: string
     * @param message: string エラー内容 (記録時に認証情報を伏せる)
     */
    reportStreamFailure(backendId: string, message: string): void;

    /**
     * 上流を 1 本張ったことを数える
     * @param backendId: string
     */
    retainUpstream(backendId: string): void;

    /**
     * 上流を 1 本閉じたことを数える
     * @param backendId: string
     */
    releaseUpstream(backendId: string): void;

    /**
     * 今張っている上流の数
     * @param backendId: string
     * @return number
     */
    getActiveUpstreams(backendId: string): number;
}
