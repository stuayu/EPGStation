<template>
    <v-card variant="outlined" class="ranking-filter pa-3">
        <div class="ranking-filter-row">
            <v-select
                class="filter-item"
                label="期間"
                density="compact"
                variant="outlined"
                hide-details
                :items="rangeItems"
                :model-value="filter.range"
                @update:model-value="(v: string) => emitChange({ range: v })"
            ></v-select>
            <v-select
                class="filter-item"
                label="放送波"
                density="compact"
                variant="outlined"
                hide-details
                :items="groupItems"
                :model-value="filter.groupId"
                @update:model-value="onChangeGroup"
            ></v-select>
            <v-select
                class="filter-item"
                label="地域"
                density="compact"
                variant="outlined"
                hide-details
                :items="regionItems"
                :model-value="filter.regionId"
                @update:model-value="(v: number | null) => emitChange({ regionId: v })"
            ></v-select>
            <v-select
                class="filter-item"
                label="ジャンル"
                density="compact"
                variant="outlined"
                hide-details
                clearable
                :items="genreItems"
                :model-value="filter.genre"
                @update:model-value="(v: number | null) => emitChange({ genre: v ?? null })"
            ></v-select>
            <v-select
                class="filter-item"
                label="並び順"
                density="compact"
                variant="outlined"
                hide-details
                :items="sortItems"
                :model-value="filter.sort"
                @update:model-value="(v: string) => emitChange({ sort: v })"
            ></v-select>
            <v-select
                class="filter-item filter-wide"
                label="予約状態"
                density="compact"
                variant="outlined"
                hide-details
                multiple
                chips
                closable-chips
                :items="reservationItems"
                :model-value="[...filter.reservations]"
                @update:model-value="(v: string[]) => emitChange({ reservations: v })"
            ></v-select>
        </div>
        <div class="ranking-filter-switches d-flex flex-wrap ga-4 mt-2">
            <v-switch
                label="無料放送のみ"
                density="compact"
                hide-details
                color="primary"
                :model-value="filter.isFree === true"
                @update:model-value="(v: boolean | null) => emitChange({ isFree: v === true ? true : null })"
            ></v-switch>
            <v-switch
                label="同時放送を局間で集約"
                density="compact"
                hide-details
                color="primary"
                :model-value="filter.groupBroadcasts"
                @update:model-value="(v: boolean | null) => emitChange({ groupBroadcasts: v === true })"
            ></v-switch>
            <v-switch
                label="放送中を含む"
                density="compact"
                hide-details
                color="primary"
                :model-value="filter.includeOnAir === true"
                @update:model-value="(v: boolean | null) => emitChange({ includeOnAir: v === true })"
            ></v-switch>
        </div>
    </v-card>
</template>

<script lang="ts">
import { RANKING_RANGES, RANKING_RESERVATION_FILTERS, RANKING_SORTS, RankingFilter } from '@/util/RankingQueryUtil.mjs';
import GenreUtil from '@/util/GenreUtil';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/**
 * 人気番組ランキングの条件入力。値の変更は親へ部分オブジェクトで通知する
 */
@Component({})
class RankingFilterComponent extends Vue {
    @Prop({ type: Object, required: true }) public filter!: RankingFilter;
    @Prop({ type: Array, default: () => [] }) public regions!: number[];

    public rangeItems = [
        { title: '今日', value: RANKING_RANGES[0] },
        { title: '明日', value: RANKING_RANGES[1] },
        { title: '3日間', value: RANKING_RANGES[2] },
        { title: '今後1週間', value: RANKING_RANGES[3] },
    ];
    public groupItems = [
        { title: '総合', value: null },
        { title: '地デジ', value: 1 },
        { title: 'BS', value: 2 },
        { title: 'CS', value: 5 },
    ];
    public sortItems = [
        { title: '人気度順', value: RANKING_SORTS[0] },
        { title: 'トル数順', value: RANKING_SORTS[1] },
        { title: '放送開始時刻順', value: RANKING_SORTS[2] },
    ];
    public reservationItems = [
        { title: '予約済み', value: RANKING_RESERVATION_FILTERS[0] },
        { title: '未予約', value: RANKING_RESERVATION_FILTERS[1] },
        { title: '予約競合', value: RANKING_RESERVATION_FILTERS[2] },
        { title: 'スキップ', value: RANKING_RESERVATION_FILTERS[3] },
        { title: '重複', value: RANKING_RESERVATION_FILTERS[4] },
    ];
    public genreItems = GenreUtil.getGenreListItems();

    get regionItems(): { title: string; value: number | null }[] {
        return [{ title: '全受信地域', value: null }, ...this.regions.map(id => ({ title: `地域 ${id}`, value: id }))];
    }

    /**
     * 放送波の選択を通知する (総合 = null)
     * @param value: number | null
     */
    public onChangeGroup(value: number | null): void {
        this.emitChange({ groupId: value === 1 || value === 2 || value === 5 ? value : null });
    }

    /**
     * 条件の変更を親へ通知する
     * @param partial: Partial<RankingFilter>
     */
    public emitChange(partial: Partial<RankingFilter>): void {
        this.$emit('change', partial);
    }
}

export default toNative(RankingFilterComponent);
</script>

<style lang="sass" scoped>
.ranking-filter-row
    display: flex
    flex-wrap: wrap
    gap: 8px
    .filter-item
        flex: 1 1 160px
        min-width: 0
    .filter-wide
        flex: 1 1 260px
</style>
