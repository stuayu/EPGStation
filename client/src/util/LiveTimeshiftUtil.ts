/** The newest seekable interval exposed by an HLS video element. */
export interface LiveSeekableWindow {
    start: number;
    end: number;
}

export interface SeekableTimeRanges {
    readonly length: number;
    start(index: number): number;
    end(index: number): number;
}

/** Resolve the last finite HLS seekable range. Disjoint older ranges are ignored. */
export function getLiveSeekableWindow(ranges: SeekableTimeRanges | null | undefined): LiveSeekableWindow | null {
    if (ranges === null || typeof ranges === 'undefined' || ranges.length < 1) return null;

    for (let index = ranges.length - 1; index >= 0; index--) {
        try {
            const start = ranges.start(index);
            const end = ranges.end(index);
            if (Number.isFinite(start) && Number.isFinite(end) && end > start) return { start, end };
        } catch (_err: unknown) {
            // TimeRanges may change while the HLS playlist is being refreshed.
        }
    }

    return null;
}

/** Map the timeshift slider (0..1) into the current HLS seekable window. */
export function resolveLiveTimeshiftPosition(percent: number, window: LiveSeekableWindow, liveEdgeOffsetSec = 1): number {
    const ratio = Math.max(0, Math.min(1, Number.isFinite(percent) ? percent : 1));
    const end = Math.max(window.start, window.end - Math.max(0, liveEdgeOffsetSec));
    return window.start + (end - window.start) * ratio;
}

/** Map the current playback time into a normalized slider value. */
export function getLiveTimeshiftPercent(position: number, window: LiveSeekableWindow): number {
    if (!Number.isFinite(position)) return 1;
    return Math.max(0, Math.min(1, (position - window.start) / (window.end - window.start)));
}

/** Move backward by a relative number of seconds without leaving the retained window. */
export function rewindLiveTimeshift(position: number, window: LiveSeekableWindow, seconds = 30): number {
    const rewindSeconds = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
    const max = Math.max(window.start, window.end - 1);
    const current = Math.max(window.start, Math.min(max, Number.isFinite(position) ? position : max));
    return Math.max(window.start, current - rewindSeconds);
}

/** Keep the existing live player controls unless the server activated disk timeshift. */
export function isLiveTimeshiftEnabled(value: unknown): boolean {
    return value === true;
}

/** User-visible live HLS capabilities for a real disk-timeshift session. */
export function resolveLiveHlsUiMode(value: unknown): {
    timeshiftControls: boolean;
    subtitleControlVisible: boolean;
    audioTrackSwitch: boolean;
} {
    const enabled = isLiveTimeshiftEnabled(value);
    return {
        timeshiftControls: enabled,
        subtitleControlVisible: !enabled,
        audioTrackSwitch: !enabled,
    };
}
