import type { TorneSetupState } from './TorneEnvironment';

export default interface IToruCountManageModel {
    start(): Promise<void>;
    stop(): void;
    refreshManually(): Promise<boolean>;
    status(): {
        enabled: boolean;
        setupState: TorneSetupState;
        updatedAt: number | null;
        stale: boolean;
        regions: number[];
        refreshing: boolean;
        lastError: string | null;
    };
}
