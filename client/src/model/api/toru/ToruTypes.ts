import * as apid from '../../../../../api';

/**
 * トル数 API の型。正は api.d.ts (サーバ契約 = toru-api.md)。
 * ここでは client 側で使う別名だけを置き、型を二重定義しない。
 */
export type ToruCountItem = apid.ToruCountItem;
export type ToruCountsResponse = apid.ToruCountsResponse;
export type ToruRankingItem = apid.ToruRankingItem;
export type ToruRankingBroadcast = apid.ToruRankingBroadcast;
export type ToruRankingResponse = apid.ToruRankingResponse;
export type ToruStatusResponse = apid.ToruStatusResponse;
export type ToruRefreshResponse = apid.ToruRefreshResponse;
export type ToruConnectionTestRequest = apid.ToruConnectionTestRequest;
export type ToruConnectionTestResponse = apid.ToruConnectionTestResponse;

/** 放送波グループ (1: 地上デジタル / 2: BS / 5: 110度CS) */
export type ToruGroupId = 1 | 2 | 5;

/** 人気度の段階 */
export type ToruPopularityLevel = 'normal' | 'many' | 'so-many' | 'festival';

/** 予約状態 (ReservationSummary.status) */
export type ReservationStatus = apid.ToruReservationStatus;

/** 予約状態の構造化表現 (boolean にしない) */
export type ReservationSummary = apid.ToruReservationSummary;

/** ランキング API へ渡す条件 (RankingQueryUtil.buildRankingQuery の結果)。api.d.ts に無い追加項目を含む */
export interface ToruRankingQuery {
    startAt: number;
    endAt: number;
    sort: string;
    includeOnAir: boolean;
    reservation: string;
    offset: number;
    limit: number;
    groupBroadcasts?: boolean;
    groupId?: number;
    regionId?: number;
    genre?: number;
    isFree?: boolean;
    toruDisplayMode?: 'national' | 'local';
}
