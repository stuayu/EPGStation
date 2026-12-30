import { ToruCacheSnapshot, ToruProgramIdentity } from './ToruCountTypes';

export interface ToruChannelIdentity {
    type: string;
    serviceId: number;
    networkId: number;
    isWatchable: boolean;
}

export interface IToruCountModel {
    refresh(
        channels: readonly ToruChannelIdentity[],
        programs: readonly ToruProgramIdentity[],
        now?: Date,
    ): Promise<boolean>;
    refreshManually(
        channels: readonly ToruChannelIdentity[],
        programs: readonly ToruProgramIdentity[],
        now?: Date,
    ): Promise<boolean>;
    rematch(programs: readonly ToruProgramIdentity[]): Promise<void>;
    snapshot(): ToruCacheSnapshot | null;
    restoreCache(serialized: string): boolean;
    serializeCache(): string | null;
    serializeCacheChunks(): AsyncIterable<string>;
}
