<template>
    <v-main>
        <TitleBar title="録画詳細">
            <template v-slot:menu>
                <RecordedDetailMoreButton
                    v-if="recorded !== null"
                    :recordedItem="recorded.recordedItem"
                    v-on:download="downloadVideo"
                    v-on:downloadPlayList="downloadPlayList"
                    v-on:uploaded="onUploadedVideoFile"
                ></RecordedDetailMoreButton>
            </template>
        </TitleBar>
        <v-container>
            <transition name="page">
                <div v-if="recorded !== null" ref="appContent" class="app-content mx-auto">
                    <div class="detail-layout">
                        <div class="detail-main">
                            <div class="content-0 mx-auto">
                                <div class="thumbnail">
                                    <v-img
                                        aspect-ratio="1.7778"
                                        cover
                                        width="100%"
                                        max-height="400"
                                        :src="recorded.display.topThumbnailPath"
                                        v-on:error="onThumbnailError"
                                        :eager="true"
                                    ></v-img>
                                    <RecordedQualityOverlay class="quality-overlay" :recordedItem="recorded.recordedItem"></RecordedQualityOverlay>
                                </div>
                                <div class="content-description">
                                    <div class="title font-weight-bold">
                                        {{ recorded.display.name }}
                                    </div>
                                    <div class="text-subtitle-1 my-1 d-flex align-center channel-line">
                                        <v-img
                                            v-if="typeof recorded.display.logoSrc !== 'undefined'"
                                            :src="recorded.display.logoSrc"
                                            v-on:error="onLogoError"
                                            class="channel-logo mr-1 flex-grow-0"
                                            height="20"
                                            width="36"
                                        ></v-img>
                                        <span>{{ recorded.display.channelName }}</span>
                                    </div>
                                    <div
                                        v-if="typeof recorded.display.genreItems !== 'undefined' || typeof recorded.display.tags !== 'undefined'"
                                        class="d-flex flex-wrap ga-1 my-1"
                                    >
                                        <v-chip v-for="genre in recorded.display.genreItems" :key="genre" size="small" variant="tonal" color="primary">
                                            {{ genre }}
                                        </v-chip>
                                        <v-chip v-for="tag in recorded.display.tags" :key="tag.id" size="small" variant="flat" :color="tag.color">
                                            {{ tag.name }}
                                        </v-chip>
                                    </div>
                                    <!-- 1 行目: EPG 上の放送時間 / 2 行目: 実際に録画された時間 (実測メタデータがある場合のみ) -->
                                    <div class="text-subtitle-2 font-weight-light">
                                        {{ recorded.display.epgTimeText }}
                                    </div>
                                    <div v-if="typeof recorded.display.recordedTimeText !== 'undefined'" class="text-subtitle-2 font-weight-light text-medium-emphasis">
                                        録画 {{ recorded.display.recordedTimeText }}
                                    </div>
                                    <v-card v-if="recorded.recordedItem.recordAllServices === true" class="mt-3 pa-3" variant="tonal">
                                        <div class="text-subtitle-2 font-weight-medium">全サービス録画</div>
                                        <div class="text-body-2 text-medium-emphasis mb-2">再生・エンコードの既定サービス: {{ recorded.recordedItem.recordedServiceId ?? '未設定' }}</div>
                                        <v-progress-linear v-if="serviceListLoading" indeterminate class="mb-2"></v-progress-linear>
                                        <v-alert v-else-if="serviceListError" type="warning" density="compact" variant="tonal" class="mb-2">サービス一覧を取得できませんでした</v-alert>
                                        <template v-else-if="recordedServices.length > 0">
                                            <v-select v-model="selectedServiceId" :items="recordedServiceItems" label="切り出すサービス" density="compact" hide-details class="mb-2"></v-select>
                                            <v-btn class="mr-2 mb-1" variant="tonal" :disabled="selectedServiceId === null || selectedServiceId === recorded.recordedItem.recordedServiceId" :loading="selectingService" v-on:click="selectServiceForPlayback">
                                                <v-icon start>mdi-play-box-multiple</v-icon>再生・エンコードの既定にする
                                            </v-btn>
                                            <v-btn color="primary" :loading="splittingService" :disabled="selectedServiceId === null" v-on:click="splitSelectedService">
                                                <v-icon start>mdi-content-cut</v-icon>別の録画として切り出す
                                            </v-btn>
                                        </template>
                                        <div v-else class="text-body-2">切り出せる映像・音声サービスがありません</div>
                                    </v-card>
                                    <v-alert
                                        v-if="recorded.recordedItem.recordingStatus === 'partial' || recorded.recordedItem.recordingStatus === 'failed'"
                                        class="mt-2"
                                        :color="recorded.recordedItem.recordingStatus === 'partial' ? 'warning' : 'error'"
                                        variant="tonal"
                                    >
                                        録画結果: {{ recorded.display.recordingStatusLabel }}
                                        <span v-if="recorded.recordedItem.recordingStatus === 'partial'">
                                            / 受信断 {{ transportGaps.length }} 回・計 {{ formattedGapDuration }}
                                        </span>
                                        <div v-if="recorded.recordedItem.endReason" class="text-body-2">終了理由: {{ reasonLabel(recorded.recordedItem.endReason) }}</div>
                                        <div v-if="recorded.recordedItem.endReason === 'storage-segmented'" class="text-body-2">
                                            元TSは分割前の部分です。検証済み派生ファイルがある場合は選択して再生してください。欠落・字幕・データ放送は復元されません。
                                        </div>
                                    </v-alert>
                                    <div class="text-body-2 mt-2 font-weight-light drop" v-bind:class="{ droped: recorded.display.hasDrop === true }" v-on:click="showDropLog">
                                        {{ recorded.display.drop }}
                                    </div>
                                    <div class="button-wrap mt-2 d-flex flex-wrap">
                                        <div class="d-flex flex-wrap">
                                            <!-- iOS のネイティブプレイヤーは変換 HLS の 1 種類だけなので、選ぶ余地のあるボタンは出さず「再生」1 つにする -->
                                            <v-btn
                                                v-if="playButtonLayout === 'single' && primaryVideoFile !== null"
                                                color="primary"
                                                class="ma-1"
                                                data-testid="play-primary"
                                                v-on:click="playPrimary"
                                            >
                                                <v-icon start>mdi-play</v-icon>
                                                再生
                                            </v-btn>
                                            <RecordedDetailPlayButton
                                                v-if="playButtonLayout === 'multiple' && typeof recorded.display.videoFiles !== 'undefined'"
                                                title="play"
                                                button="mdi-play"
                                                :videoFiles="recorded.display.videoFiles"
                                                v-on:play="play"
                                            ></RecordedDetailPlayButton>
                                            <RecordedDetailPlayButton
                                                v-if="playButtonLayout === 'multiple' && typeof recorded.display.canStremingVideoFiles !== 'undefined'"
                                                title="streaming"
                                                button="mdi-play-circle"
                                                :videoFiles="recorded.display.canStremingVideoFiles"
                                                v-on:play="streaming"
                                            ></RecordedDetailPlayButton>
                                        </div>
                                        <div class="d-flex flex-wrap">
                                            <RecordedDetailEncodeButton
                                                :recordedItem="recorded.recordedItem"
                                                :videoFiles="recorded.display.videoFiles"
                                            ></RecordedDetailEncodeButton>
                                            <RecordedDetailStopEncodeButton :recordedItem="recorded.recordedItem" v-on:stopEncode="stopEncode"></RecordedDetailStopEncodeButton>
                                        </div>
                                        <RecordedDetailKodiButton :recordedItem="recorded.recordedItem" :videoFiles="recorded.display.videoFiles"></RecordedDetailKodiButton>
                                        <RecordedDownloadShareDialog :recorded-item="recorded.recordedItem"></RecordedDownloadShareDialog>
                                        <OfflineVideoDownloadDialog
                                            :recordedItem="recorded.recordedItem"
                                            :videoFiles="recorded.display.videoFiles ?? []"
                                            :channelName="recorded.display.channelName"
                                            :displayName="recorded.display.name"
                                        ></OfflineVideoDownloadDialog>
                                        <OfflineDownloadBadge
                                            v-if="recorded.recordedItem.videoFiles?.[0] !== undefined"
                                            :videoId="recorded.recordedItem.videoFiles[0].id"
                                            :videoIds="offlineVideoIds"
                                            :showPlay="true"
                                            :large="true"
                                            v-on:play="playOffline"
                                        ></OfflineDownloadBadge>
                                    </div>
                                </div>
                            </div>
                            <div class="content-1 mt-6">
                                <v-expansion-panels v-if="recordingSessions.length > 0" class="mb-4" variant="accordion">
                                    <v-expansion-panel title="録画セッション / 接続試行">
                                        <v-expansion-panel-text>
                                            <div v-for="session in recordingSessions" :key="session.id" class="mb-4">
                                                <div class="text-subtitle-2">セッション {{ session.id }} · {{ session.resultStatus ?? session.state }}</div>
                                                <v-table density="compact" class="attempt-table">
                                                    <thead>
                                                        <tr>
                                                            <th>試行</th>
                                                            <th>開始</th>
                                                            <th>初回データ</th>
                                                            <th>終了</th>
                                                            <th>理由</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        <tr v-for="attempt in session.attempts" :key="attempt.id">
                                                            <td>{{ attempt.attemptNo }}</td>
                                                            <td>{{ formatTimestamp(attempt.requestedAt) }}</td>
                                                            <td>{{ formatTimestamp(attempt.firstDataAt) }}</td>
                                                            <td>{{ formatTimestamp(attempt.endedAt) }}</td>
                                                            <td>{{ reasonLabel(attempt.closeReason || attempt.errorCode) }}</td>
                                                        </tr>
                                                    </tbody>
                                                </v-table>
                                            </div>
                                        </v-expansion-panel-text>
                                    </v-expansion-panel>
                                </v-expansion-panels>
                                <div class="text-body-2 description">
                                    {{ recorded.display.description }}
                                </div>
                                <div class="mt-2 text-body-2 extended">
                                    <template v-for="(segment, index) in extendedSegments" :key="index">
                                        <a v-if="segment.kind === 'link'" :href="segment.href" target="_blank" rel="noopener noreferrer">{{ segment.text }}</a>
                                        <template v-else>{{ segment.text }}</template>
                                    </template>
                                </div>
                            </div>
                        </div>
                        <div class="detail-side">
                            <RecordedDetailSeries :recordedId="recorded.recordedItem.id"></RecordedDetailSeries>
                        </div>
                    </div>
                    <RecordedDetailSelectStreamDialog></RecordedDetailSelectStreamDialog>
                    <DropLogDialog v-model:isOpen="isOpenDropLogDialog"></DropLogDialog>
                </div>
            </transition>
        </v-container>
    </v-main>
