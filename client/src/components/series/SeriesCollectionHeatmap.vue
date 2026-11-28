<template>
    <v-card class="mb-3 series-collection" variant="outlined">
        <v-card-title class="d-flex align-center flex-wrap ga-2 text-subtitle-1">
            <span>収集状況</span>
            <span class="text-caption text-medium-emphasis">{{ totalText }}</span>
        </v-card-title>
        <v-card-text>
            <!-- 集計: 色に加えてアイコンと文字で状態を示す -->
            <ul class="series-collection__summary" aria-label="収集状況の集計">
                <li v-for="item in summaryItems" :key="item.state" class="series-collection__summary-item">
                    <span class="collection-cell" :class="`is-${item.state}`" aria-hidden="true">
                        <v-icon size="x-small">{{ item.icon }}</v-icon>
                    </span>
                    <span>{{ item.label }} <strong>{{ item.count }}</strong> 話</span>
                </li>
            </ul>
            <div class="text-caption text-medium-emphasis mb-3">
                録画 {{ collection.summary.recordedCount }} 件 / 話数 {{ collection.summary.episodeCount }} 話 · 重複 {{ collection.summary.duplicateEpisodeCount }} 話
            </div>

            <v-alert v-if="collection.truncated" type="info" density="compact" variant="tonal" class="mb-3">
                話数が多いため先頭の {{ collection.episodes.length }} 話だけを表示しています (集計は全体です)
            </v-alert>

            <!-- 1 マス = 1 話。押すと話数一覧の該当話へ移動して展開する (録画の無い話は下の説明だけを表示する) -->
            <div v-for="group in groups" :key="group.key" class="series-collection__season">
                <div v-if="multiSeason" class="text-caption text-medium-emphasis mb-1">{{ group.label }}</div>
                <div class="series-collection__grid" role="group" aria-label="話数ごとの収集状況">
                    <button
                        v-for="item in group.items"
                        :key="item.index"
                        type="button"
                        class="collection-cell"
                        :class="`is-${item.episode.state}`"
                        :aria-label="ariaLabelOf(item.episode)"
                        :aria-pressed="selectedKey === slotKeyOf(item.episode) ? 'true' : 'false'"
                        :title="ariaLabelOf(item.episode)"
                        @click="select(item.episode)"
                    >
                        <v-icon size="small" aria-hidden="true">{{ iconOf(item.episode.state) }}</v-icon>
                    </button>
                </div>
            </div>

            <!-- 選択中の話数の説明と、品質異常の話数の再放送候補 (提案のみ。予約はしない) -->
            <div v-if="selected" ref="selectedDetail" class="series-collection__detail mt-3" aria-live="polite">
                <div class="d-flex align-center flex-wrap ga-2">
                    <strong>{{ episodeLabelOf(selected) }}</strong>
                    <v-chip size="x-small" label>{{ stateLabelOf(selected.state) }}</v-chip>
                    <span class="text-caption text-medium-emphasis">{{ recordingTextOf(selected) }}</span>
                </div>
                <div class="text-body-2 mt-1">{{ descriptionOf(selected.state) }}</div>
                <ul v-if="selected.reasons.length > 0" class="text-caption text-medium-emphasis mt-1">
                    <li v-for="reason in selected.reasons" :key="reason">{{ reason }}</li>
                </ul>
                <div v-if="selected.state === 'quality-issue'" class="mt-2">
                    <div class="text-subtitle-2">再放送の予定 (提案)</div>
                    <div v-if="collection.replacementSearchFailed" class="text-caption text-medium-emphasis">再放送予定を確認できませんでした</div>
                    <ul v-else-if="selected.replacements.length > 0" class="series-collection__replacements">
                        <li v-for="replacement in selected.replacements" :key="replacement.programId" class="text-body-2">
                            {{ replacementTextOf(replacement) }}
                        </li>
                    </ul>
                    <div v-else class="text-caption text-medium-emphasis">今後の再放送予定は見つかりませんでした</div>
                </div>
            </div>
        </v-card-text>
    </v-card>
</template>
<script lang="ts">
import * as apid from '../../../../api';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import {
    seriesCollectionAriaLabel,
    seriesCollectionEpisodeLabel,
    seriesCollectionRecordingText,
    seriesCollectionReplacementText,
    seriesCollectionSeasonGroups,
    seriesCollectionSlotKey,
    seriesCollectionStateDescription,
    seriesCollectionStateIcon,
    seriesCollectionStateLabel,
    seriesCollectionSummaryItems,
    seriesCollectionTotalText,
    hasMultipleSeasons,
} from '../../util/SeriesCollectionView';

