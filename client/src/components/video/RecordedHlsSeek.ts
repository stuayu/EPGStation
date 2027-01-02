/** A seek may stay on the current playlist only while its target is actually buffered. */
export function isBufferedRecordedHlsTime(ranges: TimeRanges, time: number): boolean {
    if (!Number.isFinite(time) || time < 0) return false;
    try {
        for (let i = 0; i < ranges.length; i++) {
            if (time >= ranges.start(i) && time < ranges.end(i)) return true;
        }
    } catch {
        // Safari can replace the ranges while the source is being reattached.
    }
    return false;
}

const abortError = (): Error => new Error('RecordedHlsSeekSuperseded');

/**
 * Wait on the new load, not the old video element's readyState or a fixed delay.
 * DPlayer switches the source on the same HTMLVideoElement. In particular, the old
 * element can still return HAVE_ENOUGH_DATA when the new HLS request has not started.
 */
export function waitForRecordedHlsReplacement(
    video: HTMLVideoElement, replace: () => void, signal: AbortSignal, timeoutMs = 30_000,
): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        if (signal.aborted) return reject(abortError());
        let loading = false;
        let done = false;
        const hadVideo = video.videoWidth > 0;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = (error?: unknown): void => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            signal.removeEventListener('abort', abort);
            video.removeEventListener('loadstart', load);
            video.removeEventListener('loadeddata', check);
            video.removeEventListener('canplay', check);
            video.removeEventListener('error', fail);
            if (error === undefined) resolve();
            else reject(error);
        };
        const load = (): void => { loading = true; };
        const check = (): void => {
            if (loading && video.readyState >= 2 && (!hadVideo || video.videoWidth > 0)) finish();
        };
        const fail = (): void => { if (loading) finish(new Error('RecordedHlsReplacementMediaError')); };
        const abort = (): void => finish(abortError());
        video.addEventListener('loadstart', load);
        video.addEventListener('loadeddata', check);
        video.addEventListener('canplay', check);
        video.addEventListener('error', fail);
        signal.addEventListener('abort', abort, { once: true });
        timer = setTimeout(() => finish(new Error('RecordedHlsReplacementTimeout')), timeoutMs);
        try {
            replace();
        } catch (error) {
            finish(error);
        }
    });
}

/** Poll without overlapping checks. Timeout and abort also settle during an unresponsive request. */
export function waitForRecordedHlsStream(
    check: (signal: AbortSignal) => Promise<boolean>, signal: AbortSignal, timeoutMs = 60_000, intervalMs = 200,
): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        if (signal.aborted) return reject(abortError());
        let done = false;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        let limit: ReturnType<typeof setTimeout> | undefined;
        const finish = (error?: unknown): void => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            clearTimeout(limit);
            controller.abort();
            signal.removeEventListener('abort', abort);
            if (error === undefined) resolve();
            else reject(error);
        };
        const abort = (): void => finish(abortError());
        const poll = async (): Promise<void> => {
            try {
                const ready = await check(controller.signal);
                if (done) return;
                if (ready) finish();
                else timer = setTimeout(() => void poll(), intervalMs);
            } catch (error) {
                finish(error);
            }
        };
        signal.addEventListener('abort', abort, { once: true });
        limit = setTimeout(() => finish(new Error('StreamIsNotEnabled')), timeoutMs);
        void poll();
    });
}
