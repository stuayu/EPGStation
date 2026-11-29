<template>
    <v-main>
        <TitleBar title="視聴履歴"></TitleBar>
        <v-container>
            <div class="d-flex align-center flex-wrap ga-2 mb-3">
                <v-chip-group v-model="viewMode" mandatory selected-class="text-primary" @update:model-value="onChangeViewMode">
                    <v-chip value="file" size="small" variant="outlined">ファイル</v-chip>
                    <v-chip value="episode" size="small" variant="outlined">話数</v-chip>
                </v-chip-group>
                <v-chip-group v-model="statusFilter" mandatory selected-class="text-primary" @update:model-value="onChangeFilter">
                    <v-chip value="all" size="small" variant="outlined">すべて</v-chip>
                    <v-chip value="watching" size="small" variant="outlined">視聴中</v-chip>
                    <v-chip value="watched" size="small" variant="outlined">視聴済み</v-chip>
                </v-chip-group>
                <v-spacer></v-spacer>
                <span class="text-caption text-grey">{{ activeTotal }} 件</span>
                <v-btn icon variant="text" size="small" :loading="isLoading" title="再読み込み" @click="fetchData">
                    <v-icon>mdi-refresh</v-icon>
                </v-btn>
            </div>

            <v-alert v-if="isEnabled === false" type="info">視聴履歴機能 (featureFlags.watchHistory) が無効です</v-alert>
            <v-alert v-else-if="viewMode === 'episode' && isLoading === false && episodeRecords.length === 0" type="info">話数単位の視聴履歴はまだありません</v-alert>
            <v-alert v-else-if="viewMode === 'file' && isLoading === false && records.length === 0" type="info">視聴履歴はまだありません</v-alert>

            <v-list v-else-if="viewMode === 'episode'" lines="two" class="history-list">
                <v-list-item v-for="record in episodeRecords" :key="record.episodeId" class="history-item" @click="playEpisode(record)">
                    <template #prepend>
                        <v-img :src="episodeThumbnailPath(record)" width="120" height="68" cover class="rounded mr-3 flex-grow-0"></v-img>
                    </template>
                    <div class="episode-title text-body-2 font-weight-medium">{{ episodeTitle(record) }}</div>
                    <div class="episode-label text-caption">{{ episodeLabel(record) }}</div>
                    <div class="text-caption text-grey episode-channel">
                        {{ episodeChannelText(record) }}
                    </div>
                    <div class="d-flex align-center flex-wrap ga-2 mt-1">
                        <v-chip size="x-small" :color="record.status === 'watched' ? 'success' : record.status === 'watching' ? 'primary' : 'grey'" variant="tonal" class="flex-shrink-0">
                            {{ statusLabel(record.status) }}
                        </v-chip>
                        <v-chip v-if="record.manual" size="x-small" variant="outlined" class="flex-shrink-0">手動</v-chip>
                        <v-progress-linear
                            :model-value="episodeProgress(record)"
                            :color="record.status === 'watched' ? 'success' : 'primary'"
                            height="4"
                            rounded
                            class="progress"
                        ></v-progress-linear>
                        <span v-if="record.duration > 0" class="text-caption text-grey position-text">{{ positionText(record) }}</span>
                    </div>
                    <template #append>
                        <v-btn
                            icon
                            variant="text"
                            size="small"
                            :title="record.status === 'watched' ? '未視聴に戻す' : '視聴済みにする'"
                            @click.prevent.stop="toggleEpisodeWatched(record)"
                        >
                            <v-icon size="small">{{ record.status === 'watched' ? 'mdi-check-circle' : 'mdi-check-circle-outline' }}</v-icon>
                        </v-btn>
                    </template>
                </v-list-item>
            </v-list>

            <v-list v-else lines="two" class="history-list">
                <v-list-item v-for="record in records" :key="record.videoFileId" class="history-item" @click="play(record)">
                    <template #prepend>
                        <v-img :src="thumbnailPath(record)" width="120" height="68" cover class="rounded mr-3 flex-grow-0"></v-img>
                    </template>
                    <v-list-item-title class="text-body-2 font-weight-medium">{{ title(record) }}</v-list-item-title>
                    <v-list-item-subtitle class="text-caption">
                        {{ channelName(record) }} ・ {{ formatDate(record.updatedAt) }} に視聴
                    </v-list-item-subtitle>
                    <div class="d-flex align-center flex-wrap ga-2 mt-1">
                        <v-chip size="x-small" :color="record.status === 'watched' ? 'success' : 'primary'" variant="tonal" class="flex-shrink-0">
                            {{ record.status === 'watched' ? '視聴済み' : '視聴中' }}
                        </v-chip>
                        <v-progress-linear
                            :model-value="progress(record)"
                            :color="record.status === 'watched' ? 'success' : 'primary'"
                            height="4"
                            rounded
                            class="progress"
                        ></v-progress-linear>
                        <span class="text-caption text-grey position-text">{{ positionText(record) }}</span>
                    </div>
                    <template #append>
                        <v-btn
                            icon
                            variant="text"
                            size="small"
                            title="この履歴を削除"
                            @click.prevent.stop="deleteHistory(record)"
                        >
                            <v-icon size="small">mdi-delete-outline</v-icon>
                        </v-btn>
                    </template>
                </v-list-item>
            </v-list>

            <v-pagination
                v-if="pageCount > 1"
                v-model="page"
                :length="pageCount"
                :total-visible="isMobile === true ? 3 : 7"
                :show-first-last-page="isMobile === false"
                density="comfortable"
                class="mt-3"
                @update:model-value="fetchData"
            ></v-pagination>
            <WatchHistoryPlayDialog
                v-model="isOpenPlayDialog"
                v-bind:videoFile="playDialogVideoFile"
                v-bind:recordedId="playDialogRecordedId"
                v-bind:title="playDialogTitle"
            ></WatchHistoryPlayDialog>
        </v-container>
    </v-main>
