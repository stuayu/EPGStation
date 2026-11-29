<template>
    <div class="next-up-panel">
        <div v-if="showCountdown === true && countdownItem !== null" class="countdown pa-3">
            <div class="text-caption countdown-label">次: {{ countdownItem.label }}</div>
            <div class="text-subtitle-2">{{ countdownSeconds }} 秒後に自動再生します</div>
            <v-btn size="small" variant="outlined" class="mt-1" @click="cancelCountdown">キャンセル</v-btn>
        </div>
        <div class="head px-3 pt-3 d-flex align-center justify-space-between">
            <div class="switch">
                <button type="button" class="switch-item" v-bind:class="{ selected: tab === 'latest' }" v-on:click="tab = 'latest'">最新</button>
                <button type="button" class="switch-item" v-bind:class="{ selected: tab === 'series' }" v-on:click="tab = 'series'">シリーズ</button>
            </div>
            <div class="head-actions d-flex align-center">
                <v-btn
                    v-if="tab === 'series'"
                    size="small"
                    variant="text"
                    icon
                    v-bind:aria-label="seriesSortOrder === 'episodeAsc' ? '並び順: 1話順' : '並び順: 最新話順'"
                    v-on:click="toggleSeriesSortOrder"
                >
                    <v-icon>{{ seriesSortOrder === 'episodeAsc' ? 'mdi-sort-numeric-ascending' : 'mdi-sort-numeric-descending' }}</v-icon>
                </v-btn>
                <v-btn v-if="data !== null && data.currentSeriesId !== null" size="small" variant="text" @click="moveSeries">シリーズへ</v-btn>
            </div>
        </div>
        <div class="body" ref="body">
            <div v-show="tab === 'latest'">
                <div v-for="item in data?.latest ?? []" :key="`latest-${item.id}`" class="item" v-on:click="playRecordedItem(item)">
                    <v-img :src="thumbnailPath(item)" width="96" height="54" cover class="thumbnail"></v-img>
                    <div class="detail">
                        <div class="text-body-2 name">{{ item.name }}</div>
                        <div class="text-caption sub">{{ channelName(item) }} · {{ formatDate(item.startAt) }}</div>
                        <div class="status">
                            <span v-if="watchStatusLabel(item) !== null" class="text-caption" v-bind:class="`text-${watchStatusColor(item)}`">{{ watchStatusLabel(item) }}</span>
                            <v-progress-linear v-if="watchProgress(item) !== null" :model-value="watchProgress(item) ?? 0" height="3" class="progress"></v-progress-linear>
                        </div>
                    </div>
                    <v-btn size="small" variant="text" icon aria-label="再生" v-on:click.stop="playRecordedItem(item)">
                        <v-icon>mdi-play</v-icon>
                    </v-btn>
                </div>
                <div ref="latestSentinel" class="load-sentinel">
                    <v-progress-circular v-if="isLoadingMore === true && tab === 'latest'" indeterminate size="20"></v-progress-circular>
                </div>
            </div>
            <div v-show="tab === 'series'" class="series-episodes">
                <div v-if="episodeLoadFailed === true" class="text-body-2 empty pa-3">話数の一覧を取得できませんでした</div>
                <SeriesEpisodeGroup
                    v-for="episode in sortedEpisodes"
                    :key="episodeKey(episode)"
                    :episode="episode"
                    :expanded="isEpisodeExpanded(episode)"
                    compact
                    emitPlay
                    :currentRecordedId="recordedId"
                    :nextRecordedId="seriesNextTarget?.recordedId ?? null"
                    @toggle="toggleEpisode(episode)"
                    @play="playRecording"
                ></SeriesEpisodeGroup>
            </div>
            <div v-if="loading === false && empty === true" class="text-body-2 empty pa-3">候補がありません</div>
        </div>
    </div>
