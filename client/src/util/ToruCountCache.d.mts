export declare const TORU_CACHE_DEFAULT_STALE_MS: number;
export declare const TORU_CACHE_DEFAULT_UNMATCHED_RETRY_MS: number;

export interface ToruCountCacheOptions {
    staleAfterMs?: number;
    unmatchedRetryMs?: number;
}

export interface ToruCacheItemLike {
    programId: number;
    count: number;
    stale?: boolean;
}

export declare class ToruCountCache<T extends ToruCacheItemLike = any> {
    constructor(options?: ToruCountCacheOptions);
    readonly size: number;
    merge(items: T[], requestedIds: number[], now: number): void;
    get(programId: number): T | undefined;
    isUnmatched(programId: number, now: number): boolean;
    missingIds(programIds: number[], now: number): number[];
    isStale(programId: number, now: number): boolean;
    keys(): number[];
    clear(): void;
}
