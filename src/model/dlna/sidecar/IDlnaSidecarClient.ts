import {
    DlnaSidecarMethod,
    DlnaSidecarNotification,
    DlnaSidecarPlaybackNotification,
    DlnaSidecarParams,
    DlnaSidecarResults,
} from './DlnaSidecarProtocol';

/** sidecar の起動オプション */
export interface DlnaSidecarClientOption {
    /** 実行ファイル。shell を通さずそのまま spawn する */
    executable: string;
    /** 引数の配列。空白や記号を含んでも 1 引数として渡る */
    args?: string[];
    /** 作業ディレクトリ */
    cwd?: string;
    /**
     * 子プロセスへ追加する環境変数 (例: PYDTCPIP_CERTIFICATE)。
     * 値は秘密情報になりうるため、ログ・例外へ出さない。undefined の項目は子プロセスから未設定にする。
     */
    env?: Record<string, string | undefined>;
    /** 1 行の上限バイト数。超えた行は捨てる (既定 1 MiB) */
    maxLineBytes?: number;
    /** 異常終了後の再起動待ちの初期値 (既定 1 秒。失敗が続くと 2 倍ずつ伸びる) */
    restartBaseDelayMs?: number;
    /** 再起動待ちの上限 (既定 60 秒) */
    restartMaxDelayMs?: number;
    /** stop() で stdin を閉じてから強制終了するまでの待ち (既定 5 秒) */
    stopTimeoutMs?: number;
}

/** 1 回の呼び出しのオプション */
export interface DlnaSidecarCallOption {
    /**
     * 応答待ちの上限 (ミリ秒)。超えたら cancel RPC を送って reject する。
     * 移動など長時間の処理には付けない (タイムアウトで移動そのものを取り消すため)。
     */
    timeoutMs?: number;
    /** Abort されたら cancel RPC を送って reject する */
    signal?: AbortSignal;
}

/**
 * DLNA sidecar との RPC クライアント。DI 対象 (ModelContainerSetter への登録は呼び出し側の判断)。
 * 通知は 'event' で流す (現状は転送イベント DlnaSidecarNotification のみ)。
 */
export default interface IDlnaSidecarClient {
    /**
     * sidecar を起動する。起動中または再起動待ちなら何もしない。
     * stop() の直後に呼ぶ場合は、stop() の Promise の解決を待ってから呼ぶこと (終了前は無視される)。
     * @param option: DlnaSidecarClientOption
     */
    start(option: DlnaSidecarClientOption): void;

    /**
     * sidecar を停止する。実行中の呼び出しは SIDECAR_STOPPED で reject し、再起動はしない。
     * @return Promise<void> プロセスの終了後に解決する
     */
    stop(): Promise<void>;

    /**
     * sidecar の RPC を 1 回呼ぶ。
     * @param method: DlnaSidecarMethod
     * @param params: DlnaSidecarParams[M]
     * @param option?: DlnaSidecarCallOption
     * @return Promise<DlnaSidecarResults[M]> 応答の result (型のみ。実行時の検証はしない)
     */
    call<M extends DlnaSidecarMethod>(
        method: M,
        params: DlnaSidecarParams[M],
        option?: DlnaSidecarCallOption,
    ): Promise<DlnaSidecarResults[M]>;

    /** 子プロセスが動いていて停止要求がないか */
    isRunning(): boolean;

    /** 異常終了からの再起動回数 */
    readonly restartCount: number;

    /**
     * 通知を購読する
     * @param event: 'event'
     * @param listener: 転送イベントを受け取る関数
     */
    on(event: 'event', listener: (notification: DlnaSidecarNotification) => void): this;
    /**
     * DTCP-IP 再生の終了通知を購読する
     * @param event: 'playback'
     * @param listener: 再生の終了を受け取る関数
     */
    on(event: 'playback', listener: (notification: DlnaSidecarPlaybackNotification) => void): this;

    /**
     * 通知の購読を解除する
     * @param event: 'event'
     * @param listener: on で渡した関数
     */
    off(event: 'event', listener: (notification: DlnaSidecarNotification) => void): this;
    /**
     * 再生の終了通知の購読を解除する
     * @param event: 'playback'
     * @param listener: on で渡した関数
     */
    off(event: 'playback', listener: (notification: DlnaSidecarPlaybackNotification) => void): this;
}