</template>
<script lang="ts">
import container from '@/model/ModelContainer';
import IRecordedApiModel from '@/model/api/recorded/IRecordedApiModel';
import ISeriesApiModel from '@/model/api/series/ISeriesApiModel';
import SeriesEpisodeGroup from '@/components/series/SeriesEpisodeGroup.vue';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import { resolveNextEpisode, sortEpisodeGroups } from '@/util/NextEpisodeResolver';
import { seriesEpisodeGroupKey, toggleEpisodeGroupKey } from '@/util/SeriesEpisodeGroupKey';
import type { NextEpisodeResolution } from '@/util/NextEpisodeResolver';
import WatchStatusUtil from '@/util/WatchStatusUtil';
import { parseRecordedStreamingType } from '@/util/StreamingTypeUtil';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import {
    buildEpisodeCarryRoute,
    describeEpisodeCarryFailure,
    resolveEpisodeCarryVideoId,
    EpisodeCarryRouteLike,
    findBroadcastIdOfRecording,
    findVideoFileTiming,
    readCurrentPlayback,
    resolveEpisodeCarry,
    CurrentPlaybackSnapshot,
} from '@/util/media/EpisodePlaybackCarry';
import type { RecordedStreamingType } from '@/util/StreamingTypeUtil';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../../api';

interface NextUpData {
    currentSeriesId: number | null;
    latest: apid.RecordedItem[];
    hasMoreLatest: boolean;
}

// 再生できる録画 1 件 (最新タブの RecordedItem と話数の録画の両方をこの形で扱う)
interface PlayableRecording {
    recordedId: apid.RecordedId;
    videoFiles: ReadonlyArray<{ id: number; type: string }>;
}

// 連続再生の候補。label はカウントダウン表示用
interface NextUpTarget extends PlayableRecording {
    label: string;
}

@Component({ components: { SeriesEpisodeGroup } })
class NextUpPanel extends Vue {
    @Prop({ required: true }) public recordedId!: apid.RecordedId;
    @Prop({ default: false }) public isHalfWidth!: boolean;
    @Prop({ default: null }) public streamingType!: RecordedStreamingType | null;
    @Prop({ default: null }) public mode!: number | null;
    @Prop({ default: false }) public mediaOnly!: boolean;

    public data: NextUpData | null = null;
    public loading = false;
    public isLoadingMore = false;
    public tab: 'latest' | 'series' = 'latest';

    // シリーズタブ: 話数単位の一覧 (シリーズ全件を取得する)
    public episodes: apid.SeriesEpisodeGroup[] = [];
    public episodeLoadFailed = false;
    // 話数が判明しない録画のときだけ使う従来の放送開始時刻による判定用の一覧
    public legacySeries: apid.RecordedItem[] = [];
    public expandedEpisodeKeys: string[] = [];

    // 無限スクロール用の監視。スクロールイベントを毎フレーム処理しないよう IntersectionObserver を使う
    // (低スペックのスマートフォンでも描画を妨げないため)
    private observer: IntersectionObserver | null = null;

    // 録画が切り替わったときに、古い読み込みの結果で上書きしないための世代番号
    private loadToken = 0;

    // 連続再生 (§4.9) 用の状態
    public showCountdown = false;
    public countdownSeconds = 0;
    public countdownItem: NextUpTarget | null = null;
    private countdownCanceled = false;
    private countdownTimerId: number | null = null;

    private api = container.get<IRecordedApiModel>('IRecordedApiModel');
    private seriesApi = container.get<ISeriesApiModel>('ISeriesApiModel');
    private settingModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private snackbarState = container.get<ISnackbarState>('ISnackbarState');

    private onKeydown(e: KeyboardEvent): void {
        if (e.key !== 'n' && e.key !== 'N') return;
        const target = e.target as HTMLElement | null;
        if (target !== null) {
            const tag = target.tagName.toLowerCase();
            if (tag === 'input' || tag === 'textarea' || target.isContentEditable === true) return;
        }
        const next = this.resolveNextItem();
        if (next !== null) {
            this.cancelCountdown();
            this.play(next);
        }
    }

    get empty(): boolean {
        return (this.data?.latest.length ?? 0) === 0 && this.episodes.length === 0;
    }

