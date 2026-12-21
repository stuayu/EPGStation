/**
 * Application-layer staging for protected publication. There is deliberately no network
 * route, authenticator, packet handling, media bytes, credential handling or ordinary DLNA path here.
 */
import {
    authorizeProfiles,
    isApprovalCurrent,
    isOpaqueReference,
    SourceProfileBindings,
    ProfileDecision,
    SourceProfileSelections,
    SourceBinding,
    sourceProfileBindings,
    SourceProfileAuthority,
} from './SourceProfile';
import { ProtectedOutputGate, TrustedDeviceSessionAuthority, VerifiedDeviceLease } from './ProtectedOutputGate';

export type LocalItemId = string | number;

export interface ProtectedSourceOptions<Id extends LocalItemId> {
    enabled?: boolean;
    catalog?: ProtectedSourceCatalog<Id>;
    provider?: ProtectedSourceProvider;
    deviceSessions?: TrustedDeviceSessionAuthority;
    receiverRef?: string;
    profiles?: SourceProfileSelections;
    sourceBinding?: SourceBinding;
    profileAuthority?: SourceProfileAuthority;
    clock?: () => number;
    validateItemId(value: Id): boolean;
}

export interface ProtectedItem<Id extends LocalItemId> {
    itemId: Id;
    title: string;
    protection: 'protected' | 'unprotected' | 'unknown';
    publication: 'allowed' | 'denied' | 'unknown';
    /** Opaque, pre-approved provider-side asset reference. Not a filename, URL or credential. */
    sourceAssetId: string;
}

export interface ProtectedSourceCatalog<Id extends LocalItemId> {
    /** Both lookups take place in the caller's already authorized catalog scope. */
    listItems(limit: number): Promise<readonly ProtectedItem<Id>[]>;
    getItem(itemId: Id): Promise<ProtectedItem<Id> | null>;
}

export interface ProtectedSessionHandle {
    /** The future implementation must be idempotent and confirm that the retained session is no longer active. */
    stop(): Promise<'stopped' | 'unconfirmed'>;
}

export type ProtectedSessionAdmission =
    { status: 'accepted'; handle: ProtectedSessionHandle } | { status: 'refused' | 'unavailable' };

export interface ProtectedSourceProvider {
    /** This boundary cannot validate a provider's licensed or operational status by itself. */
    getReadiness(binding: Readonly<SourceProfileBindings>): Promise<'ready' | 'unavailable'>;
    /** Enforce the same authenticated receiver lease before and during protected output. */
    beginWithVerifiedDeviceSession(
        assetId: string,
        binding: Readonly<SourceProfileBindings>,
        lease: VerifiedDeviceLease,
        cancellation: AbortSignal,
    ): Promise<ProtectedSessionAdmission>;
}

type ConfigurationStatus = 'disabled' | 'not-configured';
type ProfileFailureStatus = Exclude<ProfileDecision['status'], 'authorized'>;
export type ProtectedItemListing<Id extends LocalItemId> =
    | { status: 'ok'; items: { itemId: Id; title: string }[] }
    | {
          status:
              | ConfigurationStatus
              | ProfileFailureStatus
              | 'provider-unavailable'
              | 'catalog-unavailable'
              | 'provider-outcome-unknown';
      };

export type ProtectedSessionStart =
    | { status: 'accepted'; sessionId: number }
    | {
          status:
              | ConfigurationStatus
              | ProfileFailureStatus
              | 'invalid-item'
              | 'busy'
              | 'not-eligible'
              | 'catalog-unavailable'
              | 'provider-unavailable'
              | 'provider-refused'
              | 'provider-outcome-unknown'
              | 'device-session-denied';
      };

export type ProtectedSessionStop = 'stopped' | 'no-such-session' | 'busy' | 'stop-unconfirmed' | ConfigurationStatus;

