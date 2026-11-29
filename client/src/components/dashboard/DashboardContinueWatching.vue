<template>
    <section v-if="available && (continueItems.length > 0 || nextItems.length > 0)" class="dashboard-history">
        <div v-if="continueItems.length > 0" class="history-section">
            <h2 class="history-title">視聴を続ける</h2>
            <div class="history-row" aria-label="視聴を続ける録画">
                <v-btn
                    v-for="record in continueItems"
                    :key="record.videoFileId"
                    class="history-card"
                    variant="outlined"
                    :aria-label="`視聴を続ける: ${title(record)}、${progress(record)}パーセント`"
                    @click="play(record)"
                >
                    <v-img :src="thumbnailPath(record.recorded)" width="64" height="36" cover loading="lazy" class="card-image rounded"></v-img>
                    <div class="card-title">{{ title(record) }}</div>
                    <div class="card-subtitle">
                        {{ seriesTitle(record.recorded) }}
                        <span v-if="episodeLabel(record.recorded)">・ {{ episodeLabel(record.recorded) }}</span>
                    </div>
                    <v-progress-linear :model-value="progress(record)" color="primary" bg-color="surface" height="3" class="card-progress"></v-progress-linear>
                </v-btn>
            </div>
        </div>
        <div v-if="nextItems.length > 0" class="history-section">
            <h2 class="history-title">次の話</h2>
            <div class="history-row" aria-label="次に見られる話">
                <v-btn
                    v-for="item in nextItems"
                    :key="item.recorded.id"
                    class="history-card"
                    variant="outlined"
                    :aria-label="`次の話を再生: ${seriesTitle(item.recorded)}、${item.label}`"
                    @click="playNext(item)"
                >
                    <v-img :src="thumbnailPath(item.recorded)" width="64" height="36" cover loading="lazy" class="card-image rounded"></v-img>
                    <div class="card-title">{{ seriesTitle(item.recorded) }}</div>
                    <div class="card-subtitle">{{ item.label }}</div>
                </v-btn>
            </div>
        </div>
        <WatchHistoryPlayDialog v-model="isOpenPlayDialog" :videoFile="selectedVideoFile" :recordedId="selectedRecordedId" :title="selectedTitle"></WatchHistoryPlayDialog>
    </section>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import IDashboardContinueWatchingState, { DashboardNextEpisode } from '@/model/state/dashboard/IDashboardContinueWatchingState';
import WatchHistoryPlayDialog from '@/components/watchHistory/WatchHistoryPlayDialog.vue';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

@Component({ components: { WatchHistoryPlayDialog } })
class DashboardContinueWatching extends Vue {
    @Prop({ default: 0 }) public refreshKey!: number;
    public state: IDashboardContinueWatchingState = container.get<IDashboardContinueWatchingState>('IDashboardContinueWatchingState');
    public available = false;
    public continueItems: apid.WatchHistoryRecord[] = [];
    public nextItems: DashboardNextEpisode[] = [];
    public isOpenPlayDialog = false;
    public selectedVideoFile: apid.VideoFile | null = null;
    public selectedRecordedId: apid.RecordedId | null = null;
    public selectedTitle = '';

    public title(record: apid.WatchHistoryRecord): string {
        return record.recorded?.name ?? '(削除された録画)';
    }

    public thumbnailPath(recorded: apid.RecordedItem | null): string {
        const thumbnail = recorded?.thumbnails?.[0];
        return typeof thumbnail === 'number' ? `./api/thumbnails/${thumbnail}` : './img/noimg.png';
    }

    public seriesTitle(recorded: apid.RecordedItem | null): string {
        return recorded?.series?.seriesTitle ?? recorded?.name ?? '';
    }

    public episodeLabel(recorded: apid.RecordedItem | null): string {
        return (
            recorded?.series?.episodeLabel ??
            (recorded?.series?.episodeNumber === null || recorded?.series?.episodeNumber === undefined ? '' : `第${recorded.series.episodeNumber}話`)
        );
    }

    public progress(record: apid.WatchHistoryRecord): number {
        if (record.duration <= 0) return 0;
        return Math.max(0, Math.min(100, Math.round((record.position / record.duration) * 100)));
    }

    @Watch('refreshKey', { immediate: true })
    public onRefreshKeyChanged(): void {
        this.available = this.state.isAvailable();
        this.continueItems = [...this.state.getContinueWatching()];
        this.nextItems = [...this.state.getNextEpisodes()];
    }

    public play(record: apid.WatchHistoryRecord): void {
        if (record.recorded === null) return;
        const videoFile = record.recorded.videoFiles?.find(file => file.id === record.videoFileId) ?? null;
        if (videoFile === null) {
            void this.$router.push(`/recorded/detail/${record.recordedId}`);
            return;
        }
        this.openPlayDialog(videoFile, record.recordedId, this.title(record));
    }

    public playNext(item: DashboardNextEpisode): void {
        this.openPlayDialog(item.videoFile, item.recorded.id, `${this.seriesTitle(item.recorded)} ${item.label}`);
    }

    private openPlayDialog(videoFile: apid.VideoFile, recordedId: apid.RecordedId, title: string): void {
        this.selectedVideoFile = videoFile;
        this.selectedRecordedId = recordedId;
        this.selectedTitle = title;
        this.isOpenPlayDialog = true;
    }
}

export default toNative(DashboardContinueWatching);
</script>

<style lang="sass" scoped>
// 3 列の .dashboard の外 (上) に置く。既存の枠を画面外へ押し出さないよう 1 行に収める。
// 高さを変えるときは Dashboard.vue の .dashboard-history + .app-content も直す
.dashboard-history
    display: flex
    gap: 16px
    box-sizing: border-box
    width: 100%
    max-width: 1800px
    height: 88px
    margin: 0 auto
    padding: 4px 8px
    overflow-x: auto
    overflow-y: hidden
    overscroll-behavior-x: contain

.history-section
    flex: 0 0 auto

.history-title
    margin: 0
    font-size: 0.75rem
    font-weight: 500
    line-height: 20px

.history-row
    display: flex
    gap: 8px

.history-card
    flex: 0 0 auto
    width: 208px
    height: 52px
    padding: 0 8px
    text-align: left
    text-transform: none
    letter-spacing: normal
    border-color: rgba(var(--v-border-color), var(--v-border-opacity))

    // v-btn の内側 (既定は横並び) を「画像 + 2 行の文字」の格子にする
    :deep(.v-btn__content)
        display: grid
        grid-template-columns: 64px minmax(0, 1fr)
        grid-template-rows: 18px 18px
        column-gap: 8px
        width: 100%
        min-width: 0
        white-space: nowrap

.card-image
    grid-column: 1
    grid-row: 1 / span 2

.card-title,
.card-subtitle
    grid-column: 2
    overflow: hidden
    text-overflow: ellipsis
    line-height: 18px

.card-title
    grid-row: 1
    font-size: 0.8125rem
    font-weight: 500

.card-subtitle
    grid-row: 2
    font-size: 0.75rem
    opacity: 0.78

// 画像の下端に重ねる
.card-progress
    grid-column: 1
    grid-row: 2
    align-self: end
</style>