    // シリーズタブの並び順 (見た目だけの設定)
    get seriesSortOrder(): 'episodeAsc' | 'episodeDesc' {
        return this.settingModel.tmp.nextUpSeriesSortOrder;
    }

    /**
     * シリーズタブの表示順 (話数不明は末尾)。次話の判定はこの並びに依存しない
     */
    get sortedEpisodes(): apid.SeriesEpisodeGroup[] {
        return sortEpisodeGroups(this.episodes, this.seriesSortOrder);
    }

    /**
     * 現在の録画の話数を基に次の話数を解決する結果
     */
    get episodeResolution(): NextEpisodeResolution {
        return resolveNextEpisode(this.episodes, this.recordedId);
    }

    /**
     * シリーズタブで「次に再生する録画」 (話数単位の最良候補)。話数が判明しないときは従来の判定へ戻す。
     * 連続再生の遷移先と一覧の「次」表示は必ずこの結果を使う (表示と挙動を一致させるため)
     */
    get seriesNextTarget(): NextUpTarget | null {
        return this.resolveSeriesNextTarget();
    }

    @Watch('seriesNextTarget', { immediate: true })
    public onSeriesNextTargetChanged(target: NextUpTarget | null): void {
        this.$emit('nextEpisodeAvailable', target !== null);
    }

    /** OS の次トラック操作から次話へ進む */
    public playNextEpisode(): void {
        const target = this.seriesNextTarget;
        if (target === null) return;
        this.cancelCountdown();
        this.play(target);
    }

    public created(): void {
        // §11: タブ選択をクライアント設定から復元する
        this.tab = this.settingModel.tmp.nextUpPanelTab;
        // §12: 将来のリモコン操作を見据えたキーボードショートカット (N キーで次を再生)
        if (!this.mediaOnly) document.addEventListener('keydown', this.onKeydown);
    }

    public mounted(): void {
        if (!this.mediaOnly) this.setupObserver();
    }

    public beforeUnmount(): void {
        this.$emit('nextEpisodeAvailable', false);
        document.removeEventListener('keydown', this.onKeydown);
        this.clearCountdownTimer();
        this.teardownObserver();
    }

    @Watch('tab')
    public onTabChange(value: 'latest' | 'series'): void {
        this.settingModel.tmp.nextUpPanelTab = value;
        this.settingModel.save();
        this.resetCountdown();
        // 表示中のタブの番兵だけを監視する
        this.$nextTick(() => {
            this.setupObserver();
        });
    }

    @Watch('recordedId', { immediate: true })
    async load(): Promise<void> {
        const token = ++this.loadToken;
        this.loading = true;
        this.resetCountdown();
        this.episodes = [];
        this.episodeLoadFailed = false;
        this.legacySeries = [];
        this.expandedEpisodeKeys = [];
        try {
            const latest = await this.api.getNextUp(this.recordedId, this.isHalfWidth, {
                limit: NextUpPanel.PAGE_SIZE,
                offset: 0,
                target: 'latest',
            });
            if (token !== this.loadToken) return;
            this.data = latest === null ? null : { currentSeriesId: latest.currentSeriesId, latest: latest.latest, hasMoreLatest: latest.hasMoreLatest };

            if (this.data !== null && this.data.currentSeriesId !== null) {
                await this.loadEpisodes(this.data.currentSeriesId, token);
                if (token !== this.loadToken) return;
                // 話数が判明しないときだけ従来の放送開始時刻の判定に使う一覧を取る
                if (this.episodeResolution.kind === 'unknown') {
                    await this.loadLegacySeries(token);
                }
            }
        } finally {
            if (token === this.loadToken) this.loading = false;
        }

        this.$nextTick(() => {
            this.setupObserver();
        });
    }