const MAX_LIST_ITEMS = 100;
const TITLE_LIMIT = 512;
export default class ProtectedSourceCoordinator<Id extends LocalItemId> {
    private readonly enabled: boolean;
    private readonly catalog?: ProtectedSourceCatalog<Id>;
    private readonly provider?: ProtectedSourceProvider;
    private readonly deviceSessions?: TrustedDeviceSessionAuthority;
    private readonly receiverRef?: string;
    private readonly sourceBinding?: Readonly<SourceBinding>;
    private readonly profileBindings?: Readonly<SourceProfileBindings>;
    private readonly profileAuthority?: SourceProfileAuthority;
    private readonly clock: () => number;
    private readonly validateItemId: (value: Id) => boolean;
    private active?: { id: number; gate: ProtectedOutputGate };
    private nextSession = 1;
    private busy = false;
    private admissionUnknown = false;

    constructor(options: ProtectedSourceOptions<Id>) {
        this.enabled = options.enabled === true;
        this.catalog = options.catalog;
        this.provider = options.provider;
        this.deviceSessions = options.deviceSessions;
        this.receiverRef = options.receiverRef;
        this.sourceBinding = options.sourceBinding
            ? Object.freeze({
                  productRef: options.sourceBinding.productRef,
                  instanceRef: options.sourceBinding.instanceRef,
              })
            : undefined;
        this.profileBindings = sourceProfileBindings(options.profiles, options.sourceBinding);
        this.profileAuthority = options.profileAuthority;
        this.clock = options.clock ?? Date.now;
        this.validateItemId = options.validateItemId;
    }

    private isEligible(entry: ProtectedItem<Id> | null | undefined): entry is ProtectedItem<Id> {
        return (
            !!entry &&
            this.validateItemId(entry.itemId) &&
            entry.protection === 'protected' &&
            entry.publication === 'allowed' &&
            isOpaqueReference(entry.sourceAssetId)
        );
    }

    private async getProfile(): Promise<ProfileDecision> {
        return await authorizeProfiles(this.profileBindings, this.profileAuthority, this.clock);
    }

    private approvalIsCurrent(expiresAtMs: number): boolean {
        try {
            return isApprovalCurrent(expiresAtMs, this.clock());
        } catch {
            return false;
        }
    }

    private async isProviderReady(
        provider: ProtectedSourceProvider,
        binding: Readonly<SourceProfileBindings>,
    ): Promise<boolean> {
        try {
            return (await provider.getReadiness(binding)) === 'ready';
        } catch {
            return false;
        }
    }

    public async listItems(): Promise<ProtectedItemListing<Id>> {
        if (!this.enabled) return { status: 'disabled' };
        if (!this.catalog || !this.provider) return { status: 'not-configured' };
        if (this.admissionUnknown || this.active?.gate.state() === 'stop-unconfirmed')
            return { status: 'provider-outcome-unknown' };
        const approved = await this.getProfile();
        if (approved.status !== 'authorized') return { status: approved.status };
        if (!(await this.isProviderReady(this.provider, approved.bindings))) return { status: 'provider-unavailable' };
        if (!this.approvalIsCurrent(approved.expiresAtMs)) return { status: 'profile-expired' };

        try {
            const entries = await this.catalog.listItems(MAX_LIST_ITEMS);
            const seen = new Set<Id>();
            const items: { itemId: Id; title: string }[] = [];
            for (const entry of entries.slice(0, MAX_LIST_ITEMS)) {
                if (!this.isEligible(entry) || seen.has(entry.itemId) || typeof entry.title !== 'string') continue;
                seen.add(entry.itemId);
                items.push({ itemId: entry.itemId, title: entry.title.slice(0, TITLE_LIMIT) });
            }
            if (this.admissionUnknown || this.active?.gate.state() === 'stop-unconfirmed')
                return { status: 'provider-outcome-unknown' };
            if (!this.approvalIsCurrent(approved.expiresAtMs)) return { status: 'profile-expired' };
            return { status: 'ok', items };
        } catch {
            return { status: 'catalog-unavailable' };
        }
    }

