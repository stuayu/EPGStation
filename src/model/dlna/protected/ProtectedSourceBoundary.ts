/** Thin EPGStation recording bridge; session and profile policy live in the framework-independent core. */
import ProtectedSourceCoordinator, {
    ProtectedItem,
    ProtectedItemListing,
    ProtectedSessionStart,
    ProtectedSessionStop,
    ProtectedSourceProvider,
} from './core/ProtectedSourceCoordinator';
import { SourceProfileSelections, SourceBinding, SourceProfileAuthority } from './core/SourceProfile';
import { protectedSourceGuiSelection } from './ProtectedSourceGuiSelection';
import { TrustedDeviceSessionAuthority } from './core/ProtectedOutputGate';
export type { TrustedDeviceSessionAuthority, VerifiedDeviceLease } from './core/ProtectedOutputGate';

export type { ProtectedSourceProvider } from './core/ProtectedSourceCoordinator';
export type {
    ProfileBinding,
    ProfileSelection,
    ProfilePurpose,
    SourceProfileSelections,
    SourceBinding,
    SourceProfileApproval,
    SourceProfileAuthority,
} from './core/SourceProfile';

export type ProtectedRecording = Omit<ProtectedItem<number>, 'itemId'> & { recordedId: number };
export interface ProtectedSourceCatalog {
    listRecordings(limit: number): Promise<readonly ProtectedRecording[]>;
    getRecording(recordedId: number): Promise<ProtectedRecording | null>;
}
export interface ProtectedSourceOptions {
    enabled?: boolean;
    catalog?: ProtectedSourceCatalog;
    provider?: ProtectedSourceProvider;
    deviceSessions?: TrustedDeviceSessionAuthority;
    receiverRef?: string;
    profiles?: SourceProfileSelections;
    sourceBinding?: SourceBinding;
    profileAuthority?: SourceProfileAuthority;
    clock?: () => number;
}
type RecordingListing =
    | Exclude<ProtectedItemListing<number>, { status: 'ok' }>
    | { status: 'ok'; items: { recordedId: number; title: string }[] };
type RecordingStartStatus = Exclude<ProtectedSessionStart['status'], 'invalid-item' | 'accepted'> | 'invalid-recording';
type RecordingStart = { status: RecordingStartStatus } | { status: 'accepted'; sessionId: number };

const copyRecording = (value: ProtectedRecording): ProtectedItem<number> => ({
    itemId: value.recordedId,
    title: value.title,
    protection: value.protection,
    publication: value.publication,
    sourceAssetId: value.sourceAssetId,
});

export default class ProtectedSourceBoundary {
    private readonly coordinator: ProtectedSourceCoordinator<number>;

    constructor(options: ProtectedSourceOptions = {}) {
        const catalog = options.catalog;
        this.coordinator = new ProtectedSourceCoordinator<number>({
            enabled: options.enabled,
            provider: options.provider,
            deviceSessions: options.deviceSessions,
            receiverRef: options.receiverRef,
            profiles: options.profiles,
            sourceBinding: options.sourceBinding,
            profileAuthority: options.profileAuthority,
            clock: options.clock,
            validateItemId: id => Number.isSafeInteger(id) && id > 0,
            catalog: catalog
                ? {
                      listItems: async limit =>
                          (await catalog.listRecordings(limit))
                              .slice(0, limit)
                              .map(item => item && copyRecording(item)),
                      getItem: async id => {
                          const item = await catalog.getRecording(id);
                          return item ? copyRecording(item) : null;
                      },
                  }
                : undefined,
        });
    }

    public static fromGui(
        input: unknown,
        integrations: Omit<ProtectedSourceOptions, 'enabled' | 'profiles'>,
    ): ProtectedSourceBoundary {
        const { catalog, provider, deviceSessions, receiverRef, sourceBinding, profileAuthority, clock } = integrations;
        return new ProtectedSourceBoundary({
            catalog,
            provider,
            deviceSessions,
            receiverRef,
            sourceBinding,
            profileAuthority,
            clock,
            ...protectedSourceGuiSelection(input),
        });
    }

    public async listRecordings(): Promise<RecordingListing> {
        const result = await this.coordinator.listItems();
        if (result.status !== 'ok') return result;
        return { status: 'ok', items: result.items.map(item => ({ recordedId: item.itemId, title: item.title })) };
    }

    public async startRecording(recordedId: number): Promise<RecordingStart> {
        const result = await this.coordinator.startItem(recordedId);
        if (result.status === 'invalid-item') return { status: 'invalid-recording' };
        if (result.status === 'accepted') return result;
        return { status: result.status };
    }

    public async stopSession(sessionId: number): Promise<ProtectedSessionStop> {
        return await this.coordinator.stopSession(sessionId);
    }
}