    /**
     * 表示中のタブの番兵要素だけを IntersectionObserver で監視する (無限スクロールは最新タブのみ)
     * 監視対象は 1 つだけに保ち、続きが無い場合は監視自体を止める
     */
    private setupObserver(): void {
        if (this.mediaOnly) return;
        this.teardownObserver();

        if (typeof IntersectionObserver === 'undefined') {
            return;
        }
        if (this.hasMore(this.tab) === false) {
            return;
        }

        const sentinel = this.$refs.latestSentinel as HTMLElement | undefined;
        const root = this.$refs.body as HTMLElement | undefined;
        if (typeof sentinel === 'undefined' || sentinel === null) {
            return;
        }

        this.observer = new IntersectionObserver(
            entries => {
                if (entries.some(entry => entry.isIntersecting === true) === true) {
                    void this.loadMore();
                }
            },
            {
                root: typeof root === 'undefined' ? null : root,
                // 下端に到達する少し手前で読み始める
                rootMargin: '200px',
            },
        );
        this.observer.observe(sentinel);
    }

    private teardownObserver(): void {
        if (this.observer !== null) {
            this.observer.disconnect();
            this.observer = null;
        }
    }

    /**
     * 指定タブに続きがあるか (続きの読み込みは最新タブだけ。シリーズは話数の全件を読み切る)
     */
    private hasMore(tab: 'latest' | 'series'): boolean {
        if (this.data === null || tab !== 'latest') {
            return false;
        }

        return this.data.hasMoreLatest === true;
    }

    /**
     * 最新タブの続きを 1 ページ分だけ読み込む
     * 追加読み込み中は再入しないので、番兵が何度交差しても多重リクエストにはならない
     */
    private async loadMore(): Promise<void> {
        if (this.isLoadingMore === true || this.loading === true || this.data === null) {
            return;
        }
        if (this.hasMore(this.tab) === false) {
            return;
        }

        const token = this.loadToken;
        const offset = this.data.latest.length;

        this.isLoadingMore = true;
        try {
            const result = await this.api.getNextUp(this.recordedId, this.isHalfWidth, {
                limit: NextUpPanel.PAGE_SIZE,
                offset: offset,
                target: 'latest',
            });
            if (result === null || this.data === null || token !== this.loadToken) {
                return;
            }

            // 既に持っている録画は取り除いてから追記する (境界での重複対策)
            const known = new Set(this.data.latest.map(item => item.id));
            const added = result.latest.filter(item => known.has(item.id) === false);
            this.data.latest.push(...added);
            this.data.hasMoreLatest = result.hasMoreLatest === true && added.length > 0;
        } catch (err) {
            console.error(err);
            // 失敗したら監視を止めて無限リトライを避ける
            if (this.data !== null) {
                this.data.hasMoreLatest = false;
            }
        } finally {
            this.isLoadingMore = false;
            this.$nextTick(() => {
                this.setupObserver();
            });
        }
    }

    /**
     * シリーズ全話数を取得する。話数単位のページングを末尾まで辿る (次話の判定に全体が要るため)
     * 読み込み中に録画が切り替わったら結果を捨てる (token 不一致)
     * @param seriesId: number
     * @param token: number 読み込み世代
     */
    private async loadEpisodes(seriesId: number, token: number): Promise<void> {
        const all: apid.SeriesEpisodeGroup[] = [];
        try {
            let offset = 0;
            let total = 0;
            do {
                const page = await this.seriesApi.getEpisodes(seriesId, offset, NextUpPanel.EPISODE_PAGE_SIZE);
                if (token !== this.loadToken) return;
                total = page.total;
                if (page.episodes.length === 0) break;
                all.push(...page.episodes);
                offset += page.episodes.length;
            } while (offset < total);
            this.episodes = all;
        } catch (err) {
            console.error(err);
            this.episodes = [];
            this.episodeLoadFailed = true;
        }
    }

    /**
     * 話数が判明しないときの従来判定用に、シリーズの録画一覧の先頭ページを取る
     * @param token: number 読み込み世代
     */
    private async loadLegacySeries(token: number): Promise<void> {
        if (this.data === null || this.data.currentSeriesId === null) return;
        try {
            const result = await this.api.getNextUp(this.recordedId, this.isHalfWidth, {
                limit: NextUpPanel.PAGE_SIZE,
                offset: 0,
                target: 'series',
                sortOrder: 'episodeAsc',
            });
            if (token !== this.loadToken) return;
            this.legacySeries = result?.series ?? [];
        } catch (err) {
            console.error(err);
            this.legacySeries = [];
        }
    }

