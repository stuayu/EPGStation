export declare const RANKING_PAGE_SIZE: number;
export declare const RANKING_MAX_ITEMS: number;
export declare const RANKING_RANGES: readonly ['today', 'tomorrow', '3days', 'week'];
export declare const RANKING_SORTS: readonly ['popularity', 'toruCount', 'startAt'];
export declare const RANKING_RESERVATION_FILTERS: readonly ['reserved', 'unreserved', 'conflict', 'skipped', 'duplicate'];
export declare const DEFAULT_RANKING_FILTER: {
    readonly range: 'week';
    readonly groupId: null;
    readonly regionId: null;
    readonly sort: 'toruCount';
    readonly genre: null;
    readonly isFree: null;
    readonly includeOnAir: true;
    readonly groupBroadcasts: true;
    readonly reservations: readonly ['reserved', 'unreserved', 'conflict', 'skipped', 'duplicate'];
};

export interface RankingFilter {
    range: string;
    groupId: 1 | 2 | 5 | null;
    regionId: number | null;
    sort: string;
    genre: number | null;
    isFree: boolean | null;
    includeOnAir: boolean;
    groupBroadcasts: boolean;
    reservations: readonly string[];
}

export interface RankingQuery {
    startAt: number;
    endAt: number;
    sort: string;
    includeOnAir: boolean;
    reservation: string;
    groupBroadcasts: boolean;
    offset: number;
    limit: number;
    groupId?: number;
    regionId?: number;
    genre?: number;
    isFree?: boolean;
}

export declare function resolveRankingRange(range: string, now: number): { startAt: number; endAt: number };
export declare function normalizeRankingFilter(filter: Partial<RankingFilter> | null | undefined): RankingFilter;
export declare function buildRankingQuery(filter: Partial<RankingFilter> | null | undefined, now: number, offset: number, limit?: number): RankingQuery;
export declare function nextRankingOffset(loaded: number, total: number | null): number;
export declare function needsCrossRegionNotice(filter: Partial<RankingFilter> | null | undefined): boolean;
