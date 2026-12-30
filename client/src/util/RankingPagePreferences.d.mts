import type { RankingFilter } from './RankingQueryUtil.mjs';
export function rankingRegionLabel(id: number | null): string;
export function rankingStorageKey(scope: string | null): string | null;
export function restoreRankingPageFilter(storage: Storage | null, key: string | null, query: Record<string, unknown>): RankingFilter;
export function saveRankingPageFilter(storage: Storage | null, key: string | null, filter: RankingFilter | null, query: Record<string, unknown>): void;
export function rankingJapanDay(now: number): number;
export function rankingPageCalendarRange(range: string, now: number): { startAt: number; endAt: number } | null;