</template>

<script lang="ts">
import TitleBar from '@/components/titleBar/TitleBar.vue';
import WatchHistoryPlayDialog from '@/components/watchHistory/WatchHistoryPlayDialog.vue';
import container from '@/model/ModelContainer';
import ISeriesApiModel from '@/model/api/series/ISeriesApiModel';
import IVideoApiModel from '@/model/api/video/IVideoApiModel';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import { isFeatureEnabled } from '@/util/FeatureFlags';
import DateUtil from '@/util/DateUtil';
import { Component, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../api';

/**
 * 視聴履歴の一覧画面。
 * 最後に見た順に並べ、再生位置・視聴状態を出す。行をクリックすると続きから再生する
 */
@Component({ components: { TitleBar, WatchHistoryPlayDialog } })
class WatchHistoryView extends Vue {
    // 1 ページあたりの表示件数
    private static readonly PAGE_SIZE = 24;

    // 一覧の単位。file (録画ファイル単位、既定) / episode (話数単位)
    public viewMode: 'file' | 'episode' = 'file';
    public records: apid.WatchHistoryRecord[] = [];
    public total: number = 0;
    public episodeRecords: apid.EpisodeWatchRecord[] = [];
    public episodeTotal: number = 0;
    public page: number = 1;
    public statusFilter: 'all' | 'watching' | 'watched' = 'all';
    public isLoading: boolean = false;

    // 再生方法を選ぶダイアログの状態
    public isOpenPlayDialog: boolean = false;
    public playDialogVideoFile: apid.VideoFile | null = null;
    public playDialogRecordedId: apid.RecordedId | null = null;
    public playDialogTitle: string = '';

    private videoApiModel: IVideoApiModel = container.get<IVideoApiModel>('IVideoApiModel');
    private seriesApiModel: ISeriesApiModel = container.get<ISeriesApiModel>('ISeriesApiModel');
    private serverConfig: IServerConfigModel = container.get<IServerConfigModel>('IServerConfigModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private settingStorageModel: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');

    /** 狭い端末では先頭・最終のボタンと表示数を減らす (前後のボタンが画面外へ出るのを防ぐ) */
    get isMobile(): boolean {
        return this.$vuetify.display.smAndDown;
    }

    get isEnabled(): boolean {
        return isFeatureEnabled(this.serverConfig.getConfig(), 'watchHistory');
    }

    // 表示中の単位の総件数
    get activeTotal(): number {
        return this.viewMode === 'episode' ? this.episodeTotal : this.total;
    }

    get pageCount(): number {
        return Math.ceil(this.activeTotal / WatchHistoryView.PAGE_SIZE);
    }

    public mounted(): void {
        void this.fetchData();
    }

    public onChangeFilter(): void {
        this.page = 1;
        void this.fetchData();
    }

    public onChangeViewMode(): void {
        this.page = 1;
        void this.fetchData();
    }

    public async fetchData(): Promise<void> {
        if (this.isEnabled === false) {
            return;
        }

        this.isLoading = true;
        try {
            const status = this.statusFilter === 'all' ? undefined : this.statusFilter;
            const offset = (this.page - 1) * WatchHistoryView.PAGE_SIZE;
            const isHalfWidth = this.settingStorageModel.getSavedValue().isHalfWidthDisplayed;
            if (this.viewMode === 'episode') {
                const result = await this.seriesApiModel.getEpisodeWatchRecords({
                    offset,
                    limit: WatchHistoryView.PAGE_SIZE,
                    status,
                    isHalfWidth,
                });
                this.episodeRecords = result.records;
                this.episodeTotal = result.total;
            } else {
                const result = await this.videoApiModel.getWatchHistories({
                    offset,
                    limit: WatchHistoryView.PAGE_SIZE,
                    status,
                    isHalfWidth,
                });
                this.records = result.records;
                this.total = result.total;
            }
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: '視聴履歴の取得に失敗しました' });
        } finally {
            this.isLoading = false;
        }
    }

    public statusLabel(status: apid.WatchStatus): string {
        return status === 'watched' ? '視聴済み' : status === 'watching' ? '視聴中' : '未視聴';
    }

    public episodeTitle(record: apid.EpisodeWatchRecord): string {
        return record.seriesTitle ?? record.recorded?.name ?? '(不明なシリーズ)';
    }

    /**
     * 話数の表示 (「第 3 話 サブタイトル」)。話数番号が無いときはサブタイトルだけ
     */
    public episodeLabel(record: apid.EpisodeWatchRecord): string {
        const number = record.number === null ? '' : `第${record.number}話`;
        return [number, record.title ?? ''].filter(text => text !== '').join(' ');
    }

    public episodeChannelText(record: apid.EpisodeWatchRecord): string {
        const channel = record.recorded?.tsChannelName ?? record.recorded?.channelName ?? '';
        const updated = record.updatedAt === null ? '' : `${this.formatDate(record.updatedAt)} に視聴`;
        return [channel, updated].filter(text => text !== '').join(' ・ ');
    }

    public episodeThumbnailPath(record: apid.EpisodeWatchRecord): string {
        const thumbnails = record.recorded?.thumbnails;

        return typeof thumbnails === 'undefined' || thumbnails.length === 0
            ? './img/noimg.png'
            : `./api/thumbnails/${thumbnails[0]}`;
    }

    public episodeProgress(record: apid.EpisodeWatchRecord): number {
        if (record.progress === null) {
            return record.status === 'watched' ? 100 : 0;
        }

        return Math.min(100, Math.round(record.progress * 100));
    }

    /**
     * 話数の視聴状態を手動で切り替える (視聴済み ⇔ 未視聴)。録画ファイルの履歴は変えない
     */
    public async toggleEpisodeWatched(record: apid.EpisodeWatchRecord): Promise<void> {
        const next = record.status === 'watched' ? 'unwatched' : 'watched';
        try {
            await this.seriesApiModel.setEpisodeWatch(record.episodeId, next);
            this.snackbarState.open({ color: 'success', text: next === 'watched' ? '視聴済みにしました' : '未視聴に戻しました' });
            await this.fetchData();
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: '視聴状態の更新に失敗しました' });
        }
    }

    /**
     * 話数の最大進捗の録画を再生する。再生できる録画が無い話数 (手動設定だけの話数) は何もしない
     */
    public playEpisode(record: apid.EpisodeWatchRecord): void {
        if (record.recorded === null || record.bestVideoFileId === null) {
            this.snackbarState.open({ color: 'info', text: '再生できる録画がありません' });

            return;
        }

        const videoFile = record.recorded.videoFiles?.find(video => video.id === record.bestVideoFileId) ?? null;
        if (videoFile === null) {
            void this.$router.push(`/recorded/detail/${record.recorded.id}`);

            return;
        }

        this.playDialogVideoFile = videoFile;
        this.playDialogRecordedId = record.recorded.id;
        this.playDialogTitle = this.episodeTitle(record);
        this.isOpenPlayDialog = true;
    }

    public title(record: apid.WatchHistoryRecord): string {
        return record.recorded?.name ?? '(削除された録画)';
    }

    public channelName(record: apid.WatchHistoryRecord): string {
        return record.recorded?.tsChannelName ?? record.recorded?.channelName ?? '';
    }

    public thumbnailPath(record: apid.WatchHistoryRecord): string {
        const thumbnails = record.recorded?.thumbnails;

        return typeof thumbnails === 'undefined' || thumbnails.length === 0
            ? './img/noimg.png'
            : `./api/thumbnails/${thumbnails[0]}`;
    }

    /**
     * 再生位置の進捗 (%)
     */
    public progress(record: apid.WatchHistoryRecord): number {
        if (record.duration <= 0) {
            return record.status === 'watched' ? 100 : 0;
        }

        return Math.min(100, Math.round((record.position / record.duration) * 100));
    }

    public positionText(record: { position: number; duration: number }): string {
        return record.duration <= 0
            ? WatchHistoryView.formatDuration(record.position)
            : `${WatchHistoryView.formatDuration(record.position)} / ${WatchHistoryView.formatDuration(record.duration)}`;
    }

    public formatDate(value: number): string {
        return DateUtil.format(DateUtil.getJaDate(new Date(value)), 'MM/dd(w) hh:mm');
    }

    /**
     * 秒数を h:mm:ss 形式にする
     */
    private static formatDuration(seconds: number): string {
        const total = Math.max(0, Math.floor(seconds));
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = total % 60;
        const mm = h > 0 ? String(m).padStart(2, '0') : String(m);

        return `${h > 0 ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`;
    }

    /**
     * 再生方法 (そのまま再生 / ストリーミング) を選ぶダイアログを開く
     * 録画が削除済み・録画ファイルが消えている場合は開かない
     */
    public play(record: apid.WatchHistoryRecord): void {
        if (record.recorded === null || typeof record.recorded === 'undefined') {
            this.snackbarState.open({ color: 'error', text: 'この録画は削除されています' });

            return;
        }

        const videoFile = record.recorded.videoFiles?.find(video => video.id === record.videoFileId) ?? null;
        if (videoFile === null) {
            // 履歴だけ残って録画ファイルが消えている場合は詳細画面へ逃がす
            void this.$router.push(`/recorded/detail/${record.recordedId}`);

            return;
        }

        this.playDialogVideoFile = videoFile;
        this.playDialogRecordedId = record.recordedId;
        this.playDialogTitle = this.title(record);
        this.isOpenPlayDialog = true;
    }

    /**
     * 視聴履歴を 1 件削除する (録画・録画ファイルは消さない)
     */
    public async deleteHistory(record: apid.WatchHistoryRecord): Promise<void> {
        try {
            await this.videoApiModel.deleteWatchHistory(record.videoFileId);
            this.snackbarState.open({ color: 'success', text: '視聴履歴を削除しました' });
            await this.fetchData();
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: '視聴履歴の削除に失敗しました' });
        }
    }
}

export default toNative(WatchHistoryView);
</script>

<style lang="sass" scoped>
.history-item
    cursor: pointer

.progress
    max-width: 200px
    min-width: 32px
    flex: 1 1 32px

.position-text
    white-space: nowrap

// 話数名・作品名は v-list-item-title の nowrap + ellipsis だと読めないため、2 行まで折り返す
.episode-title
    white-space: normal
    display: -webkit-box
    -webkit-line-clamp: 2
    -webkit-box-orient: vertical
    overflow: hidden

.episode-label,
.episode-channel
    white-space: normal
    overflow-wrap: anywhere
</style>
