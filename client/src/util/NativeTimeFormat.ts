/**
 * ネイティブプレイヤーの操作バーに出す時刻 (秒) を
 * `m:ss` または `h:mm:ss` の文字列にする。
 * 負の値・NaN・Infinity は 0 として扱う。
 */
export function formatNativeTime(seconds: number): string {
    const value = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
    const hours = Math.floor(value / 3600);
    const minutes = Math.floor(value / 60) % 60;
    const minuteText = hours > 0 ? String(minutes).padStart(2, '0') : String(minutes);

    return `${hours > 0 ? `${hours}:` : ''}${minuteText}:${String(value % 60).padStart(2, '0')}`;
}
