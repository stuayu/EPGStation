/** Torne API が返す放送波グループ。 */
export type ToruBroadcastGroup = 1 | 2 | 5;

export type ToruPopularityLevel = 'normal' | 'many' | 'so-many' | 'festival';

export interface ToruRecord {
    group: ToruBroadcastGroup;
    serviceId: number;
    eventId: number;
    count: number;
}

export interface RegionalToruRecord extends ToruRecord {
    regionId: number;
}

export interface ToruProgramCount {
    count: number;
    highlightBase: number | null;
    ratio: number | null;
    popularityLevel: ToruPopularityLevel;
    regions: number[];
    updatedAt: number;
}

export interface ToruStatistics {
    highlightBases: Partial<Record<ToruBroadcastGroup, number>>;
    countsByGroup: Partial<Record<ToruBroadcastGroup, number>>;
}

export interface ToruCacheSnapshot {
    schemaVersion: 1;
    updatedAt: number;
    rangeStart: string;
    rangeDays: number;
    regions: number[];
    regionalRecords: RegionalToruRecord[];
    statistics: Record<number, ToruStatistics>;
    programCounts: Record<string, ToruProgramCount>;
}

export interface ToruProgramIdentity {
    id: string;
    networkId: number;
    serviceId: number;
    eventId: number;
    startAt: number | Date;
    endAt: number | Date;
    channelType?: string;
}
