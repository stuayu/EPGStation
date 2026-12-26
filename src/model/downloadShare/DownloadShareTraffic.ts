import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

export const validShareMbps = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 10000;

export const shareChunkSize = (globalMbps: number, linkMbps: number): number => {
    const limits = [globalMbps, linkMbps].filter(rate => rate > 0);
    return limits.length === 0 ? 1024 * 1024 : Math.min(1024 * 1024, Math.floor(Math.min(...limits) * 12500));
};

/** Database-clock pacing across upgraded Service processes: no per-connection multiplication of link/global limits.
 * Only one chunk can reserve each rate's next slot. No unbounded waiting debt.
 * A disconnected client releases the wait immediately via AbortSignal. */
export class DownloadShareTraffic {
    constructor(
        private readonly authority: {
            reservePace(
                id: string,
                bytes: number,
                global: number,
                link: number,
            ): Promise<{ granted: boolean; delayMs: number }>;
        },
    ) {}

    async acquire(
        id: string,
        bytes: number,
        globalMbps: number,
        linkMbps: number,
        signal: AbortSignal,
        refreshGlobal?: () => Promise<number>,
    ): Promise<void> {
        if (!validShareMbps(globalMbps) || !validShareMbps(linkMbps) || !Number.isSafeInteger(bytes) || bytes <= 0)
            throw new Error('InvalidDownloadShareTraffic');
        signal.throwIfAborted();
        for (;;) {
            signal.throwIfAborted();
            if (globalMbps === 0 && linkMbps === 0) return;
            const slot = await this.authority.reservePace(id, bytes, globalMbps, linkMbps);
            signal.throwIfAborted();
            await sleep(slot.delayMs, undefined, { signal });
            if (slot.granted) return;
            if (refreshGlobal) {
                globalMbps = await refreshGlobal();
                if (!validShareMbps(globalMbps)) throw Error('InvalidDownloadShareTraffic');
            }
        }
    }
}

export interface DownloadShareTransferStatus {
    sessionId: string;
    shareId: string;
    startedAt: number;
    rangeStart: number;
    rangeEnd: number;
    requestedBytes: number;
    sentBytes: number;
    bytesPerSecond: number;
    etaSeconds: number | null;
}

/** Bounded per-second buckets; never retains a sample per chunk. Progress is per HTTP range. */
export class DownloadShareTransferMeter {
    private readonly started = performance.now();
    private readonly startedAt = Date.now();
    private sent = 0;
    private readonly buckets = new Map<number, number>();
    constructor(
        private readonly sessionId: string,
        private readonly shareId: string,
        private readonly start: number,
        private readonly end: number,
    ) {}

    add(bytes: number): void {
        this.sent += bytes;
        const bucket = Math.floor(performance.now() / 1000);
        this.buckets.set(bucket, (this.buckets.get(bucket) ?? 0) + bytes);
        for (const key of this.buckets.keys()) if (key < bucket - 4) this.buckets.delete(key);
    }

    snapshot(): DownloadShareTransferStatus {
        const now = performance.now();
        const current = Math.floor(now / 1000);
        const first = Math.max(this.started, (current - 4) * 1000);
        const elapsed = Math.max(1000, now - first);
        let recent = 0;
        for (const [key, bytes] of this.buckets) if (key >= current - 4) recent += bytes;
        const bytesPerSecond = Math.round((recent * 1000) / elapsed);
        const requestedBytes = this.end - this.start + 1;
        return {
            sessionId: this.sessionId,
            shareId: this.shareId,
            startedAt: this.startedAt,
            rangeStart: this.start,
            rangeEnd: this.end,
            requestedBytes,
            sentBytes: this.sent,
            bytesPerSecond,
            etaSeconds: bytesPerSecond > 0 ? Math.ceil(Math.max(0, requestedBytes - this.sent) / bytesPerSecond) : null,
        };
    }
}
