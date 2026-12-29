export declare const TORU_POPULARITY_LEVELS: readonly ['normal', 'many', 'so-many', 'festival'];
export declare const TORU_GUIDE_DISPLAY_MODES: readonly ['standard', 'popular', 'popular-unreserved', 'number', 'hidden'];
export declare const TORU_GUIDE_MIN_DURATION_MIN: number;
export declare const RESERVATION_TONES: readonly ['reserved', 'warning', 'unreserved', 'unknown'];

export interface ToruCountLike {
    count: number;
    popularityLevel: string | null;
    localCount?: number;
    highlightBase?: number | null;
    ratio?: number | null;
    localHighlightBase?: number | null;
    localRatio?: number | null;
    localPopularityLevel?: string | null;
}

export interface ToruDisplayValues {
    count: number;
    highlightBase: number | null;
    ratio: number | null;
    popularityLevel: string | null;
}

export interface ReservationSummaryLike {
    status: string;
    reserveIds?: number[];
    recordedIds?: number[];
    ruleId?: number;
}

export interface ReservationView {
    status: string;
    label: string;
    tone: string;
    isReserved: boolean;
    reserveCount: number;
}

export declare function getToruLevelLabel(level: string | null | undefined): string;
export declare function getToruLevelIcon(level: string | null | undefined): string;
export declare function getToruLevelClass(level: string | null | undefined): string;
export declare function formatToruCount(count: number): string;
export declare function formatToruNationalSummary(count: number, stationCount: number | null | undefined, localCount: number | null | undefined): string | null;
export declare function formatToruCountSummary(count: number, stationCount: number | null | undefined, localCount: number | null | undefined, mode?: 'national' | 'local'): string | null;
export declare function resolveToruDisplayValues(item: ToruCountLike | null | undefined, mode?: 'national' | 'local'): ToruDisplayValues;
export declare function formatToruRatio(ratio: number | null | undefined): string | null;
export declare function getToruGroupLabel(groupId: number | null | undefined): string;
export declare function isToruAvailable(item: ToruCountLike | null | undefined): boolean;
export declare function resolveGuideToruMode(
    mode: string,
    item: ToruCountLike | null | undefined,
    isReserved: boolean,
): { visible: boolean; emphasized: boolean; showCount: boolean };
export declare function shouldOmitToruForCell(durationMin: number): boolean;
export declare function summaryFromReserveType(type: string | undefined, ruleId?: number | null): string;
export declare function toReservationView(summary: ReservationSummaryLike | 'unknown' | null | undefined): ReservationView;
export declare function reservationStatusMatchesFilter(status: string, filter: string): boolean;
export declare function toDialogReserve(summary: ReservationSummaryLike | 'unknown' | null | undefined): { type: string; reserveId: number; ruleId?: number } | undefined;
export declare function getRecordedToruSnapshot(recorded: object | null | undefined): { count: number; highlightBase: number | null; capturedAt: number | null } | null;
