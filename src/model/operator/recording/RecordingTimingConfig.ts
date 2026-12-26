/**
 * 録画のタイミング設定。
 *
 * 3 つの「N 秒」を分けて扱う。混同しやすいので用語を固定する。
 *
 * - **張り付き (prep)**: 予約開始時刻の N 秒前にチューナーを確保してストリームを開き、
 *   EIT[p/f] の監視を始める。ここではまだ録画ファイルへ書かない。
 * - **開始マージン (startMargin)**: 予約開始時刻の N 秒前から実際の録画開始を許可する。
 * - **終了マージン (endMargin)**: 予約終了時刻の N 秒後まで録画を続ける。
 *
 * EPGStation の既定は開始・終了とも 5 秒。EDCB の EpgTimerSrvSetting 既定値は開始 5 秒 / 終了 2 秒で、
 * EPGStation の終了既定 5 秒とは一致しない。張り付き既定 120 秒も EPGStation 独自の設定値。
 *
 * いずれも**負値は受け付けない** (0 未満は 0 に丸める)。
 */

export interface RecordingTimingConfig {
    // 予約開始時刻の何 ms 前からチャンネルを開いて張り付くか
    prepMs: number;
    // 予約開始時刻の何 ms 前から録画開始してよいか
    startMarginMs: number;
    // 予約終了時刻の何 ms 後まで録画するか
    endMarginMs: number;
}

/**
 * 既定の張り付き時間 (ms)。
 * EPGStation 独自の既定値 (2 分前)。EDCB の RecAppWakeTime 既定は 2 分だが別設定であり、
 * 同じ動作・適用条件を意味するものではない。
 */
export const DEFAULT_PREP_MS = 2 * 60 * 1000;

/**
 * 既定の開始・終了マージン (ms)。
 * EPGStation の既定値 (開始 5 秒 / 終了 5 秒)。EDCB (EpgTimerSrvSetting) の既定値は開始 5 秒 / 終了 2 秒。
 */
export const DEFAULT_START_MARGIN_MS = 5 * 1000;
export const DEFAULT_END_MARGIN_MS = 5 * 1000;

export const DEFAULT_RECORDING_TIMING_CONFIG: Readonly<RecordingTimingConfig> = Object.freeze({
    prepMs: DEFAULT_PREP_MS,
    startMarginMs: DEFAULT_START_MARGIN_MS,
    endMarginMs: DEFAULT_END_MARGIN_MS,
});

// 張り付いてから録画開始判定までに最低限確保したい時間。
// 開始マージンと張り付きが同時刻だと、ストリームを開いた瞬間に開始判定が走り
// EIT を 1 度も読めないまま録画が始まる
const MIN_PREP_LEAD_MS = 5 * 1000;

// 極端な値で予約管理が壊れないようにする上限
const MAX_SEC = 6 * 60 * 60;

/**
 * 秒指定の設定値を ms へ直す。負値・非数・範囲外は既定へ丸める
 * @param value: unknown
 * @param fallbackSec: number
 * @return number ms
 */
const toMs = (value: unknown, fallbackSec: number): number => {
    if (typeof value !== 'number' || Number.isFinite(value) === false) {
        return fallbackSec * 1000;
    }

    // マイナスは受け付けない
    return Math.round(Math.min(MAX_SEC, Math.max(0, value)) * 1000);
};

/**
 * config から録画タイミング設定を組み立てる。
 *
 * 予約個別のマージンがあれば共通設定・時刻指定用設定より優先する。
 * 個別値が無い場合は `recording.startMarginSec` / `endMarginSec` と
 * `timeSpecifiedStartMargin` / `timeSpecifiedEndMargin` の大きい方を使う。
 * この解決関数は programId 予約にも使われるため、後者の時刻指定用設定が
 * programId 予約にも適用される現行挙動を含む。挙動変更はこのコメント修正では行わない。
 *
 * @param recording: unknown config.recording 相当
 * @param timeSpecifiedStartMarginSec: number config.timeSpecifiedStartMargin
 * @param timeSpecifiedEndMarginSec: number config.timeSpecifiedEndMargin
 * @return RecordingTimingConfig
 */
export const resolveRecordingTimingConfig = (
    recording: unknown,
    timeSpecifiedStartMarginSec: number,
    timeSpecifiedEndMarginSec: number,
    reservation?: { startMarginSec?: number | null; endMarginSec?: number | null },
): RecordingTimingConfig => {
    const source = recording !== null && typeof recording === 'object' ? (recording as { [key: string]: unknown }) : {};

    const startMarginMs =
        reservation?.startMarginSec != null
            ? toMs(reservation.startMarginSec, DEFAULT_START_MARGIN_MS / 1000)
            : Math.max(
                  toMs(source.startMarginSec, DEFAULT_START_MARGIN_MS / 1000),
                  // 既存の時刻指定設定は未設定でも 0 扱い。新設定側の既定を打ち消さないようにする
                  toMs(timeSpecifiedStartMarginSec, 0),
              );
    const endMarginMs =
        reservation?.endMarginSec != null
            ? toMs(reservation.endMarginSec, DEFAULT_END_MARGIN_MS / 1000)
            : Math.max(toMs(source.endMarginSec, DEFAULT_END_MARGIN_MS / 1000), toMs(timeSpecifiedEndMarginSec, 0));

    // 張り付きは必ず録画開始マージンより前にする
    const prepMs = Math.max(toMs(source.prepRecSec, DEFAULT_PREP_MS / 1000), startMarginMs + MIN_PREP_LEAD_MS);

    return {
        prepMs: prepMs,
        startMarginMs: startMarginMs,
        endMarginMs: endMarginMs,
    };
};
