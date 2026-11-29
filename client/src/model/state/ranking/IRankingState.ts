import { ReservationSummary, ToruRankingItem } from '../../api/toru/ToruTypes';
import { RankingFilter } from '../../../util/RankingQueryUtil.mjs';

export type { RankingFilter };
export type { ToruRankingItem, ReservationSummary };

export default interface IRankingState {
    /** 現在の条件 (正規化済み) */
    getFilter(): RankingFilter;
    /** 条件の一部を変えて先頭から取り直す */
    setFilter(filter: Partial<RankingFilter>): Promise<void>;
    /** 先頭ページを取得する */
    fetchFirst(): Promise<void>;
    /** 次ページ (20 件) を追加読み込みする。上限 100 件・総件数到達時は何もしない */
    fetchMore(): Promise<void>;
    /** 読み込み済み範囲の予約状態・トル数を取り直す (予約変更・復帰時) */
    refreshLoaded(): Promise<void>;
    getItems(): ToruRankingItem[];
    getTotal(): number | null;
    hasMore(): boolean;
    isLoading(): boolean;
    /** 直近の取得が失敗したか (失敗時は表示を消さず、未予約として扱わない) */
    hasError(): boolean;
}
