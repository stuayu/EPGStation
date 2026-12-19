const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const JST_MS = 9 * HOUR_MS;

/** Japanese calendar day intersecting the top grid row, not the fetch start day.
 * Clamps iOS elastic offsets and avoids jumping to the first unloaded hour.
 */
export function guideViewportDay(startAt, scrollTop, hourPx, hours) {
    if (!Number.isFinite(startAt) || startAt <= 0 || !Number.isFinite(scrollTop) ||
        !Number.isFinite(hourPx) || hourPx <= 0 || !Number.isFinite(hours) || hours <= 0) return null;
    const offset = Math.max(0, Math.min(hours * HOUR_MS - 1, Math.floor(scrollTop / hourPx * HOUR_MS)));
    return Math.floor((startAt + offset + JST_MS) / DAY_MS) * DAY_MS - JST_MS;
}
