/** リレー元・先の時間的な対応関係を検証する。イベントIDの再利用による誤予約を防ぐ。 */
interface RelayInterval {
    startAt: number;
    endAt: number;
}

const validInterval = (value: RelayInterval): boolean =>
    Number.isFinite(value.startAt) && Number.isFinite(value.endAt) && value.endAt > value.startAt;

export function isRelayParentCurrent(
    reserve: RelayInterval,
    parent: { startAt: number; duration: number },
    toleranceMs: number,
): boolean {
    if (!validInterval(reserve) || !Number.isFinite(parent.startAt)) return false;
    // duration が 0/1 の場合は放送時間未定として許容する。
    if (!Number.isFinite(parent.duration) || parent.duration < 0) return false;
    if (!Number.isFinite(toleranceMs) || toleranceMs < 0) return false;
    return Math.abs(parent.startAt - reserve.startAt) <= toleranceMs;
}

export function isRelayTargetCurrent(
    reserve: RelayInterval,
    target: RelayInterval,
    now: number,
    toleranceMs: number,
): boolean {
    if (!validInterval(reserve) || !validInterval(target)) return false;
    if (!Number.isFinite(now) || !Number.isFinite(toleranceMs) || toleranceMs < 0) return false;
    if (target.endAt <= now) return false;
    if (target.startAt < reserve.startAt - toleranceMs) return false;
    if (target.startAt > reserve.endAt + toleranceMs) return false;
    // リレー先が先に始まっていても、元の終了付近まで続く番組なら許容する。
    if (target.endAt < reserve.endAt - toleranceMs) return false;
    return true;
}