    /**
     * シリーズタブの並び順 (1話順 / 最新話順) を切り替えて設定へ保存する (表示だけ変わり、再取得はしない)
     */
    toggleSeriesSortOrder(): void {
        this.settingModel.tmp.nextUpSeriesSortOrder = this.seriesSortOrder === 'episodeAsc' ? 'episodeDesc' : 'episodeAsc';
        this.settingModel.save();
    }

    /**
     * 話数グループの一意キー (API の episodeGroupKey。話数不明は b:/r: で区別し、話数として扱わない)
     * @param episode 話数グループ
     * @return キー
     */
    episodeKey(episode: apid.SeriesEpisodeGroup): string {
        return seriesEpisodeGroupKey(episode);
    }

    isEpisodeExpanded(episode: apid.SeriesEpisodeGroup): boolean {
        return this.expandedEpisodeKeys.includes(this.episodeKey(episode));
    }

    /**
     * 話数グループの展開を切り替える (他のグループには影響しない)
     * @param episode 話数グループ
     */
    toggleEpisode(episode: apid.SeriesEpisodeGroup): void {
        this.expandedEpisodeKeys = toggleEpisodeGroupKey(this.expandedEpisodeKeys, this.episodeKey(episode));
    }

    moveSeries(): void {
        const seriesId = this.data?.currentSeriesId;
        if (seriesId !== null && typeof seriesId !== 'undefined') void this.$router.push(`/series/${seriesId}`);
    }

    private pickVideo(videoFiles: ReadonlyArray<{ id: number; type: string }>): { id: number; type: string } | null {
        return videoFiles.find(x => x.type === 'encoded') ?? videoFiles[0] ?? null;
    }

    /**
     * 最新タブの録画を再生する
     * @param item: apid.RecordedItem
     */
    playRecordedItem(item: apid.RecordedItem): void {
        this.play({ recordedId: item.id, videoFiles: item.videoFiles ?? [] });
    }

    /**
     * シリーズタブの話数の録画を再生する (配信方式は親画面の設定に従う)
     * @param recording: apid.SeriesEpisodeRecording
     */
    playRecording(recording: apid.SeriesEpisodeRecording): void {
        void this.playSeriesRecording({ recordedId: recording.recordedId, videoFiles: recording.videoFiles });
    }

    play(target: PlayableRecording): void {
        const location = this.resolvePlayLocation(target);
        if (location !== null) void this.$router.push(location);
    }

    /**
     * 再生する録画の遷移先を決める (配信方式・録画の種類から)。不正な配信方式なら null
     * @param target 再生する録画
     * @return EpisodeCarryRouteLike | null
     */
    private resolvePlayLocation(target: PlayableRecording): EpisodeCarryRouteLike | null {
        const video = this.pickVideo(target.videoFiles);
        if (video === null) return `/recorded/detail/${target.recordedId}`;
        if (video.type === 'encoded' && (this.streamingType === null || this.mode === null)) {
            return { path: '/recorded/watch', query: { videoId: String(video.id), recordedId: String(target.recordedId) } };
        }
        if (this.streamingType !== null && this.mode !== null) {
            const streamingType = parseRecordedStreamingType(this.streamingType);
            if (streamingType === null) {
                console.error(`未知の録画配信方式です: ${String(this.streamingType)}`);
                return null;
            }
            return { path: `/recorded/streaming/${video.id}`, query: { recordedId: String(target.recordedId), streamingType: streamingType, mode: String(this.mode) } };
        }
        return `/recorded/detail/${target.recordedId}`;
    }

