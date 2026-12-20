import type * as apid from '../../../api';
export function enabledEdcbProgramIds(reserves: readonly apid.EdcbControlReserveItem[]): number[];
export function rankingReservationDisplay(summary: apid.ToruReservationSummary | 'unknown', edcbIds: ReadonlySet<number> | null, programIds: readonly number[]): { summary: apid.ToruReservationSummary | 'unknown' | null; edcb: boolean };
