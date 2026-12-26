import { performance } from 'node:perf_hooks';

export type DownloadShareLoadState = 'disabled' | 'idle' | 'busy' | 'unknown';

/** Poll only while rate/status is requested; never block a transfer on the load
 * probe, overlap queries, or treat an expired/failed sample as authorization
 * to exceed the busy cap. The probe returns true only when known idle. */
export class DownloadShareLoadGuard {
    private static readonly WINDOW_MS = 2000;
    private lastProbeAt: number | null = null;
    private sampleAt: number | null = null;
    private idle: boolean | null = null;
    private inFlight = false;

    constructor(
        private readonly probe?: () => Promise<boolean>,
        private readonly clock: () => number = () => performance.now(),
    ) {}

    public rate(
        globalMbps: number,
        busyMbps?: number,
    ): { effectiveTotalMbps: number; loadState: DownloadShareLoadState } {
        if (busyMbps === undefined) return { effectiveTotalMbps: globalMbps, loadState: 'disabled' };
        const now = this.clock();
        const cap = globalMbps === 0 ? busyMbps : Math.min(globalMbps, busyMbps);
        const fresh =
            this.sampleAt !== null && now >= this.sampleAt && now - this.sampleAt < DownloadShareLoadGuard.WINDOW_MS;
        const state = !fresh || this.idle === null ? 'unknown' : this.idle ? 'idle' : 'busy';
        this.refresh(now);
        return { effectiveTotalMbps: state === 'idle' ? globalMbps : cap, loadState: state };
    }

    private refresh(now: number): void {
        const probe = this.probe;
        if (probe === undefined || this.inFlight) return;
        if (
            this.lastProbeAt !== null &&
            now >= this.lastProbeAt &&
            now - this.lastProbeAt < DownloadShareLoadGuard.WINDOW_MS
        )
            return;
        this.inFlight = true;
        this.lastProbeAt = now;
        void Promise.resolve()
            .then(probe)
            .then(idle => {
                this.sampleAt = now;
                this.idle = typeof idle === 'boolean' ? idle : null;
            })
            .catch(() => {
                // A failed health sample is unknown, not permission to run unthrottled.
                this.idle = null;
                this.sampleAt = null;
            })
            .finally(() => {
                this.inFlight = false;
            });
    }
}