</template>

<script lang="ts">
import DropLogDialog from '@/components/dropLog/DropLogDialog.vue';
import RecordedDetailEncodeButton from '@/components/recorded/detail/RecordedDetailEncodeButton.vue';
import RecordedDetailKodiButton from '@/components/recorded/detail/RecordedDetailKodiButton.vue';
import RecordedDetailMoreButton from '@/components/recorded/detail/RecordedDetailMoreButton.vue';
import RecordedDetailPlayButton from '@/components/recorded/detail/RecordedDetailPlayButton.vue';
import RecordedDetailSelectStreamDialog from '@/components/recorded/detail/RecordedDetailSelectStreamDialog.vue';
import RecordedDetailSeries from '@/components/recorded/detail/RecordedDetailSeries.vue';
import RecordedDetailStopEncodeButton from '@/components/recorded/detail/RecordedDetailStopEncodeButton.vue';
import OfflineVideoDownloadDialog from '@/components/recorded/detail/OfflineVideoDownloadDialog.vue';
import RecordedDownloadShareDialog from '@/components/recorded/detail/RecordedDownloadShareDialog.vue';
import OfflineDownloadBadge from '@/components/recorded/OfflineDownloadBadge.vue';
import RecordedQualityOverlay from '@/components/recorded/RecordedQualityOverlay.vue';
import type { OfflineVideoRecord } from '@/services/OfflineVideoStorage';
import { getOfflineVideoKey } from '../../../src/util/OfflineUxUtil';
import TitleBar from '@/components/titleBar/TitleBar.vue';
import container from '@/model/ModelContainer';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import IDropLogDialogState from '@/model/state/dropLog/IDropLogDialogState';
import IScrollPositionState from '@/model/state/IScrollPositionState';
import IRecordedDetailSelectStreamState from '@/model/state/recorded/detail/IRecordedDetailSelectStreamState';
import { RecordedDisplayData } from '@/model/state/recorded/IRecordedUtil';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { ISettingStorageModel, ISettingValue } from '@/model/storage/setting/ISettingStorageModel';
import Util from '@/util/Util';
import RecordingReasonUtil from '@/util/RecordingReasonUtil';
import { linkifyText, LinkifySegment } from '@/util/LinkifyTextUtil';
import { parsePositiveIdParam } from '@/util/RecordedWatchIdUtil';
import { isNativeApp } from '@/platform/nativeApp';
import { pickPrimaryVideoFile, readNativePlayerSettings, resolveDirectPlaybackRoute, resolveRecordedPlayButtonLayout } from '@/platform/nativePlayerSettingsUtils';
import { getNativeOs } from '@/platform/NativePlayer';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';
import type IRepositoryModel from '@/model/api/IRepositoryModel';
import * as apid from '../../../api';
import IRecordedDetailState from '../model/state/recorded/detail/IRecordedDetailState';

