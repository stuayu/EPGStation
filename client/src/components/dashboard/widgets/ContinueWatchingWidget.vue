<template>
    <div class="continue-watching-widget px-2 pb-2">
        <WidgetStatus v-if="status !== 'ready'" :state="status" :message="message"></WidgetStatus>
        <div v-else class="continue-row">
            <v-btn
                v-for="record in items"
                :key="record.videoFileId"
                class="continue-card"
                variant="outlined"
                :aria-label="`視聴を再開: ${title(record)}、${progress(record)}パーセント`"
                @click="play(record)"
            >
                <v-img :src="thumbnailPath(record.recorded)" :width="thumbWidth" :height="thumbHeight" cover loading="lazy" class="rounded"></v-img>
                <div class="card-title">{{ title(record) }}</div>
                <div class="card-subtitle">{{ subtitle(record) }}</div>
                <v-progress-linear :model-value="progress(record)" color="primary" bg-color="surface" height="3"></v-progress-linear>
                <div v-if="remainingText(record) !== ''" class="card-remaining">{{ remainingText(record) }}</div>
            </v-btn>
        </div>
        <WatchHistoryPlayDialog v-model="isOpenPlayDialog" :videoFile="selectedVideoFile" :recordedId="selectedRecordedId" :title="selectedTitle"></WatchHistoryPlayDialog>
    </div>
</template>

<script lang="ts">
import WatchHistoryPlayDialog from '@/components/watchHistory/WatchHistoryPlayDialog.vue';
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import container from '@/model/ModelContainer';
import IDashboardContinueWatchingState from '@/model/state/dashboard/IDashboardContinueWatchingState';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../../api';
import { ContinueWatchingSettings } from './widgetSettings';

/**
 * 視聴を再開ウィジェット: 視聴履歴の続き・次の話を件数とサムネイルサイズで出す
 * 一覧の取得と更新通知は既存の DashboardContinueWatchingState をそのまま使う (同じ API を重ねて呼ばない)
 */
@Component({
    components: {
        WatchHistoryPlayDialog,
        WidgetStatus,
    },
})
class ContinueWatchingWidget extends Vue {
    @Prop({ required: true })
    public settings!: ContinueWatchingSettings;

    public isOpenPlayDialog: boolean = false;
    public selectedVideoFile: apid.VideoFile | null = null;
    public selectedRecordedId: apid.RecordedId | null = null;
    public selectedTitle: string = '';

    private continueWatchingState: IDashboardContinueWatchingState = container.get<IDashboardContinueWatchingState>('IDashboardContinueWatchingState');

    public continueItems: apid.WatchHistoryRecord[] = [];
    public available: boolean = false;

    get thumbWidth(): number {
        return this.settings.thumbnailSize === 'large' ? 128 : 64;
    }

    get thumbHeight(): number {
        return this.settings.thumbnailSize === 'large' ? 72 : 36;
    }

    /**
     * 表示する続き (設定件数まで)
     */
    get items(): apid.WatchHistoryRecord[] {
        return this.continueItems.slice(0, this.settings.limit);
    }

    get status(): 'ready' | 'empty' | 'disabled' {
        if (this.available === false) {
            return 'disabled';
        }

        return this.items.length === 0 ? 'empty' : 'ready';
    }

    get message(): string {
        return this.status === 'disabled' ? '視聴履歴は無効のため利用できません' : '視聴を再開できる番組はありません';
    }

    public created(): void {
        this.continueWatchingState.subscribe(this.onUpdated);
        this.refresh();
        void this.continueWatchingState.fetchData().then(() => this.refresh());
    }

    public beforeUnmount(): void {
        this.continueWatchingState.unsubscribe(this.onUpdated);
    }

    /**
     * 状態の更新通知。状態は Vue のリアクティブ対象外のため、表示用の値へ写し直す
     */
    public onUpdated(): void {
        this.refresh();
    }

    private refresh(): void {
        this.available = this.continueWatchingState.isAvailable();
        this.continueItems = [...this.continueWatchingState.getContinueWatching()];
    }

    public title(record: apid.WatchHistoryRecord): string {
        return record.recorded?.name ?? '(削除された録画)';
    }

    /**
     * 副題: シリーズ名があり番組名と違うときだけ出す (同じ文字列を二度出さない)
     */
    public subtitle(record: apid.WatchHistoryRecord): string {
        const seriesTitle = record.recorded?.series?.seriesTitle ?? '';
        return seriesTitle.length > 0 && seriesTitle !== this.title(record) ? seriesTitle : '';
    }

    public thumbnailPath(recorded: apid.RecordedItem | null): string {
        const thumbnail = recorded?.thumbnails?.[0];
        return typeof thumbnail === 'number' ? `./api/thumbnails/${thumbnail}` : './img/noimg.png';
    }

    /**
     * 残りの視聴時間 (分、切り上げ)。長さが分からないときや視聴済みのときは空文字
     */
    public remainingText(record: apid.WatchHistoryRecord): string {
        if (record.duration <= 0) return '';
        const remainingSec = record.duration - record.position;
        if (remainingSec <= 0) return '';
        return `残り ${Math.ceil(remainingSec / 60)} 分`;
    }

    public progress(record: apid.WatchHistoryRecord): number {
        if (record.duration <= 0) return 0;
        return Math.max(0, Math.min(100, Math.round((record.position / record.duration) * 100)));
    }

    public play(record: apid.WatchHistoryRecord): void {
        if (record.recorded === null) return;
        const videoFile = record.recorded.videoFiles?.find(file => file.id === record.videoFileId) ?? null;
        if (videoFile === null) {
            void this.$router.push(`/recorded/detail/${record.recordedId}`);
            return;
        }
        this.selectedVideoFile = videoFile;
        this.selectedRecordedId = record.recordedId;
        this.selectedTitle = this.title(record);
        this.isOpenPlayDialog = true;
    }
}

export default toNative(ContinueWatchingWidget);
</script>

<style lang="sass" scoped>
.continue-row
    display: flex
    gap: 8px
    overflow-x: auto
    padding-bottom: 4px

.continue-card
    flex: 0 0 auto
    width: 168px
    height: auto !important
    padding: 8px !important
    text-transform: none

.continue-card :deep(.v-btn__content)
    flex-direction: column
    align-items: stretch
    white-space: normal
    text-align: left
    width: 100%

.card-title
    font-weight: 600
    overflow: hidden
    text-overflow: ellipsis
    white-space: nowrap
    width: 100%

.card-subtitle
    font-size: 0.75rem
    opacity: 0.7
    overflow: hidden
    text-overflow: ellipsis
    white-space: nowrap
    width: 100%
    margin-bottom: 4px

.card-remaining
    font-size: 0.75rem
    font-weight: 600
    margin-top: 2px
    white-space: nowrap
</style>
