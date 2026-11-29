import { PlaybackRestartReason, shouldPreservePausedPlayback } from '../../../src/util/PlaybackPauseIntentUtil';

/** 読み直し後の自動再生を決める入力 */
export interface NativeAutoplayIntentInput {
    /** 初回の読み込みか (利用者の操作がまだ無い。初回は従来どおり再生を始める) */
    initial: boolean;
    /**
     * 利用者が再生を求めているか (NativeVideo の wantsPlayback)。
     * 一時停止で false、再生中・バッファリング中の再生希望で true になる。isPlaying だけでは判定しない
     */
    wantsPlayback: boolean;
    /** 読み直しの理由。一時停止の扱いは PlaybackPauseIntentUtil の判定に従う */
    reason: PlaybackRestartReason;
}

/**
 * 読み直し (配信先の変更・再試行・停止からの復旧・デコーダ切替) の後で自動再生するかを決める。
 * 一時停止していたなら一時停止のまま、再生を求めていた (再生中・バッファリング中を含む) なら再生を続ける。
 * 初回は常に再生を始める。
 * @param input 初回かどうか・再生希望・読み直しの理由
 * @return true なら読み込み後に再生する
 */
export const resolveNativeAutoplay = (input: NativeAutoplayIntentInput): boolean => {
    if (input.initial === true) return true;
    const wasPaused = input.wantsPlayback !== true;

    return shouldPreservePausedPlayback(wasPaused, input.reason) !== true;
};

/**
 * 録画の読み直しで使う再生位置を決める。シーク中は確定済みのシーク位置を優先し、
 * 古い論理時計 (シーク前の位置) で上書きしない。それ以外は現在の論理再生時計から取る。
 * @param seeking 録画のシークが進行中か
 * @param pendingPosition 直近に確定したシーク位置 (秒)
 * @param clockPosition 現在の論理再生時計 (秒)
 * @return 読み直しに使う再生位置 (秒)
 */
export const resolveRetryPosition = (seeking: boolean, pendingPosition: number, clockPosition: number): number => {
    const position = seeking === true ? pendingPosition : clockPosition;

    return Number.isFinite(position) && position >= 0 ? position : 0;
};

/**
 * 再試行要求を受け付けるか。読み直しが進行中の間に来た再試行 (連打) は、進行中の読み直しが
 * 同じ配信・同じ意図で動くため捨てる。配信先の変更 (channelId / mode) は進行中でも受け付ける。
 * @param reloadInFlight 読み直しが進行中か
 * @return true なら再試行を実行する
 */
export const shouldAcceptRetry = (reloadInFlight: boolean): boolean => reloadInFlight !== true;