@Component({
    components: {
        TitleBar,
        RecordedDetailPlayButton,
        RecordedDetailEncodeButton,
        RecordedDetailStopEncodeButton,
        RecordedDetailMoreButton,
        RecordedDetailSelectStreamDialog,
        RecordedDetailKodiButton,
        RecordedDetailSeries,
        DropLogDialog,
        OfflineVideoDownloadDialog,
        RecordedDownloadShareDialog,
        OfflineDownloadBadge,
        RecordedQualityOverlay,
    },
})
class RecordedDetail extends Vue {
    private repository: IRepositoryModel = container.get<IRepositoryModel>('IRepositoryModel');
    public recordedServices: apid.RecordedService[] = [];
    public selectedServiceId: number | null = null;
    public serviceListLoading = false;
    public serviceListError = false;
    public splittingService = false;
    public selectingService = false;

    public get recordedServiceItems(): Array<{ title: string; value: number }> {
        return this.recordedServices.map(service => ({
            title: `${service.name || `サービス ${service.serviceId}`} · ${service.kind === 'video' ? `${service.video?.width ?? 0}×${service.video?.height ?? 0}` : service.kind === 'oneseg' ? 'ワンセグ' : '音声のみ'}${service.programName ? ` · ${service.programName}` : ''}`,
            value: service.serviceId,
        }));
    }