    /**
     * 話数の別録画を再生する。再生中ならその再生位置を、同じ放送回の別録画へ引き継ぐ (引き継げないときは通知して先頭から)
     * @param target 再生する録画
     */
    private async playSeriesRecording(target: PlayableRecording): Promise<void> {
        const location = this.resolvePlayLocation(target);
        if (location === null) return;
        const snapshot = readCurrentPlayback();
        // 再生中でなければ (話数一覧だけを開いている) 引き継ぐものが無い
        if (snapshot === null || snapshot.position <= 0) {
            void this.$router.push(location);
            return;
        }
        void this.$router.push(await this.resolveCarryLocation(target, location, snapshot));
    }

    /**
     * 引き継ぎを反映した遷移先を求める。引き継げないときは理由を snackbar で出し、元の遷移先 (先頭から) を返す
     * @param target 再生する録画
     * @param location 元の遷移先
     * @param snapshot 再生中の状態
     * @return Promise<EpisodeCarryRouteLike>
     */
    private async resolveCarryLocation(target: PlayableRecording, location: EpisodeCarryRouteLike, snapshot: CurrentPlaybackSnapshot): Promise<EpisodeCarryRouteLike> {
        // 引き継ぎ先の経路が position を読めるか (読めない経路は先頭から再生する)
        if (buildEpisodeCarryRoute(location, 0) === null) {
            this.snackbarState.open({ text: 'この配信方式では再生位置を引き継げないため先頭から再生します' });
            return location;
        }
        const targetVideoId = resolveEpisodeCarryVideoId(location);

        // 録画の開始時刻と長さは録画 API から引く (話数一覧には無い)。取れなくても秒数のまま判定する
        let fromItem: apid.RecordedItem | null = null;
        let toItem: apid.RecordedItem | null = null;
        try {
            fromItem = await this.api.get(this.recordedId, false);
            toItem = await this.api.get(target.recordedId, false);
        } catch {
            // 取得に失敗したら材料不足として扱う (startAt が null なら補正せず秒数のまま)
        }
        const fromTiming = snapshot.videoFileId === null || fromItem === null ? null : findVideoFileTiming(fromItem.videoFiles ?? [], snapshot.videoFileId);
        const toTiming = targetVideoId === null || toItem === null ? null : findVideoFileTiming(toItem.videoFiles ?? [], targetVideoId);

        const result = resolveEpisodeCarry({
            from: {
                broadcastId: findBroadcastIdOfRecording(this.episodes, this.recordedId),
                startAt: fromTiming?.startAt ?? null,
                position: snapshot.position,
            },
            to: {
                broadcastId: findBroadcastIdOfRecording(this.episodes, target.recordedId),
                startAt: toTiming?.startAt ?? null,
                duration: toTiming?.duration ?? 0,
            },
        });
        if (result.carried === false) {
            this.snackbarState.open({ text: describeEpisodeCarryFailure(result.reason) });
            return location;
        }
        return buildEpisodeCarryRoute(location, result.position) ?? location;
    }

    private getWatchStatus(item: apid.RecordedItem): apid.WatchStatus | undefined {
        return item.videoFiles?.find(x => typeof x.watchHistory !== 'undefined')?.watchHistory?.status;
    }

    watchStatusLabel(item: apid.RecordedItem): string | null {
        return WatchStatusUtil.getLabel(this.getWatchStatus(item));
    }

    watchStatusColor(item: apid.RecordedItem): string {
        return WatchStatusUtil.getColor(this.getWatchStatus(item));
    }

    watchProgress(item: apid.RecordedItem): number | null {
        const history = item.videoFiles?.find(x => typeof x.watchHistory !== 'undefined')?.watchHistory;
        if (typeof history === 'undefined' || history.status !== 'watching' || history.duration <= 0) return null;

        return Math.min(100, Math.round((history.position / history.duration) * 100));
    }

    /**
     * サムネイル画像の URL (無い場合は代替画像)
     */
    thumbnailPath(item: apid.RecordedItem): string {
        return typeof item.thumbnails === 'undefined' || item.thumbnails.length === 0 ? './img/noimg.png' : `./api/thumbnails/${item.thumbnails[0]}`;
    }