    /**
     * Retain one provider handle after authorized admission. "Accepted" describes a provider result,
     * not stream success or physical playback. IDs are local correlation values, not authorization tokens.
     */
    public async startItem(itemId: Id): Promise<ProtectedSessionStart> {
        if (!this.enabled) return { status: 'disabled' };
        const { catalog, provider, deviceSessions, sourceBinding, receiverRef } = this;
        if (!catalog || !provider) return { status: 'not-configured' };
        if (!this.validateItemId(itemId)) return { status: 'invalid-item' };
        if (this.admissionUnknown) return { status: 'provider-outcome-unknown' };
        if (this.busy) return { status: 'busy' };
        if (this.active) {
            const state = this.active.gate.state();
            if (state !== 'idle') return { status: 'busy' };
            this.active = undefined;
        }
        if (!Number.isSafeInteger(this.nextSession)) return { status: 'provider-unavailable' };

        this.busy = true;
        try {
            const approved = await this.getProfile();
            if (approved.status !== 'authorized') return { status: approved.status };
            if (!deviceSessions || !sourceBinding) return { status: 'not-configured' };
            if (!isOpaqueReference(receiverRef)) return { status: 'device-session-denied' };
            let entry: ProtectedItem<Id> | null;
            try {
                entry = await catalog.getItem(itemId);
            } catch {
                return { status: 'catalog-unavailable' };
            }
            if (!this.isEligible(entry) || entry.itemId !== itemId) return { status: 'not-eligible' };
            const sourceAssetId = entry.sourceAssetId;
            if (!this.approvalIsCurrent(approved.expiresAtMs)) return { status: 'profile-expired' };
            if (!(await this.isProviderReady(provider, approved.bindings))) return { status: 'provider-unavailable' };
            if (!this.approvalIsCurrent(approved.expiresAtMs)) return { status: 'profile-expired' };

            let refusal: 'provider-refused' | 'provider-unavailable' | undefined;
            const gate = new ProtectedOutputGate({
                authority: deviceSessions,
                now: this.clock,
                admissionExpiresAtMs: approved.expiresAtMs,
                output: {
                    openProtected: async (lease, cancellation) => {
                        const opened = await provider.beginWithVerifiedDeviceSession(
                            sourceAssetId,
                            approved.bindings,
                            lease,
                            cancellation,
                        );
                        if (opened.status === 'refused' || opened.status === 'unavailable') {
                            refusal = opened.status === 'refused' ? 'provider-refused' : 'provider-unavailable';
                            return { status: 'refused' };
                        }
                        if (opened.status !== 'accepted' || typeof opened.handle?.stop !== 'function') {
                            throw new Error('ProtectedOutputAdmissionUnconfirmed');
                        }
                        return {
                            status: 'opened',
                            transfer: { stop: async () => (await opened.handle.stop()) === 'stopped' },
                        };
                    },
                },
            });
            const status = await gate.start({
                receiverRef,
                assetRef: sourceAssetId,
                installationRef: sourceBinding.instanceRef,
                productRef: sourceBinding.productRef,
            });
            if (status === 'stop-unconfirmed') {
                this.admissionUnknown = true;
                return { status: 'provider-outcome-unknown' };
            }
            if (status !== 'started') return { status: refusal ?? 'device-session-denied' };
            if (gate.state() !== 'active') {
                if ((await gate.stop()) === 'stop-unconfirmed') {
                    this.admissionUnknown = true;
                    return { status: 'provider-outcome-unknown' };
                }
                return { status: 'device-session-denied' };
            }
            const sessionId = this.nextSession++;
            this.active = { id: sessionId, gate };
            return { status: 'accepted', sessionId };
        } finally {
            this.busy = false;
        }
    }

    public async stopSession(sessionId: number): Promise<ProtectedSessionStop> {
        if (!this.enabled) return 'disabled';
        if (!this.provider || !this.catalog) return 'not-configured';
        if (this.busy) return 'busy';
        const entry = this.active;
        if (!entry || sessionId !== entry.id) return 'no-such-session';
        this.busy = true;
        try {
            const stopped = await entry.gate.stop();
            if (stopped === 'stopped' || stopped === 'idle') {
                this.active = undefined;
                return 'stopped';
            }
            return stopped === 'stop-unconfirmed' ? stopped : 'busy';
        } finally {
            this.busy = false;
        }
    }
}
