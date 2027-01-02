import type { NativeSeekRange } from './NativeSeekBarUtil';

/** ネイティブ画質メニューの 1 項目。label は画面側 (PlaybackLabelUtil) が作った文字列をそのまま受ける */
export interface NativeQualityOption {
    label: string;
    mode: number;
    description?: string;
}

/** 再生・一時停止ボタンが次に行う操作 */
export type NativeToggleAction = 'play' | 'pause';

/**
 * 再生・一時停止ボタンの動作を決める。再生中・バッファリング中 (利用者が再生を求めている) なら一時停止、
 * それ以外は再生。バッファリング中は isPlaying が false になるため、isPlaying だけで判定しない。
 * @param input isPlaying: 映像が実際に再生中か / wantsPlayback: 利用者が再生を求めているか
 * @return 'pause' なら一時停止、'play' なら再生
 */
export const resolveNativeToggleAction = (input: { isPlaying: boolean; wantsPlayback: boolean }): NativeToggleAction =>
    input.isPlaying === true || input.wantsPlayback === true ? 'pause' : 'play';

/**
 * 再生ボタンのアイコンを「一時停止」にするか。押すと一時停止になる状態のときだけ、読み込み完了後に出す。
 * @param input ready: 読み込み完了か / isPlaying / wantsPlayback
 * @return true なら pause アイコン
 */
export const resolveNativeShowPauseIcon = (input: { ready: boolean; isPlaying: boolean; wantsPlayback: boolean }): boolean =>
    input.ready === true && resolveNativeToggleAction(input) === 'pause';

/**
 * `clock` 受信後の「再生を求めているか」を決める。再生中なら求めている。読み込み完了後に再生でも
 * バッファリングでもない報告が来たときだけ止めたと見なす。バッファリング中は意図を変えない
 * (一時停止中にバッファリングが報告されても、停止の意図を取り消さない)。
 * @param input 現在の意図・読み込み完了か・再生中か・バッファリング中か
 * @return 次の wantsPlayback
 */
export const resolveWantsPlaybackAfterClock = (input: {
    wantsPlayback: boolean;
    ready: boolean;
    playing: boolean;
    buffering: boolean;
}): boolean => {
    if (input.playing === true) return true;
    if (input.ready === true && input.buffering !== true) return false;

    return input.wantsPlayback;
};

/**
 * バッファ済みの終端位置 (絶対位置・秒) を求める。
 * ネイティブの bufferedSec は「現在位置から先に読み込み済みの秒数」なので、統計を取った時点の絶対位置に足す。
 * 録画の時刻軸は絶対位置 (iOS の HLS オフセット込み) で扱う。ライブ・未取得は 0。
 * @param input anchor: 統計を取った時点の絶対位置 (未取得は null) / bufferedSec: 先行秒数
 * @return バッファ済みの終端 (秒)
 */
export const resolveNativeBufferedEnd = (input: { isLive: boolean; anchor: number | null; bufferedSec: number }): number => {
    if (input.isLive === true || input.anchor === null || Number.isFinite(input.anchor) === false) return 0;
    const ahead = Number.isFinite(input.bufferedSec) ? Math.max(0, input.bufferedSec) : 0;

    return Math.max(0, input.anchor + ahead);
};

/** 数値を秒として安全に使える値へ直す (NaN・負・無限大は 0) */
const toSafeSeconds = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);

/**
 * 録画の再生位置 (論理時間軸・秒) を API の戻り値へ直す。ライブは 0。
 * @param position 論理再生位置 (秒)
 * @return 0 以上の有限値
 */
export const resolveNativePlaybackPosition = (position: number): number => toSafeSeconds(position);

/**
 * 録画の総時間 (秒) を API の戻り値へ直す。未確定・NaN は 0。
 * @param duration 総時間 (秒)
 * @return 0 以上の有限値
 */
export const resolveNativePlaybackDuration = (duration: number): number => toSafeSeconds(duration);

/**
 * CM チャプターのブロック (startAt / endAt) をシークバーの CM 区間 (start / end) へ変換する。
 * @param blocks getCmBlocks() の戻り値
 * @return NativeSeekRange[] シークバーに渡す区間
 */
export const toNativeCmRanges = (blocks: ReadonlyArray<{ startAt: number; endAt: number }>): NativeSeekRange[] =>
    blocks.map(block => ({ start: block.startAt, end: block.endAt }));

/**
 * 画質メニューで選択中として出す mode を決める。親が渡さなければ再生中の mode (props.mode) を使う。
 * @param current 親が渡した選択中の mode (無ければ null)
 * @param mode 再生中の mode
 * @return 選択中の mode
 */
export const resolveNativeCurrentQualityMode = (current: number | null, mode: number): number | null => {
    if (current !== null && Number.isInteger(current)) return current;

    return Number.isInteger(mode) ? mode : null;
};

/**
 * 画質の選択で `qualityChange` を出してよいか。今の画質と同じなら読み直しを起こさないため出さない。
 * @param next 選んだ mode
 * @param current 今の選択中 mode
 * @return true なら親へ通知する
 */
export const shouldEmitQualityChange = (next: number, current: number | null): boolean =>
    Number.isInteger(next) && next !== current;

/**
 * 端末の時計の報告を受けた後の録画の全長 (秒)。
 * 変換 HLS の時計の長さは配信開始位置からの変換済み分でしかないため使わない。iOS も時計の長さは使わない。
 * @return 元ファイルを直接再生している Android だけ時計の長さ、それ以外は現在の全長
 */
export const resolveNativeClockTotalDuration = (options: {
    current: number;
    clockDurationSec: number | null;
    sourceKind: 'file' | 'hls' | null;
    os: string | null;
}): number => {
    const { current, clockDurationSec, sourceKind, os } = options;
    if (os === 'ios' || sourceKind === 'hls') return current;

    return clockDurationSec !== null && clockDurationSec > 0 ? clockDurationSec : current;
};