    /**
     * 放送局名 (TS 解析の局名を優先する)
     */
    channelName(item: apid.RecordedItem): string {
        return item.tsChannelName ?? item.channelName ?? String(item.channelId);
    }

    formatDate(value: number): string {
        return new Date(value).toLocaleString();
    }

    /**
     * 現在のタブ選択で連続再生 (自動遷移) を行うか
     * シリーズタブは話数または従来の候補があれば有効、新着タブは設定でオプトイン (既定 OFF)
     */
    private isAutoPlayEnabled(): boolean {
        if (this.tab === 'series') return this.episodes.length > 0 || this.legacySeries.length > 0;

        return this.settingModel.tmp.isEnableNextUpAutoPlayForLatestTab === true;
    }

    /**
     * 選択中タブから「次に再生する録画」を解決する
     * シリーズタブは話数単位の判定 (seriesNextTarget)、新着タブは未視聴優先、無ければ先頭
     */
    private resolveNextItem(): NextUpTarget | null {
        if (this.tab === 'series') {
            return this.seriesNextTarget;
        }

        const list = this.data?.latest ?? [];
        if (list.length === 0) return null;

        const unwatched = list.find(item => this.getWatchStatus(item) !== 'watched');
        const item = unwatched ?? list[0];

        return { recordedId: item.id, videoFiles: item.videoFiles ?? [], label: item.name };
    }

    /**
     * シリーズタブの次録画を決める
     * - 話数が判明している: 次の話数の最良候補 (NextEpisodeResolver)。次話が無ければ null (同じ話数の別録画は選ばない)
     * - 話数が判明しない: 放送開始時刻で代用し、「現在の録画より後に始まった最も早い録画」を次とみなす (従来の挙動)
     */
    private resolveSeriesNextTarget(): NextUpTarget | null {
        const resolution = this.episodeResolution;
        if (resolution.kind === 'found') {
            const target = resolution.target;
            const title = target.episodeTitle === null || target.episodeTitle === '' ? '' : ` ${target.episodeTitle}`;

            return { recordedId: target.recordedId, videoFiles: target.videoFiles, label: `第${target.episodeNumber}話${title}` };
        }
        if (resolution.kind === 'none') return null;

        return this.resolveLegacySeriesTarget();
    }

    /**
     * 話数が判明しないときの従来の判定 (放送開始時刻)
     */
    private resolveLegacySeriesTarget(): NextUpTarget | null {
        const list = this.legacySeries;
        const current = list.find(item => item.id === this.recordedId);
        const currentStartAt = current?.startAt ?? null;
        if (currentStartAt === null) return null;

        let best: apid.RecordedItem | null = null;
        for (const item of list) {
            if (item.id === this.recordedId) continue;
            if (item.startAt <= currentStartAt) continue;
            if (best === null || item.startAt < best.startAt) best = item;
        }
        if (best === null) return null;

        return { recordedId: best.id, videoFiles: best.videoFiles ?? [], label: best.name };
    }

    /**
     * VideoContainer からの残り再生時間通知 (連続再生のカウントダウン開始判定)
     * @param remainingSeconds: number
     */
    public onVideoRemainingTime(remainingSeconds: number): void {
        if (this.mediaOnly) return;
        if (this.countdownCanceled === true || this.showCountdown === true) return;
        if (this.isAutoPlayEnabled() === false) return;
        if (remainingSeconds > NextUpPanel.COUNTDOWN_TRIGGER_SECONDS) return;

        const next = this.resolveNextItem();
        if (next !== null) this.startCountdown(next);
    }

    /**
     * VideoContainer からの再生終了通知
     * カウントダウンが既に走っている場合はそちらに処理を任せ、
     * 動画が短くカウントダウンが発火しなかった場合のみ即座に次へ遷移する
     */
    public onVideoEnded(): void {
        if (this.mediaOnly) return;
        if (this.showCountdown === true || this.countdownCanceled === true) return;
        if (this.isAutoPlayEnabled() === false) return;

        const next = this.resolveNextItem();
        if (next !== null) this.play(next);
    }

