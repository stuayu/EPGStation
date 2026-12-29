import { inject, injectable } from 'inversify';
import IToruApiModel from '../../api/toru/IToruApiModel';
import { ToruRankingItem } from '../../api/toru/ToruTypes';
import IToruState from '../toru/IToruState';
import { IToruDisplaySettingStorageModel } from '../../storage/toru/IToruDisplaySettingStorageModel';
import { buildRankingQuery, DEFAULT_RANKING_FILTER, nextRankingOffset, normalizeRankingFilter, RANKING_PAGE_SIZE, RankingFilter } from '../../../util/RankingQueryUtil.mjs';
import { rankingJapanDay, rankingPageCalendarRange } from '../../../util/RankingPagePreferences.mjs';
import IRankingState from './IRankingState';

/**
 * /ranking の条件と読み込み済み一覧。
 * 応答の順序が古い要求は捨てる (条件を連続で変えたとき)。
 */
@injectable()
export default class RankingState implements IRankingState {
    private apiModel: IToruApiModel;
    private toruState: IToruState;
    private toruDisplaySetting: IToruDisplaySettingStorageModel;
    private filter: RankingFilter = normalizeRankingFilter(DEFAULT_RANKING_FILTER);
    private items: ToruRankingItem[] = [];
    private total: number | null = null;
    private loading: boolean = false;
    private error: boolean = false;
    private requestSeq: number = 0;
    /** 同一条件のページ追加・Socket 再同期では期間を動かさない */
    private queryNow: number | null = null;

    constructor(
        @inject('IToruApiModel') apiModel: IToruApiModel,
        @inject('IToruState') toruState: IToruState,
        @inject('IToruDisplaySettingStorageModel') toruDisplaySetting: IToruDisplaySettingStorageModel,
    ) {
        this.apiModel = apiModel;
        this.toruState = toruState;
        this.toruDisplaySetting = toruDisplaySetting;
    }

    public getFilter(): RankingFilter {
        return this.filter;
    }

    /**
     * 条件を変えて先頭から取り直す
     * @param filter: Partial<RankingFilter>
     */
    public async setFilter(filter: Partial<RankingFilter>): Promise<void> {
        // A page entry may belong to another session; do not show its previous results while loading.
        this.items = [];
        this.total = null;
        this.filter = normalizeRankingFilter({ ...this.filter, ...filter });
        await this.fetchFirst();
    }

    /**
     * 先頭ページ (RANKING_PAGE_SIZE 件) を取得する
     */
    public async fetchFirst(): Promise<void> {
        this.queryNow = Date.now();
        await this.load(0, RANKING_PAGE_SIZE, false);
    }

    /**
     * 次ページを追加する
     */
    public async fetchMore(): Promise<void> {
        const offset = nextRankingOffset(this.items.length, this.total);
        if (offset < 0 || this.loading) return;
        await this.load(offset, RANKING_PAGE_SIZE, true);
    }

    /**
     * 読み込み済みの範囲を 1 回の要求で取り直す (予約状態の同期用)
     */
    public async refreshLoaded(): Promise<void> {
        if ((this.filter.range === 'today' || this.filter.range === 'tomorrow') && this.queryNow !== null &&
            rankingJapanDay(this.queryNow) !== rankingJapanDay(Date.now())) {
            await this.fetchFirst();
            return;
        }
        if (this.items.length === 0) return;
        await this.load(0, this.items.length, false);
    }

    /**
     * 取得処理
     * @param offset: number
     * @param limit: number
     * @param append: boolean 追加読み込みなら既存の末尾へつなぐ
     */
    private async load(offset: number, limit: number, append: boolean): Promise<void> {
        const seq = ++this.requestSeq;
        this.loading = true;
        try {
            const now = this.queryNow ?? Date.now();
            const query = buildRankingQuery(this.filter, now, offset, limit) as ReturnType<typeof buildRankingQuery> & {
                toruDisplayMode?: 'national' | 'local';
            };
            query.toruDisplayMode = this.toruDisplaySetting.getSavedValue().countMode ?? 'national';
            const jst = rankingPageCalendarRange(this.filter.range, now);
            if (jst !== null) Object.assign(query, jst);
            const result = await this.apiModel.getRanking(query);
            if (seq !== this.requestSeq) return; // 古い応答は捨てる
            const newItems = result.items;
            this.items = append ? [...this.items, ...newItems] : newItems;
            this.total = result.total;
            this.error = false;
            this.toruState.putCounts(newItems.filter(item => item.toru !== null).map(item => item.toru as NonNullable<typeof item.toru>));
        } catch (err) {
            if (seq !== this.requestSeq) return;
            // 失敗しても既存の表示は消さない (未予約として扱わない)
            this.error = true;
            throw err;
        } finally {
            if (seq === this.requestSeq) this.loading = false;
        }
    }

    public getItems(): ToruRankingItem[] {
        return this.items;
    }

    public getTotal(): number | null {
        return this.total;
    }

    public hasMore(): boolean {
        return nextRankingOffset(this.items.length, this.total) >= 0;
    }

    public isLoading(): boolean {
        return this.loading;
    }

    public hasError(): boolean {
        return this.error;
    }
}
