/** The ordinal sequence represents separate files, not a continuous broadcast timeline. */
export interface FragmentIndexItem {
    segmentNo?: number;
    state: string;
    observedSize?: number;
    inspection?: string;
}
export interface PlaybackFragment {
    segmentNo: number;
    eligible: boolean;
}

/** Keep unknown ordinals blocked; eligibility is only a hint, the HTTP endpoint checks every read. */
export function buildContinuationPlaybackQueue(
    items: readonly FragmentIndexItem[],
    primaryCandidate: boolean,
): PlaybackFragment[] {
    if (items.length === 0 || items.length > 7) return [];
    const byOrdinal = new Map<number, FragmentIndexItem>();
    for (const item of items) {
        const n = item.segmentNo;
        if (n === undefined || !Number.isInteger(n) || n < 2 || n > 8 || byOrdinal.has(n)) return [];
        byOrdinal.set(n, item);
    }
    const queue: PlaybackFragment[] = [{ segmentNo: 1, eligible: primaryCandidate }];
    for (let n = 2; n <= Math.max(...byOrdinal.keys()); n++) {
        const item = byOrdinal.get(n);
        const size = item?.observedSize;
        queue.push({
            segmentNo: n,
            eligible:
                item?.state === 'closed' &&
                (item.inspection === undefined || item.inspection === 'present') &&
                typeof size === 'number' &&
                Number.isSafeInteger(size) &&
                size > 0 &&
                size % 188 === 0,
        });
    }
    return queue;
}

export type FragmentAdvance = { kind: 'next'; segmentNo: number } | { kind: 'blocked' | 'finished' | 'stopped' };
export function decideFragmentAdvance(
    queue: readonly PlaybackFragment[],
    current: number,
    enabled: boolean,
    genuineEnd: boolean,
    failed: boolean,
): FragmentAdvance {
    if (!enabled || !genuineEnd || failed || !queue.some(item => item.segmentNo === current && item.eligible))
        return { kind: 'stopped' };
    const next = queue.find(item => item.segmentNo === current + 1);
    if (!next) return queue.some(item => item.segmentNo > current) ? { kind: 'blocked' } : { kind: 'finished' };
    return next.eligible ? { kind: 'next', segmentNo: next.segmentNo } : { kind: 'blocked' };
}