    private startCountdown(next: NextUpTarget): void {
        this.countdownItem = next;
        this.countdownSeconds = NextUpPanel.COUNTDOWN_DURATION_SECONDS;
        this.showCountdown = true;
        this.clearCountdownTimer();
        this.countdownTimerId = window.setInterval(() => {
            this.countdownSeconds -= 1;
            if (this.countdownSeconds <= 0) {
                this.clearCountdownTimer();
                const target = this.countdownItem;
                this.showCountdown = false;
                if (target !== null) this.play(target);
            }
        }, 1000);
    }

    public cancelCountdown(): void {
        this.countdownCanceled = true;
        this.showCountdown = false;
        this.clearCountdownTimer();
    }

    private resetCountdown(): void {
        this.countdownCanceled = false;
        this.showCountdown = false;
        this.countdownItem = null;
        this.clearCountdownTimer();
    }

    private clearCountdownTimer(): void {
        if (this.countdownTimerId !== null) {
            window.clearInterval(this.countdownTimerId);
            this.countdownTimerId = null;
        }
    }
}

namespace NextUpPanel {
    export const COUNTDOWN_TRIGGER_SECONDS = 8;
    export const COUNTDOWN_DURATION_SECONDS = 8;
    // 最新タブの 1 回の読み込み件数。DOM を一度に増やしすぎないよう小さめに取る
    export const PAGE_SIZE = 20;
    // シリーズの話数を取得する 1 ページの件数 (サーバの上限は 100)
    export const EPISODE_PAGE_SIZE = 100;
}

export default toNative(NextUpPanel);
</script>
<style lang="sass" scoped>
// 視聴画面の右パネル内に置かれる前提のレイアウト・配色 (番組情報タブに合わせる)
.next-up-panel
    display: flex
    flex-direction: column
    width: 100%
    height: 100%
    min-height: 0
    color: var(--watch-fg)

    .countdown,
    .head
        flex-shrink: 0

    .countdown
        background: rgba(var(--v-theme-primary), 0.16)

    .countdown-label
        overflow-wrap: anywhere

    .switch
        display: flex
        gap: 4px

    .switch-item
        padding: 4px 10px
        border-radius: 14px
        font-size: 0.75rem
        color: var(--watch-fg-dim)
        background: var(--watch-surface-chip)
        cursor: pointer

        &:hover
            color: var(--watch-fg)

        &.selected
            color: rgb(var(--v-theme-primary))
            background: rgba(var(--v-theme-primary), 0.16)

    // 右側のアイコン・テキストボタン群 (並び順切り替え・シリーズへ)。
    // 数を増やすとタイトルバーと同じ理由で狭い端末で崩れるため 2 個までに留めている
    .head-actions
        flex: 0 0 auto
        gap: 2px

    .body
        flex: 1 1 auto
        min-height: 0
        overflow-y: auto
        overflow-x: hidden
        padding: 4px 0

    // シリーズの話数一覧。狭い端末でも横にはみ出さないよう幅を親に合わせる
    .series-episodes
        min-width: 0
        padding: 0 12px

    .item
        display: flex
        align-items: center
        gap: 10px
        padding: 8px 12px
        cursor: pointer

        &:hover
            background: var(--watch-surface-hover)

    .thumbnail
        flex: 0 0 auto
        border-radius: 4px

    .detail
        flex: 1 1 auto
        min-width: 0

    .name
        display: -webkit-box
        -webkit-line-clamp: 2
        -webkit-box-orient: vertical
        overflow: hidden
        overflow-wrap: anywhere

    .sub
        color: var(--watch-fg-dim)
        white-space: nowrap
        overflow: hidden
        text-overflow: ellipsis

    .status
        display: flex
        align-items: center
        gap: 6px

    .progress
        max-width: 80px

    .empty
        color: var(--watch-fg-dim)

// 無限スクロールの番兵。高さを持たせて rootMargin と合わせて先読みさせる
.load-sentinel
    display: flex
    align-items: center
    justify-content: center
    height: 32px
</style>
