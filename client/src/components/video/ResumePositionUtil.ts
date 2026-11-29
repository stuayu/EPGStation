/**
 * 視聴 URL の position (秒) を初回再生位置として読む。
 * 数値として解釈できない値・負の値は指定なし (null) として扱う
 * @param value: vue-router の query の値 (文字列・配列・未指定)
 * @return number | null
 */
export function parseRequestedPlayPosition(value: unknown): number | null {
    const raw = Array.isArray(value) ? value[0] : value;
    if (typeof raw !== 'string' || raw.trim() === '') return null;
    const seconds = Number(raw);

    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

/**
 * 要求された再生位置が動画の長さの範囲内か。長さが分からないときは使わない (範囲外として無視する)
 * @param position: number 要求位置 (秒)
 * @param duration: number 動画の長さ (秒)
 * @return boolean
 */
export function isRequestedPlayPositionInRange(position: number, duration: number): boolean {
    return Number.isFinite(duration) && duration > 0 && Number.isFinite(position) && position >= 0 && position < duration;
}
