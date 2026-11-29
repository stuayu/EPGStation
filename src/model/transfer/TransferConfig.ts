import IConfigFile from '../IConfigFile';

/** config.yml の transfer 項目を解決した値 (既定値を埋め、範囲へ丸めたもの) */
export interface ResolvedTransferConfig {
    // 同時に実行する転送の上限 (機器ごとの同時 1 とは別)
    maxConcurrent: number;
    // 録画中の本数がこの値以上なら新規の転送を開始しない。0 なら録画を待たない
    waitWhileRecordingCount: number;
    // FINALIZE の前に待つ秒数 (機器による。0〜60)
    finalizeDelaySec: number;
    // ダビング受信の待受ポート (pydtcpip の既定 57000)
    receivePort: number;
}

export namespace TransferConfig {
    export const DEFAULT_MAX_CONCURRENT = 1;
    export const MAX_CONCURRENT_LIMIT = 4;
    export const DEFAULT_WAIT_WHILE_RECORDING_COUNT = 1;
    export const DEFAULT_FINALIZE_DELAY_SEC = 0;
    export const MAX_FINALIZE_DELAY_SEC = 60;
    export const DEFAULT_RECEIVE_PORT = 57000;
}

/**
 * 値を整数の範囲へ丸める。数値でなければ既定値
 * @param value: unknown
 * @param fallback: number
 * @param min: number
 * @param max: number
 * @return number
 */
const clampInt = (value: unknown, fallback: number, min: number, max: number): number => {
    if (typeof value !== 'number' || Number.isFinite(value) === false) return fallback;

    return Math.min(max, Math.max(min, Math.floor(value)));
};

/**
 * config.yml の transfer 項目を解決する純粋関数。未指定・不正値は既定へ、範囲外は端へ丸める
 * @param input: IConfigFile['transfer'] | undefined
 * @return ResolvedTransferConfig
 */
export const resolveTransferConfig = (input: IConfigFile['transfer'] | undefined): ResolvedTransferConfig => {
    const source = input ?? {};

    return {
        maxConcurrent: clampInt(
            source.maxConcurrent,
            TransferConfig.DEFAULT_MAX_CONCURRENT,
            1,
            TransferConfig.MAX_CONCURRENT_LIMIT,
        ),
        waitWhileRecordingCount: clampInt(
            source.waitWhileRecordingCount,
            TransferConfig.DEFAULT_WAIT_WHILE_RECORDING_COUNT,
            0,
            10,
        ),
        finalizeDelaySec: clampInt(
            source.finalizeDelaySec,
            TransferConfig.DEFAULT_FINALIZE_DELAY_SEC,
            0,
            TransferConfig.MAX_FINALIZE_DELAY_SEC,
        ),
        receivePort: clampInt(source.receivePort, TransferConfig.DEFAULT_RECEIVE_PORT, 1, 65535),
    };
};
