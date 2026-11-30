import type { NativeSeekRange } from '@/util/NativeSeekBarUtil';

/** CM 区間の末尾からこの秒数以内は通常の再生として扱い、スキップを掛けない (区間の境界での往復を防ぐ) */
export const CM_SKIP_TAIL_GUARD_SEC = 1;

/**
 * 再生位置が CM 区間の中にあれば、その区間の末尾へ飛ばす先の位置を返す。
 * 同じ区間は一度だけ飛ばす (lastSkippedStart に前回飛ばした区間の開始を渡す)。区間の外へ手動で出たら呼び出し側が null に戻す。
 * @param ranges CM 区間 (秒)
 * @param position 現在位置 (秒)
 * @param lastSkippedStart 直前に飛ばした区間の開始 (未なら null)
 * @return { target, start } 飛ばす先と区間の開始。飛ばさないなら null
 */
export function findCmSkipTarget(
    ranges: readonly NativeSeekRange[],
    position: number,
    lastSkippedStart: number | null,
): { target: number; start: number } | null {
    if (!Number.isFinite(position)) return null;
    for (const range of ranges) {
        if (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.end <= range.start) continue;
        if (range.start === lastSkippedStart) continue;
        if (position < range.start || position >= range.end - CM_SKIP_TAIL_GUARD_SEC) continue;

        return { target: range.end, start: range.start };
    }

    return null;
}