/**
 * シリーズ詳細の話数ヒートマップ。1 マス = 1 話。
 * マスを押すと 'open-episode' で親に通知し、親が話数一覧の該当話を展開・スクロールする
 */
@Component({ emits: ['open-episode'] })
class SeriesCollectionHeatmap extends Vue {
    @Prop({ required: true }) readonly collection!: apid.SeriesCollection;

    // 選択中の枠 (SeriesCollectionView.seriesCollectionSlotKey)。再読み込みで同じ話を指し続けられるように文字列で持つ
    selectedKey: string | null = null;

    get multiSeason(): boolean {
        return hasMultipleSeasons(this.collection.episodes);
    }
    get groups() {
        return seriesCollectionSeasonGroups(this.collection.episodes);
    }
    get summaryItems() {
        return seriesCollectionSummaryItems(this.collection.summary);
    }
    get totalText(): string {
        return seriesCollectionTotalText(this.collection);
    }
    get selected(): apid.SeriesCollectionEpisode | null {
        if (this.selectedKey === null) return null;
        return this.collection.episodes.find(episode => seriesCollectionSlotKey(episode) === this.selectedKey) ?? null;
    }

    slotKeyOf(episode: apid.SeriesCollectionEpisode): string {
        return seriesCollectionSlotKey(episode);
    }
    episodeLabelOf(episode: apid.SeriesCollectionEpisode): string {
        return seriesCollectionEpisodeLabel(episode, this.multiSeason);
    }
    ariaLabelOf(episode: apid.SeriesCollectionEpisode): string {
        return seriesCollectionAriaLabel(episode, this.multiSeason);
    }
    stateLabelOf(state: apid.SeriesCollectionState): string {
        return seriesCollectionStateLabel(state);
    }
    iconOf(state: apid.SeriesCollectionState): string {
        return seriesCollectionStateIcon(state);
    }
    descriptionOf(state: apid.SeriesCollectionState): string {
        return seriesCollectionStateDescription(state);
    }
    recordingTextOf(episode: apid.SeriesCollectionEpisode): string {
        return seriesCollectionRecordingText(episode);
    }
    replacementTextOf(replacement: apid.SeriesCollectionReplacement): string {
        return seriesCollectionReplacementText(replacement, value => this.formatDate(value));
    }
    formatDate(value: number): string {
        return new Date(value).toLocaleString();
    }

    /**
     * 枠を選択する。録画のある話数なら話数一覧で開くよう親へ通知する
     * @param episode 押された枠
     */
    async select(episode: apid.SeriesCollectionEpisode): Promise<void> {
        this.selectedKey = seriesCollectionSlotKey(episode);
        if (episode.episodeId !== null && episode.listIndex !== null) {
            this.$emit('open-episode', episode);
        } else {
            await this.$nextTick();
            (this.$refs.selectedDetail as HTMLElement | undefined)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    }
}
export default toNative(SeriesCollectionHeatmap);
</script>
<style scoped>
.series-collection__summary { display: flex; flex-wrap: wrap; gap: 8px 16px; list-style: none; padding: 0; margin: 0 0 8px; }
.series-collection__summary-item { display: inline-flex; align-items: center; gap: 6px; }
.series-collection__grid { display: flex; flex-wrap: wrap; gap: 4px; }
.series-collection__season + .series-collection__season { margin-top: 12px; }
.series-collection__replacements { padding-left: 1.2em; }
.collection-cell {
    display: inline-flex;
    width: 28px;
    height: 28px;
    flex: 0 0 auto;
    align-items: center;
    justify-content: center;
    border: 1px solid transparent;
    border-radius: 4px;
    color: #fff;
    cursor: pointer;
}
.collection-cell:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
.collection-cell[aria-pressed='true'] { box-shadow: 0 0 0 2px rgb(var(--v-theme-primary)); }
.collection-cell.is-saved { background: #2e7d32; }
.collection-cell.is-alternative { background: #1565c0; }
.collection-cell.is-quality-issue { background: #bf360c; }
.collection-cell.is-missing { background: #c62828; }
.collection-cell.is-not-aired { border: 1px dashed #78909c; background: #ffffff; color: #37474f; }
.collection-cell.is-unknown { border: 1px dashed #78909c; background: #eceff1; color: #37474f; }
@media (max-width: 599px) {
    .collection-cell { width: 26px; height: 26px; }
}
</style>
