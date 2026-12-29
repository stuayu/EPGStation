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
    readonly count: number;
    /** 全国計に含めた局数。局の識別には放送グループ / serviceId / eventId を使う。 */
    readonly stationCount: number;
    /** EPG 上のこの局・番組に対応する値 */
    readonly localCount: number;
    /** 地域別統計で算出した基準値。複数地域の局は最大 localCount の地域を使う。 */
    readonly localHighlightBase: number | null;
    /** 地域別基準値に対する倍率 */
    readonly localRatio: number | null;
    /** 地域別基準値に対する人気度 */
    readonly localPopularityLevel: ToruPopularityLevel;
    readonly highlightBase: number | null;
    readonly ratio: number | null;
    readonly popularityLevel: ToruPopularityLevel;
    readonly regions: readonly number[];
    readonly updatedAt: number;
}

export interface ToruStatistics {
    readonly highlightBases: Readonly<Partial<Record<ToruBroadcastGroup, number>>>;
    readonly countsByGroup: Readonly<Partial<Record<ToruBroadcastGroup, number>>>;
}

export interface ToruCacheSnapshot {
    readonly schemaVersion: 2;
    readonly updatedAt: number;
    readonly rangeStart: string;
    readonly rangeDays: number;
    readonly regions: readonly number[];
    readonly regionalRecords: readonly RegionalToruRecord[];
    readonly statistics: ToruStatistics;
    readonly programCounts: Readonly<Record<string, ToruProgramCount>>;
}

export interface ToruProgramIdentity {
    id: string;
    networkId: number;
    serviceId: number;
    eventId: number;
    startAt: number | Date;
    endAt: number | Date;
    channelType?: string;
    name?: string;
    description?: string | null;
}
