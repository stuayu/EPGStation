import type { PlaybackFragment } from './ContinuationPlaybackQueue';

export interface MeasuredFragmentRange {
    segmentNo: number;
    startSec: number;
    endSec: number;
    durationSec: number;
}
export interface MeasuredTimeline {
    ranges: MeasuredFragmentRange[];
    totalSec: number;
    complete: boolean;
}

/** Bounds are defensive, not an estimate of a broadcast's length. */
export function validFragmentDuration(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0.001 && value <= 7 * 86400;
}

/** Only the observed contiguous prefix. Never assign a zero duration to unknown or missing media. */
export function buildMeasuredTimeline(
    queue: readonly PlaybackFragment[],
    durations: Readonly<Partial<Record<number, number>>>,
    start: 1 | 2 = queue[0]?.eligible ? 1 : 2,
): MeasuredTimeline {
    const ranges: MeasuredFragmentRange[] = [];
    const empty = { ranges, totalSec: 0, complete: false };
    if (queue.length < 2 || queue.length > 8 || queue.some((item, i) => item.segmentNo !== i + 1)) return empty;
    if (start !== 1 && start !== 2) return empty;
    let totalSec = 0;
    for (const item of queue.slice(start - 1)) {
        const duration = durations[item.segmentNo];
        if (!item.eligible || !validFragmentDuration(duration)) break;
        ranges.push({
            segmentNo: item.segmentNo,
            startSec: totalSec,
            endSec: totalSec + duration,
            durationSec: duration,
        });
        totalSec += duration;
    }
    return { ranges, totalSec, complete: start === 1 && ranges.length === queue.length };
}

/** Half-open intervals: at a boundary, seek to the beginning of the next measured fragment. */
export function resolveMeasuredSeek(
    timeline: MeasuredTimeline,
    seconds: number,
): { segmentNo: number; offsetSec: number; durationSec: number } | null {
    if (!Number.isFinite(seconds) || seconds < 0 || seconds >= timeline.totalSec) return null;
    const range = timeline.ranges.find(r => seconds >= r.startSec && seconds < r.endSec);
    return range
        ? { segmentNo: range.segmentNo, offsetSec: seconds - range.startSec, durationSec: range.durationSec }
        : null;
}

export function measuredPlaybackPosition(
    timeline: MeasuredTimeline,
    segmentNo: number,
    localSec: number,
): number | null {
    const range = timeline.ranges.find(r => r.segmentNo === segmentNo);
    if (!range || !Number.isFinite(localSec) || localSec < 0 || localSec > range.durationSec + 0.25) return null;
    return range.startSec + Math.min(localSec, range.durationSec);
}

/** The old observation is only a hint. Check the newly opened media before seeking. */
export function matchesMeasuredSeek(duration: number, expected: number, offset: number): boolean {
    return (
        validFragmentDuration(duration) &&
        validFragmentDuration(expected) &&
        Math.abs(duration - expected) <= 0.25 &&
        Number.isFinite(offset) &&
        offset >= 0 &&
        offset < duration
    );
}

/** A seekable duration is measured by the converter from the file. Do not
 * mistake the buffered extent of a stream for its full playable duration. */
export function observedFragmentDuration(
    mediaDuration: number,
    converterDuration: number | null,
    completed: boolean,
): number | null {
    if (!validFragmentDuration(mediaDuration)) return null;
    return completed ||
        (validFragmentDuration(converterDuration) && Math.abs(mediaDuration - converterDuration) <= 0.25)
        ? mediaDuration
        : null;
}

export function reachedMeasuredSeek(
    target: number,
    position: number,
    seeking: boolean,
    paused: boolean,
    readyState: number,
): boolean {
    return (
        Number.isFinite(target) &&
        target >= 0 &&
        Number.isFinite(position) &&
        Math.abs(position - target) <= 0.25 &&
        !seeking &&
        paused &&
        readyState >= 2
    );
}
