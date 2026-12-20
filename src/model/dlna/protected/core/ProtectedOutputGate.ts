/**
 * Application-side gate. No protocol, credential, media-byte, or networking code.
 * Never connect a test double to a running system.
 */
export interface SourceRequest {
    readonly receiverRef: string;
    readonly assetRef: string;
    readonly installationRef: string;
    readonly productRef: string;
}

export interface VerifiedDeviceLease {
    readonly target: SourceRequest;
    readonly expiresAtMs: number;
    readonly invalidation: AbortSignal; // Disconnect, revocation, or an unsuccessful authority refresh.
    /** Local view of the current grant. Missing or uncertain state must be false. */
    isCurrent(): boolean;
    release(): void;
}

export interface TrustedDeviceSessionAuthority {
    /** This is trusted server wiring, not user input. Resolve only for an actually authenticated receiver. */
    acquire(request: SourceRequest, cancellation: AbortSignal): Promise<VerifiedDeviceLease | null>;
}

export interface ProtectedTransferHandle {
    /** Return true only after protection provider has confirmed the transfer ended. */
    stop(): Promise<boolean>;
}

export interface TrustedProtectedOutput {
    /**
     * The authorized provider must verify this exact lease again before sending anything,
     * protect the output independently and stop on invalidation or cancellation.
     * A refused result guarantees that no transfer exists; an exception does not.
     */
    openProtected(
        lease: VerifiedDeviceLease,
        cancellation: AbortSignal,
    ): Promise<{ status: 'refused' } | { status: 'opened'; transfer: ProtectedTransferHandle }>;
}

export interface SourceGateOptions {
    readonly authority?: TrustedDeviceSessionAuthority;
    readonly output?: TrustedProtectedOutput;
    /** The existing Source profile authorizations may expire before the device lease. */
    readonly admissionExpiresAtMs?: number;
    readonly now?: () => number;
    /** Must invoke a callback asynchronously. Returns an independent cancellation function. */
    readonly schedule?: (delayMs: number, callback: () => void) => () => void;
}

type Slot = {
    controller: AbortController;
    phase: 'acquiring' | 'opening' | 'running' | 'stopping' | 'quarantined';
    lease?: VerifiedDeviceLease;
    removeWatcher?: () => void;
    cancelTimer?: () => void;
    transfer?: ProtectedTransferHandle;
    stopped?: Promise<boolean>;
    deadline?: number;
};

const SHALLOW_REFERENCE = /^[A-Za-z0-9_-]{1,128}$/u;
const RECHECK_MS = 1000;
const defaultSchedule = (delayMs: number, callback: () => void): (() => void) => {
    const timer = setTimeout(callback, delayMs);
    // A dormant watcher alone must not keep an exiting service alive.
    const hostTimer = timer as unknown as { unref?: () => void };
    if (typeof hostTimer.unref === 'function') hostTimer.unref();
    return () => clearTimeout(timer);
};

export type StartStatus = 'started' | 'not-configured' | 'invalid-request' | 'denied' | 'busy' | 'stop-unconfirmed';

export class ProtectedOutputGate {
    private readonly options: SourceGateOptions;
    private readonly now: () => number;
    private readonly schedule: (delayMs: number, callback: () => void) => () => void;
    private slot?: Slot;

    constructor(options: SourceGateOptions = {}) {
        this.options = { ...options };
        this.now = options.now ?? Date.now;
        this.schedule = options.schedule ?? defaultSchedule;
    }

    private live(slot: Slot): boolean {
        if (slot.controller.signal.aborted || !slot.lease || slot.deadline === undefined) return false;
        try {
            const now = this.now();
            return (
                Number.isSafeInteger(now) &&
                now >= 0 &&
                now < slot.deadline &&
                !slot.lease.invalidation.aborted &&
                slot.lease.isCurrent() === true
            );
        } catch {
            return false;
        }
    }

    private retire(slot: Slot, confirmed: boolean): boolean {
        slot.controller.abort();
        // Remove local resources even if one cleanup action fails.
        for (const cleanup of [slot.removeWatcher, slot.cancelTimer, () => slot.lease?.release()]) {
            try {
                cleanup?.();
            } catch {
                confirmed = false;
            }
        }
        slot.removeWatcher = undefined;
        slot.cancelTimer = undefined;
        slot.lease = undefined;
        if (!confirmed) slot.phase = 'quarantined';
        else if (this.slot === slot) this.slot = undefined;
        return confirmed;
    }

    private revoke(slot: Slot): void {
        slot.controller.abort();
        if (slot.phase === 'running') void this.finish(slot);
    }