    private async loadRecordedServices(recordedId: number): Promise<void> {
        this.recordedServices = [];
        this.selectedServiceId = null;
        this.serviceListError = false;
        this.serviceListLoading = false;
        try {
            if (this.recordedDetailState.getRecorded?.()?.recordedItem.recordAllServices !== true) return;
            this.serviceListLoading = true;
            const { data } = await this.repository.get(`/recorded/${recordedId}/services`);
            const result = data as apid.RecordedServiceList;
            if (recordedId !== this.currentRecordedRouteId()) return;
            this.recordedServices = result.services;
            this.selectedServiceId = result.defaultServiceId ?? result.services[0]?.serviceId ?? null;
        } catch (err) {
            if (recordedId === this.currentRecordedRouteId()) this.serviceListError = true;
            console.error(err);
        } finally {
            if (recordedId === this.currentRecordedRouteId()) this.serviceListLoading = false;
        }
    }

    public async splitSelectedService(): Promise<void> {
        const recordedId = this.currentRecordedRouteId();
        const serviceId = this.selectedServiceId;
        if (!Number.isSafeInteger(recordedId) || recordedId < 1 || serviceId === null) return;
        this.splittingService = true;
        try {
            const { data } = await this.repository.post(`/recorded/${recordedId}/services/${serviceId}/split`);
            const result = data as { recordedId: number };
            await Util.move(this.$router, { path: `/recorded/${result.recordedId}` });
        } catch (err) {
            this.snackbarState.open({ color: 'error', text: 'サービスの切り出しに失敗しました' });
            console.error(err);
        } finally {
            this.splittingService = false;
        }
    }

