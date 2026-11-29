/** 操作バーを自動的に隠すまでの時間 (ms)。DPlayer の既定 (Controller.setAutoHide の 3000ms) に合わせる */
export const NATIVE_CONTROLS_AUTO_HIDE_MS = 3000;

/** 自動非表示を許すかの判定入力 */
export interface NativeControlsAutoHideInput {
    /** 読み込みが終わり映像を出せる状態か */
    ready: boolean;
    /** 配信・録画が終端まで来たか */
    ended: boolean;
    /** エラー表示中か */
    hasError: boolean;
    /** 利用者が再生を求めているか (一時停止で false) */
    wantsPlayback: boolean;
    /** バッファリング中か */
    isBuffering: boolean;
    /** ポインタ押下・フォーカス・設定メニューなどの操作中か */
    interacting: boolean;
}

/**
 * 操作バーを自動的に隠してよいかを決める。再生中 (再生を求めていて、バッファリングしていない) で、
 * 操作中でなく、エラー・終了・読み込み中でもないときだけ true。一時停止中は常に表示する (DPlayer と同じ)。
 * @param input 判定入力
 * @return true なら一定時間の後に隠してよい
 */
export const canAutoHideNativeControls = (input: NativeControlsAutoHideInput): boolean =>
    input.ready === true &&
    input.ended !== true &&
    input.hasError !== true &&
    input.wantsPlayback === true &&
    input.isBuffering !== true &&
    input.interacting !== true;