    private watch(slot: Slot): boolean {
        const signal = slot.lease?.invalidation;
        if (!signal) return false;
        const onInvalid = () => this.revoke(slot);
        signal.addEventListener('abort', onInvalid, { once: true });
        slot.removeWatcher = () => signal.removeEventListener('abort', onInvalid);
        const sample = (): void => {
            if (!this.live(slot)) {
                this.revoke(slot);
                return;
            }
            try {
                const remaining = (slot.deadline ?? 0) - this.now();
                if (!Number.isSafeInteger(remaining) || remaining <= 0) {
                    this.revoke(slot);
                    return;
                }
                slot.cancelTimer = this.schedule(Math.min(RECHECK_MS, remaining), sample);
            } catch {
                this.revoke(slot);
            }
        };
        sample();
        return this.live(slot);
    }

    private finish(slot: Slot): Promise<boolean> {
        if (slot.stopped) return slot.stopped;
        if (!slot.transfer) return Promise.resolve(false);
        slot.phase = 'stopping';
        slot.controller.abort();
        const transfer = slot.transfer;
        slot.stopped = Promise.resolve().then(async () => {
            let confirmed = false;
            try {
                confirmed = (await transfer.stop()) === true;
            } catch {
                /* fail closed */
            }
            return this.retire(slot, confirmed);
        });
        return slot.stopped;
    }

    public async start(request: SourceRequest): Promise<StartStatus> {
        const { authority, output } = this.options;
        if (!authority || !output) return 'not-configured';
        const target: SourceRequest = Object.freeze({
            receiverRef: request?.receiverRef,
            assetRef: request?.assetRef,
            installationRef: request?.installationRef,
            productRef: request?.productRef,
        });
        if (Object.values(target).some(value => typeof value !== 'string' || !SHALLOW_REFERENCE.test(value)))
            return 'invalid-request';
        if (this.slot !== undefined) return this.slot.phase === 'quarantined' ? 'stop-unconfirmed' : 'busy';
        const slot: Slot = { controller: new AbortController(), phase: 'acquiring' };
        this.slot = slot;

        try {
            slot.lease = (await authority.acquire(target, slot.controller.signal)) ?? undefined;
            const bound = slot.lease?.target;
            const leaseExpiry = slot.lease?.expiresAtMs;
            const profileExpiry = this.options.admissionExpiresAtMs ?? leaseExpiry;
            slot.deadline =
                Number.isSafeInteger(leaseExpiry) && Number.isSafeInteger(profileExpiry)
                    ? Math.min(leaseExpiry as number, profileExpiry as number)
                    : undefined;
            if (
                !bound ||
                bound.receiverRef !== target.receiverRef ||
                bound.assetRef !== target.assetRef ||
                bound.installationRef !== target.installationRef ||
                bound.productRef !== target.productRef ||
                !Number.isSafeInteger(slot.deadline) ||
                slot.lease === undefined ||
                !this.watch(slot)
            ) {
                return this.retire(slot, true) ? 'denied' : 'stop-unconfirmed';
            }
        } catch {
            return this.retire(slot, true) ? 'denied' : 'stop-unconfirmed';
        }

        slot.phase = 'opening';
        try {
            const result = await output.openProtected(slot.lease, slot.controller.signal);
            if (result?.status === 'refused') return this.retire(slot, true) ? 'denied' : 'stop-unconfirmed';
            if (result?.status !== 'opened' || typeof result.transfer?.stop !== 'function') {
                this.retire(slot, false);
                return 'stop-unconfirmed';
            }
            slot.transfer = result.transfer;
            slot.phase = 'running';
        } catch {
            this.retire(slot, false);
            return 'stop-unconfirmed';
        }
        if (!this.live(slot)) return (await this.finish(slot)) ? 'denied' : 'stop-unconfirmed';
        return 'started';
    }

    /** Report only local verified lifecycle state; do not expose the lease or any provider details. */
    public state(): 'idle' | 'active' | 'pending' | 'stop-unconfirmed' {
        const slot = this.slot;
        if (!slot) return 'idle';
        if (slot.phase === 'quarantined') return 'stop-unconfirmed';
        if (slot.phase !== 'running') return 'pending';
        if (this.live(slot)) return 'active';
        this.revoke(slot);
        return 'pending';
    }

    /** Cancellation is immediate; pending and unconfirmed are not represented as stopped. */
    public async stop(): Promise<'idle' | 'stopping' | 'stopped' | 'stop-unconfirmed'> {
        const slot = this.slot;
        if (!slot) return 'idle';
        this.revoke(slot);
        if (slot.phase === 'acquiring' || slot.phase === 'opening') return 'stopping';
        // Only an explicit request on the retained transfer may ask for confirmation again.
        if (slot.phase === 'quarantined' && slot.transfer) slot.stopped = undefined;
        return (await this.finish(slot)) ? 'stopped' : 'stop-unconfirmed';
    }
}