    public async selectServiceForPlayback(): Promise<void> {
        const recordedId = this.currentRecordedRouteId();
        const serviceId = this.selectedServiceId;
        if (!Number.isSafeInteger(recordedId) || recordedId < 1 || serviceId === null) return;
        this.selectingService = true;
        try {
            await this.repository.put(`/recorded/${recordedId}/services/default`, { serviceId });
            await this.fetchData(recordedId);
            this.snackbarState.open({ color: 'success', text: '再生・エンコードの既定サービスを更新しました' });
        } catch (err) {
            this.snackbarState.open({ color: 'error', text: '既定サービスの更新に失敗しました' });
            console.error(err);
        } finally {
            this.selectingService = false;
        }
    }
    public onThumbnailError(_source: string | undefined): void {
        if (this.recorded !== null) {
            this.recorded.display.topThumbnailPath = './img/noimg.png';
        }
    }

    // ロゴ画像の取得に失敗した場合は局名だけの表示にフォールバックする
    public onLogoError(_source: string | undefined): void {
        if (this.recorded !== null) {
            this.recorded.display.logoSrc = undefined;
        }
    }

    public isOpenDropLogDialog = false;

    public recordedDetailState: IRecordedDetailState = container.get<IRecordedDetailState>('IRecordedDetailState');
    private routeRequestGeneration = 0;
    private dropLogState: IDropLogDialogState = container.get<IDropLogDialogState>('IDropLogDialogState');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private settingValue: ISettingValue | null = null;
    private scrollState: IScrollPositionState = container.get<IScrollPositionState>('IScrollPositionState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    // socket.io の通知はメソッドで受ける (クラスフィールドのコールバックだと this が Vue インスタンスにならず、画面へ反映されない)
    public async onUpdateStatus(): Promise<void> {
        const generation = this.routeRequestGeneration;
        const recordedId = this.currentRecordedRouteId();
        try {
            await this.fetchData(recordedId);
        } catch (error) {
            if (this.isCurrentRouteRequest(generation, recordedId)) console.error(error);
        }
    }
    public streamSelectDialogState: IRecordedDetailSelectStreamState = container.get<IRecordedDetailSelectStreamState>('IRecordedDetailSelectStreamState');

    get recorded(): RecordedDisplayData | null {
        return this.recordedDetailState.getRecorded();
    }

    /** 番組詳細の本文を URL 付きの区間へ分ける。HTML は組み立てず、テンプレートの {{ }} でエスケープして描画する */
    get extendedSegments(): LinkifySegment[] {
        return linkifyText(this.recorded?.display.extended ?? '');
    }

    get offlineVideoIds(): number[] {
        return (this.recorded?.recordedItem.videoFiles ?? []).map(video => video.id);
    }

    get recordingSessions(): apid.RecordingSessionItem[] {
        return this.recordedDetailState.getRecordingSessions();
    }
    get transportGaps(): apid.RecordingTransportGap[] {
        return RecordingReasonUtil.getTransportGaps(this.recordingSessions.flatMap(session => session.attempts));
    }
    get formattedGapDuration(): string {
        const seconds = Math.round(RecordingReasonUtil.getGapDurationSeconds(this.transportGaps));
        return `${Math.floor(seconds / 60)}分${seconds % 60}秒`;
    }
    public reasonLabel(reason: string): string {
        return RecordingReasonUtil.getReasonLabel(reason);
    }
    public formatTimestamp(value: number | undefined): string {
        return value === undefined ? '—' : new Date(value).toLocaleString('ja-JP');
    }

    public playOffline(video: OfflineVideoRecord): void {
        void Util.move(this.$router, { path: `/offline-videos/${encodeURIComponent(getOfflineVideoKey(video))}/watch`, query: { from: 'recorded-detail' } });
    }

    public created(): void {
        this.settingValue = this.setting.getSavedValue();

        // socket.io イベント
        this.socketIoModel.onUpdateState(this.onUpdateStatus);
    }

    public beforeUnmount(): void {
        this.routeRequestGeneration++;
        this.recordedDetailState.clearData();
        this.dropLogState.setName('');
        // socket.io イベント
        this.socketIoModel.offUpdateState(this.onUpdateStatus);
    }

    public async showDropLog(): Promise<void> {
        const recorded = this.recordedDetailState.getRecorded();
        if (recorded === null || typeof recorded.recordedItem.dropLogFile === 'undefined') {
            return;
        }

        const generation = this.routeRequestGeneration;
        const recordedId = recorded.recordedItem.id;
        this.dropLogState.setName(recorded.display.name);
        try {
            await this.dropLogState.fetchData(recorded.recordedItem.dropLogFile.id);
            if (!this.isCurrentRouteRequest(generation, recordedId)) return;
            if (this.recordedDetailState.getRecorded()?.recordedItem.id !== recordedId) return;
            this.isOpenDropLogDialog = true;
        } catch (err) {
            if (!this.isCurrentRouteRequest(generation, recordedId)) return;
            this.snackbarState.open({
                color: 'error',
                text: 'ログファイル取得に失敗しました',
            });
        }
    }

    /**
     * 録画を再生する。行き先は resolveDirectPlaybackRoute で決める。
     * ネイティブアプリの internal (アプリ内の視聴画面) は location.href へ進まず、既存の録画視聴ルートへ移る。
     * 外部 URL へ渡すのは外部設定のときと通常 Web ブラウザの従来経路だけ。
     * @param video: apid.VideoFile 再生する録画ファイル
     */
    public play(video: apid.VideoFile): void {
        const recordedId = parsePositiveIdParam(this.$route.params.id);
        const videoId = typeof video === 'object' && video !== null ? parsePositiveIdParam(video.id) : null;
        if (recordedId === null || videoId === null || this.recordedDetailState.getRecorded() === null) {
            this.snackbarState.open({ color: 'error', text: '再生できる録画ファイルが見つかりません' });

            return;
        }

        // 外部へ渡す URL は従来どおり (URL スキーム > 直接 URL の順。無ければ再生リスト)
        const externalUrl = this.recordedDetailState.getVideoURL(video) ?? this.recordedDetailState.getVideoPlayListURL(video);
        const route = resolveDirectPlaybackRoute({ isNativeApp: isNativeApp(), settings: readNativePlayerSettings(), externalUrl });
        const watchOnWeb = video.type === 'encoded' && this.setting.getSavedValue().isPreferredPlayingOnWeb === true;

        if (route === 'native' || route === 'dplayer-internal' || (route === 'web-legacy' && watchOnWeb)) {
            Util.move(this.$router, {
                path: '/recorded/watch',
                query: {
                    videoId: videoId.toString(10),
                    recordedId: recordedId.toString(10),
                },
            });

            return;
        }

        location.href = externalUrl;
    }

    /** 再生ボタンの並べ方。iOS のネイティブプレイヤー有効なら「再生」1 つ、それ以外は従来どおり複数 */
    public get playButtonLayout(): 'single' | 'multiple' {
        return resolveRecordedPlayButtonLayout({ isNativeApp: isNativeApp(), settings: readNativePlayerSettings(), os: getNativeOs() });
    }

    /** 「再生」1 つのときに再生する録画ファイル (エンコード済み優先) */
    public get primaryVideoFile(): apid.VideoFile | null {
        return pickPrimaryVideoFile(this.recordedDetailState.getRecorded()?.display.videoFiles);
    }

    /** 「再生」1 つを押した。再生の行き先は従来の play と同じ (外部アプリ設定も反映する) */
    public playPrimary(): void {
        const video = this.primaryVideoFile;
        if (video === null) {
            this.snackbarState.open({ color: 'error', text: '再生できる録画ファイルが見つかりません' });

            return;
        }
        this.play(video);
    }

    public streaming(video: apid.VideoFile): void {
        this.streamSelectDialogState.open(video, parseInt(Util.getRouteString(this.$route.params.id) ?? '', 10));
    }

    public downloadVideo(video: apid.VideoFile): void {
        const url = this.recordedDetailState.getVideoDownloadURL(video);

        location.href = url !== null ? url : this.recordedDetailState.getVideoDownloadRawURL(video);
    }

    public downloadPlayList(video: apid.VideoFile): void {
        location.href = this.recordedDetailState.getVideoPlayListURL(video);
    }

    public async stopEncode(): Promise<void> {
        const generation = this.routeRequestGeneration;
        const recordedId = this.currentRecordedRouteId();
        try {
            await this.recordedDetailState.stopEncode();
            if (!this.isCurrentRouteRequest(generation, recordedId)) return;
            this.snackbarState.open({
                color: 'success',
                text: 'エンコード停止',
            });
        } catch (err) {
            if (!this.isCurrentRouteRequest(generation, recordedId)) return;
            this.snackbarState.open({
                color: 'error',
                text: 'エンコード停止に失敗',
            });
        }
    }

    @Watch('$route', { immediate: true, deep: true })
    public onUrlChange(): void {
        const generation = ++this.routeRequestGeneration;
        const recordedId = this.currentRecordedRouteId();
        this.recordedDetailState.clearData();
        this.dropLogState.setName('');
        this.isOpenDropLogDialog = false;
        this.$nextTick(async () => {
            if (!this.isCurrentRouteRequest(generation, recordedId)) return;
            try {
                await this.fetchData(recordedId);
                // サービス一覧は本体の表示を待たせない (失敗はカード内に出す)
                void this.loadRecordedServices(recordedId);
            } catch (err) {
                if (!this.isCurrentRouteRequest(generation, recordedId)) return;
                this.snackbarState.open({
                    color: 'error',
                    text: '録画データ取得に失敗',
                });
                console.error(err);
            }

            // データ取得完了を通知
            if (!this.isCurrentRouteRequest(generation, recordedId)) return;
            await this.scrollState.emitDoneGetData();
        });
    }

    /**
     * データ取得
     */
    /**
     * ビデオファイルを追加したら一覧へ反映する
     */
    public async onUploadedVideoFile(): Promise<void> {
        const generation = this.routeRequestGeneration;
        const recordedId = this.currentRecordedRouteId();
        try {
            await this.fetchData(recordedId);
        } catch (error) {
            if (this.isCurrentRouteRequest(generation, recordedId)) console.error(error);
        }
    }

    private currentRecordedRouteId(): number {
        return parseInt(Util.getRouteString(this.$route.params.id) ?? '', 10);
    }

    private isCurrentRouteRequest(generation: number, recordedId: number): boolean {
        return generation === this.routeRequestGeneration && recordedId === this.currentRecordedRouteId();
    }

    private async fetchData(recordedId: number): Promise<void> {
        await this.recordedDetailState.fetchData(recordedId, this.settingValue === null ? true : this.settingValue.isHalfWidthDisplayed);
    }
}

export default toNative(RecordedDetail);
</script>

<style lang="sass" scoped>
$switch-display-width: 800px
// この幅以上でシリーズ情報を右サイドバー表示に切り替える
$sidebar-switch-width: 1100px
$sidebar-width: 320px

.app-content
    width: 100%

// 狭いビューポートでは 1 カラムとし、シリーズ情報を本文より上部に表示する
.detail-layout
    display: flex
    flex-direction: column
    gap: 24px

.detail-main
    min-width: 0

.detail-side
    order: -1
    min-width: 0

.thumbnail
    position: relative
    margin-top: auto
    margin-bottom: auto
    min-width: 100px
    max-height: 240px
    overflow: hidden

    .quality-overlay
        position: absolute
        top: 0
        right: 0
        z-index: 1


.content-description
    margin-top: 8px

.channel-logo
    border-radius: 2px
    flex-shrink: 0

.drop
    cursor: pointer
.droped
    display: inline-block
    color: red
    background-color: pink
    font-weight: bold !important

.description, .extended
    white-space: pre-wrap
    // 長い URL などの途中でも折り返す (320px で 4px はみ出していた)
    overflow-wrap: anywhere

// 広いビューポートでは 2 カラムにし、シリーズ情報を右サイドバー (追従表示) にする
@media screen and (min-width: $sidebar-switch-width)
    .detail-layout
        flex-direction: row
        align-items: flex-start

    .detail-main
        flex: 1 1 auto

    .detail-side
        order: 0
        flex: 0 0 $sidebar-width
        width: $sidebar-width
        position: sticky
        top: 80px
        align-self: flex-start

@media screen and (min-width: $switch-display-width)
    .content-0
        display: flex

    .thumbnail
        min-width: 400px
        width: 400px
        max-height: auto

    .content-description
        margin-top: auto
        margin-bottom: auto
        margin-left: 6px
</style>
