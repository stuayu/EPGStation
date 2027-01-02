<template>
    <WatchLayout ref="watchLayout" v-bind:panelTitle="channelName">
        <template v-slot:topBar>
            <WatchTopBar
                v-bind:logoSrc="logoSrc"
                v-bind:channelName="channelName"
                v-bind:programName="displayInfo === null ? '' : displayInfo.name"
                v-bind:timeText="displayInfo === null ? '' : displayInfo.shortTime"
                v-bind:showClock="true"
            ></WatchTopBar>
        </template>
        <VideoContainer
            :programName="displayInfo === null ? '' : displayInfo.name"
            :channelName="channelName"
            :artworkSrc="logoSrc"
            v-if="videoParam !== null && isVideoSuspended === false"
            v-bind:key="videoKey"
            ref="videoContainer"
            v-bind:videoParam="videoParam"
            v-bind:dataBroadcastingAvailable="isFeatureEnabledDataBroadcasting"
            v-bind:dataBroadcastingEnabled="isEnabledDataBroadcasting"
            v-on:canplay="onVideoCanplay"
            v-on:dataBroadcastingToggle="onDataBroadcastingToggle"
            v-on:jikkyoComment="onJikkyoComment"
            v-on:screenshotRequest="onScreenshotRequest"
            v-on:playbackContainerSwitch="onPlaybackContainerSwitch"
        ></VideoContainer>
        <div v-else-if="videoParam !== null" class="background-audio-placeholder" role="status">
            <v-icon size="40">mdi-music-note</v-icon>
            <p>{{ backgroundAudioPlaceholderText }}</p>
        </div>
        <v-alert v-if="streamingErrorMessage !== null" class="streaming-error" type="error" variant="tonal" role="alert">
            {{ streamingErrorMessage }}
        </v-alert>
        <DataBroadcastingRemote
            v-if="isEnabledDataBroadcasting === true"
            v-bind:isUsingNumericKey="isDataBroadcastingUsingNumericKey"
            v-bind:isLoading="isDataBroadcastingLoading"
            v-on:key="onDataBroadcastingKey"
        ></DataBroadcastingRemote>
        <div class="channel-switch">
            <v-btn icon variant="text" title="前のチャンネル" v-on:click="switchChannel(-1)">
                <v-icon>mdi-chevron-up</v-icon>
            </v-btn>
            <v-btn icon variant="text" title="次のチャンネル" v-on:click="switchChannel(1)">
                <v-icon>mdi-chevron-down</v-icon>
            </v-btn>
        </div>
        <!-- 番組の詳細 (録画予約) ダイアログ。視聴画面では画面を移る操作を出さない (移ると再生が止まる) -->
        <ProgramDialog v-bind:allowNavigation="false"></ProgramDialog>
        <template v-slot:panel>
            <WatchSidePanel ref="watchSidePanel" v-bind:tabs="panelTabs">
                <template v-slot:program>
                    <WatchPanelProgram v-bind:info="displayInfo">
                        <template v-slot:actions>
                            <WatchRecordProgramAction
                                v-if="watchParam !== null && displayInfo !== null"
                                v-bind:channelId="watchParam.channel"
                                v-bind:startAt="displayInfo.startAt ?? null"
                                v-bind:refreshKey="infoRefreshCount"
                            ></WatchRecordProgramAction>
                        </template>
                    </WatchPanelProgram>
                </template>
                <template v-slot:channel>
                    <WatchPanelChannels v-bind:currentChannelId="watchParam === null ? null : watchParam.channel" v-on:select="moveChannel"></WatchPanelChannels>
                </template>
                <template v-slot:comment>
                    <WatchPanelComments v-bind:comments="jikkyoComments"></WatchPanelComments>
                </template>
                <template v-slot:sns>
                    <SnsPostPanel ref="snsPostPanel" v-bind:programInfo="displayInfo" v-bind:isLive="true"></SnsPostPanel>
                </template>
            </WatchSidePanel>
        </template>
    </WatchLayout>
</template>

<script lang="ts">
import DataBroadcastingRemote from '@/components/dataBroadcasting/DataBroadcastingRemote.vue';
import WatchLayout from '@/components/watch/WatchLayout.vue';
import WatchPanelChannels from '@/components/watch/WatchPanelChannels.vue';
import WatchPanelComments from '@/components/watch/WatchPanelComments.vue';
import ProgramDialog from '@/components/guide/ProgramDialog.vue';
import WatchPanelProgram from '@/components/watch/WatchPanelProgram.vue';
import WatchRecordProgramAction from '@/components/watch/WatchRecordProgramAction.vue';
import WatchSidePanel from '@/components/watch/WatchSidePanel.vue';
import WatchTopBar from '@/components/watch/WatchTopBar.vue';
import SnsPostPanel from '@/components/watch/sns/SnsPostPanel.vue';
import VideoContainer from '@/components/video/VideoContainer.vue';
import type { PlaybackContainerSwitchRequest, ScreenshotRequest } from '@/components/video/BaseVideo';
import { BaseVideoParam, LiveHLSParam, LiveMpegTsVideoParam, NormalVideoParam } from '@/components/video/ViedoParam';
import container from '@/model/ModelContainer';
import IChannelModel from '@/model/channels/IChannelModel';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import { ISettingStorageModel, WatchSidePanelTab } from '@/model/storage/setting/ISettingStorageModel';
import { shouldClaimSnsCapture } from '../../../src/util/SnsCaptureUtil';
import IScrollPositionState from '@/model/state/IScrollPositionState';
import IOnAirState from '@/model/state/onair/IOnAirState';
import IWatchOnAirInfoState, { DsiplayWatchInfo } from '@/model/state/onair/watch/IWatchOnAirInfoState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import DataBroadcastingManager from '@/util/DataBroadcastingManager';
import { isFeatureEnabled } from '@/util/FeatureFlags';
import { JikkyoComment } from '@/util/JikkyoCommentClient';
import JikkyoUtil from '@/util/JikkyoUtil';
import Util from '@/util/Util';
import { getChannelLogoSrc } from '@/util/ChannelLogoUtil';
import { AribKeyCode } from 'web-bml';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';
import { markRaw } from 'vue';
import type { RouteLocationNormalized as Route, NavigationGuardNext } from 'vue-router';
import { parseStreamingType, StreamingType } from '@/util/StreamingTypeUtil';
import StreamQualityUtil from '@/util/StreamQualityUtil';
import { isWatchModeInRange, parseWatchRouteInteger } from '@/util/WatchRouteParamUtil';
import backgroundAudioSession from '@/platform/BackgroundAudioSession';
import { buildAudioPath } from '@/platform/backgroundAudioUtils';
import { BACKGROUND_AUDIO_PLACEHOLDER_TEXT, nextVideoSuspended } from '@/platform/backgroundAudioVideoUtils';
import { getSelectedAudioTrack, onAudioTrackSelected, publishAudioTrack, setResumePaused } from '@/components/video/native/NativeResumeIntent';
import * as apid from '../../../api';

interface WatchParam {
    type: StreamingType;
    channel: apid.ChannelId;
    mode: number;
}

@Component({
    components: {
        WatchLayout,
        WatchTopBar,
        WatchSidePanel,
        WatchPanelProgram,
        WatchRecordProgramAction,
        ProgramDialog,
        WatchPanelChannels,
        WatchPanelComments,
        VideoContainer,
        DataBroadcastingRemote,
        SnsPostPanel,
    },
})
class WatchOnAir extends Vue {
    public videoParam: BaseVideoParam | null = null;
    public streamingErrorMessage: string | null = null;

    private channelModel: IChannelModel = container.get<IChannelModel>('IChannelModel');
    private scrollState: IScrollPositionState = container.get<IScrollPositionState>('IScrollPositionState');
    private serverConfigModel: IServerConfigModel = container.get<IServerConfigModel>('IServerConfigModel');
    private settingStorageModel: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');

    public watchParam: WatchParam | null = null;

    /**
     * 映像を作り直すためのカウンタ (videoKey に含める)。
     * ネイティブアプリがバックグラウンド音声から前面へ戻ったときに増やす
     */
    public videoReloadCount: number = 0;
    private stopResumeVideoListener: (() => void) | null = null;
    private stopAudioOnlyListener: (() => void) | null = null;
    private stopAudioTrackListener: (() => void) | null = null;
    // ルートが変わるたびに増やす。前の視聴の非同期結果を捨てるために使う
    private routeGeneration = 0;

    /**
     * ネイティブが背景音声へ切り替えて映像ストリームを止めているか。
     * true の間は VideoContainer を破棄して、接続・プレイヤーを解放しておく
     */
    public isVideoSuspended: boolean = false;
    private pausedBeforeBackground: boolean = false;

    /** 映像の代わりに出す案内文 */
    public backgroundAudioPlaceholderText: string = BACKGROUND_AUDIO_PLACEHOLDER_TEXT;

    /**
     * 上部バー・右パネルに出す視聴中番組の情報
     */
    public displayInfo: DsiplayWatchInfo | null = null;

    /** 番組情報を取り直した回数。録画予約の状態を取り直すきっかけに使う */
    public infoRefreshCount: number = 0;

    /**
     * 右パネルのタブ構成 (SNS 投稿パネルは設定で無効化されていれば出さない)
     */
    get panelTabs(): WatchSidePanelTab[] {
        const tabs: WatchSidePanelTab[] = ['program', 'channel', 'comment'];
        if (this.settingStorageModel.tmp.isEnableSnsPanel === true) {
            tabs.push('sns');
        }

        return tabs;
    }

    /** DPlayer のキャプチャ要求を SNS 投稿パネルへ渡す。 */
    public onScreenshotRequest(request: ScreenshotRequest): void {
        const layout = this.$refs.watchLayout as { isPanelOpen?: boolean } | undefined;
        const sidePanel = this.$refs.watchSidePanel as { selectedTab?: string } | undefined;
        if (shouldClaimSnsCapture(layout?.isPanelOpen === true, sidePanel?.selectedTab ?? '')) {
            (this.$refs.snsPostPanel as InstanceType<typeof SnsPostPanel> | undefined)?.onScreenshotRequest(request);
        }
    }

    /** DPlayer の設定メニューからライブ配信方式を切り替える。 */
    public onPlaybackContainerSwitch(request: PlaybackContainerSwitchRequest): void {
        if (this.watchParam === null || this.videoParam === null || !['hls', 'm2tsll', 'original'].includes(request.container)) return;

        this.watchParam = { ...this.watchParam, type: request.container, mode: request.mode };
        const jikkyoChannelId = this.videoParam.jikkyoChannelId;
        if (request.container === 'hls') {
            this.videoParam = {
                type: 'LiveHLS',
                channelId: this.watchParam.channel,
                mode: request.mode,
                jikkyoChannelId,
            };
        } else {
            this.videoParam = {
                type: 'LiveMpegTs',
                src:
                    request.container === 'original'
                        ? `${window.location.origin}${Util.getSubDirectory()}/api/streams/live/${this.watchParam.channel}/original`
                        : `${window.location.origin}${Util.getSubDirectory()}/api/streams/live/${this.watchParam.channel}/m2tsll?mode=${request.mode}`,
                channelId: this.watchParam.channel,
                mode: request.mode,
                directMpeg2: request.container === 'original',
                jikkyoChannelId,
            };
        }
    }

    /**
     * VideoContainer の再生成キー
     * 各 video コンポーネントは mounted 時にしか DPlayer を作らないため、
     * 視聴対象 (配信種別・放送局・エンコード設定) が変わったら VideoContainer ごと
     * 作り直さないと映像が切り替わらない
     */
    get videoKey(): string {
        return this.watchParam === null ? 'none' : `${this.watchParam.type}-${this.watchParam.channel}-${this.watchParam.mode}-${this.videoReloadCount}`;
    }

    /**
     * 右パネルに並べる実況コメント (古いものから順に保持する)
     */
    public jikkyoComments: JikkyoComment[] = [];

    // 保持するコメントの上限 (超えた分は古いものから捨てる)
    private static readonly JIKKYO_COMMENT_LIMIT = 500;

    private infoState: IWatchOnAirInfoState = container.get<IWatchOnAirInfoState>('IWatchOnAirInfoState');
    private onAirState: IOnAirState = container.get<IOnAirState>('IOnAirState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    private infoUpdateTimer: ReturnType<typeof setTimeout> | null = null;

    /**
     * 視聴中の放送局名
     */
    get channelName(): string {
        if (this.displayInfo !== null) {
            return this.displayInfo.channelName;
        }

        if (this.watchParam === null) {
            return '';
        }

        return this.channelModel.findChannel(this.watchParam.channel, true)?.name ?? '';
    }

    /**
     * 視聴中の放送局のロゴ URL (ロゴを持たない放送局では img の読み込みに失敗するため、表示側で握りつぶす)
     */
    get logoSrc(): string | null {
        return this.watchParam === null ? null : getChannelLogoSrc(this.watchParam.channel);
    }

    // データ放送 (BML) 機能本体。Vue のリアクティブ監視に含めると内部の JS-Interpreter が壊れるため、
    // プレーンなフィールド (非 reactive) として保持する
    private dataBroadcastingManager: DataBroadcastingManager | null = null;
    public isDataBroadcastingUsingNumericKey: boolean = false;
    public isDataBroadcastingLoading: boolean = false;

    /** featureFlags.dataBroadcasting が有効か (DPlayer 操作ボタンの表示可否)。 */
    get isFeatureEnabledDataBroadcasting(): boolean {
        return isFeatureEnabled(this.serverConfigModel.getConfig(), 'dataBroadcasting');
    }

    /**
     * データ放送機能を実際に使うか (機能フラグが有効 かつ DPlayer 操作ボタンで ON にしている)
     */
    get isEnabledDataBroadcasting(): boolean {
        return this.isFeatureEnabledDataBroadcasting === true && this.settingStorageModel.tmp.isEnableDataBroadcasting === true;
    }

    public onDataBroadcastingToggle(): void {
        this.settingStorageModel.tmp.isEnableDataBroadcasting = !this.settingStorageModel.tmp.isEnableDataBroadcasting;
        this.settingStorageModel.save();
        void this.setupDataBroadcasting();
    }

    /**
     * VideoContainer から DPlayer が再生可能になったことを通知されたら、データ放送機能を (再) セットアップする
     */
    public onVideoCanplay(): void {
        void this.setupDataBroadcasting();
    }

    /**
     * データ放送機能を作り直す (一度破棄してから、必要であれば新しい DPlayer インスタンスで作り直す)
     */
    private async setupDataBroadcasting(): Promise<void> {
        await this.teardownDataBroadcasting();

        if (this.isEnabledDataBroadcasting === false) {
            return;
        }

        const videoContainer = this.$refs.videoContainer as InstanceType<typeof VideoContainer> | undefined;
        const context = videoContainer?.getDataBroadcastingContext();
        if (typeof context === 'undefined' || context === null) {
            return;
        }

        // markRaw() が必須: vue-facing-decorator のクラスプロパティは Vue のリアクティブ監視の対象になり、
        // 内部に BMLBrowser (JS-Interpreter を持つ) を保持するこのインスタンスがリアクティブ化されると壊れる
        this.dataBroadcastingManager = markRaw(
            new DataBroadcastingManager(context.dp, context.param, {
                onUsedKeyListChanged: isUsing => {
                    this.isDataBroadcastingUsingNumericKey = isUsing;
                },
                onLoadingChanged: loading => {
                    this.isDataBroadcastingLoading = loading;
                },
            }),
        );
        await this.dataBroadcastingManager.init();
    }

    private async teardownDataBroadcasting(): Promise<void> {
        this.isDataBroadcastingUsingNumericKey = false;
        this.isDataBroadcastingLoading = false;

        if (this.dataBroadcastingManager === null) {
            return;
        }
        const manager = this.dataBroadcastingManager;
        this.dataBroadcastingManager = null;
        await manager.destroy().catch(err => console.error(err));
    }

    public onDataBroadcastingKey(keyCode: AribKeyCode): void {
        this.dataBroadcastingManager?.sendKey(keyCode);
    }

    /**
     * 全体の状態更新通知。番組情報を取り直す
     */
    public async onUpdateStatus(): Promise<void> {
        await this.updateProgramInfo();
    }

    /**
     * EIT[p/f] の更新通知。視聴中の放送局のときだけ番組情報を取り直す
     * @param payload: { channelIds: number[] }
     */
    public onUpdateOnAirProgram(payload: { channelIds: number[] }): void {
        if (Array.isArray(payload?.channelIds) === false || this.watchParam === null) {
            return;
        }
        if (payload.channelIds.includes(this.watchParam.channel) === false) {
            return;
        }

        void this.updateProgramInfo();
    }

    /**
     * 番組情報の更新通知。視聴中の放送局が含まれるときだけ番組情報を取り直す。
     * EIT[p/f] の窓の外で確定した延長・繰り上げもここで拾う
     * @param payload: { channelIds: number[]; startAt: number | null; endAt: number | null }
     */
    public onUpdateProgram(payload: { channelIds: number[]; startAt: number | null; endAt: number | null }): void {
        if (this.watchParam === null) {
            return;
        }
        // 放送局が特定できない通知 (番組の削除のみ) は判断できないので取り直す
        if (Array.isArray(payload?.channelIds) === true && payload.channelIds.length > 0 && payload.channelIds.includes(this.watchParam.channel) === false) {
            return;
        }

        void this.updateProgramInfo();
    }

    public created(): void {
        // socket.io イベント
        // クラスフィールドのコールバックを挟まず、メソッドをそのまま渡す。
        // フィールド経由だと this が Vue インスタンスにならず、
        // watchParam などのデータが初期値のままになる (画面も更新されない)
        this.socketIoModel.onUpdateState(this.onUpdateStatus);
        this.socketIoModel.onUpdateOnAirProgram(this.onUpdateOnAirProgram);
        this.socketIoModel.onUpdateProgram(this.onUpdateProgram);
        this.stopAudioOnlyListener = backgroundAudioSession.onAudioOnlyStarted(this.onAudioOnlyStarted);
        this.stopResumeVideoListener = backgroundAudioSession.onResumeVideo(this.onResumeVideo);
        this.stopAudioTrackListener = onAudioTrackSelected(() => this.registerBackgroundAudio());
    }

    /**
     * ネイティブアプリがバックグラウンド音声へ切り替わったとき、映像の表示を止める。
     * VideoContainer を v-if で外して接続・プレイヤー・タイマーを解放し、データ放送も破棄する
     */
    public onAudioOnlyStarted(): void {
        this.pausedBeforeBackground = (this.$refs.videoContainer as { isPausedByUser?: () => boolean } | undefined)?.isPausedByUser?.() === true;
        this.isVideoSuspended = nextVideoSuspended(this.isVideoSuspended, 'audioOnlyStarted');
        void this.teardownDataBroadcasting();
    }

    /**
     * ネイティブアプリがバックグラウンド音声から前面へ戻ったとき、映像のストリームを作り直す。
     * 切替時にゲートウェイが映像接続を切っているため、VideoContainer ごと再生成して接続し直す
     */
    public onResumeVideo(event?: { positionSec?: number; paused?: boolean }): void {
        setResumePaused(event?.paused === true || this.pausedBeforeBackground);
        this.pausedBeforeBackground = false;
        this.isVideoSuspended = nextVideoSuspended(this.isVideoSuspended, 'resumeVideo');
        if (this.videoParam === null) {
            return;
        }
        this.videoReloadCount++;
    }

    /**
     * 再生中の内容をバックグラウンド音声のためにネイティブへ登録する (Web では何もしない)
     */
    private registerBackgroundAudio(): void {
        if (this.watchParam === null || this.videoParam === null) {
            return;
        }
        backgroundAudioSession.setContext({
            kind: 'live',
            audioPath: buildAudioPath('live', this.watchParam.channel, getSelectedAudioTrack(), 128),
            title: this.displayInfo === null ? this.channelName : this.displayInfo.name,
            subtitle: this.channelName,
        });
    }

    public beforeUnmount(): void {
        this.routeGeneration++;
        this.stopAudioTrackListener?.();
        this.stopAudioTrackListener = null;
        void this.teardownDataBroadcasting();
        backgroundAudioSession.clear();
        this.stopResumeVideoListener?.();
        this.stopResumeVideoListener = null;
        this.stopAudioOnlyListener?.();
        this.stopAudioOnlyListener = null;

        // socket.io イベント
        this.socketIoModel.offUpdateState(this.onUpdateStatus);
        this.socketIoModel.offUpdateOnAirProgram(this.onUpdateOnAirProgram);
        this.socketIoModel.offUpdateProgram(this.onUpdateProgram);

        if (this.infoUpdateTimer !== null) {
            clearTimeout(this.infoUpdateTimer);
            this.infoUpdateTimer = null;
        }
    }

    /**
     * 映像に流れた実況コメントを右パネル用に貯める
     * @param comment: JikkyoComment
     */
    public onJikkyoComment(comment: JikkyoComment): void {
        this.jikkyoComments.push(comment);

        if (this.jikkyoComments.length > WatchOnAir.JIKKYO_COMMENT_LIMIT) {
            this.jikkyoComments.splice(0, this.jikkyoComments.length - WatchOnAir.JIKKYO_COMMENT_LIMIT);
        }
    }

    /**
     * 視聴する放送局を切り替える (配信種別・エンコード設定は今の視聴と同じものを引き継ぐ)
     * @param channelId: apid.ChannelId
     */
    public async moveChannel(channelId: apid.ChannelId): Promise<void> {
        if (this.watchParam === null || this.watchParam.channel === channelId) {
            return;
        }

        await Util.move(this.$router, {
            path: '/onair/watch',
            query: {
                type: this.watchParam.type,
                channel: channelId.toString(10),
                mode: this.watchParam.mode.toString(10),
            },
        }).catch(err => {
            console.error(err);
            this.snackbarState.open({
                color: 'error',
                text: 'チャンネルの切り替えに失敗',
            });
        });
    }

    /**
     * 放送中の放送局一覧を基準に、前後のチャンネルへ移動する
     * @param direction: number -1: 前, 1: 次
     */
    public async switchChannel(direction: number): Promise<void> {
        if (this.watchParam === null) {
            return;
        }

        const schedules = this.onAirState.getSchedules();
        if (schedules.length === 0) {
            return;
        }

        const currentIndex = schedules.findIndex(s => {
            return s.display.channelId === this.watchParam?.channel;
        });

        // 一覧に無い放送局を視聴している場合は先頭から始める
        const nextIndex = currentIndex === -1 ? 0 : (currentIndex + direction + schedules.length) % schedules.length;

        await this.moveChannel(schedules[nextIndex].display.channelId);
    }

    /**
     * 視聴中番組の情報を取得し直し、番組終了時刻に合わせて次の更新を予約する
     */
    private async updateProgramInfo(): Promise<void> {
        if (this.watchParam === null) {
            return;
        }

        await this.infoState.update(this.watchParam.channel, this.watchParam.mode).catch(err => {
            this.snackbarState.open({
                color: 'error',
                text: 'ストリーム情報取得に失敗',
            });
            console.error(err);
        });

        this.displayInfo = this.infoState.getInfo();
        this.infoRefreshCount++;
        this.registerBackgroundAudio();

        if (this.infoUpdateTimer !== null) {
            clearTimeout(this.infoUpdateTimer);
        }
        this.infoUpdateTimer = setTimeout(() => {
            void this.updateProgramInfo();
        }, this.infoState.getUpdateTime());
    }

    @Watch('$route', { immediate: true, deep: true })
    public onUrlChange(): void {
        // チャンネル切り替え等で video が作り直されるため、先にデータ放送を破棄しておく
        // (再セットアップは新しい video の canplay を待って onVideoCanplay で行う)
        void this.teardownDataBroadcasting();
        const routeGeneration = ++this.routeGeneration;
        publishAudioTrack(null);

        // 番組情報・コメントはチャンネル切り替えのたびに取り直す
        this.infoState.clear();
        this.displayInfo = null;
        this.jikkyoComments = [];
        // 古い映像を残さない (視聴対象が無い URL へ遷移した場合にそのまま再生され続けるのを防ぐ)
        this.videoParam = null;
        this.streamingErrorMessage = null;

        // 視聴パラメータセット
        const streamTypeQuery = typeof this.$route.query.type === 'string' ? this.$route.query.type : null;
        const streamType = parseStreamingType(streamTypeQuery);
        const channel = parseWatchRouteInteger(this.$route.query.channel, 1);
        const mode = parseWatchRouteInteger(this.$route.query.mode, 0);
        this.watchParam =
            streamType === null || channel === null || mode === null
                ? null
                : {
                      type: streamType,
                      channel: channel,
                      mode: mode,
                  };

        this.$nextTick(async () => {
            if (streamTypeQuery !== null && streamType === null) {
                this.showStreamingError(`この配信方式には対応していません。ページを再読み込みして、対応する配信方式を選び直してください。(指定: ${streamTypeQuery})`);
            } else if (streamType === null || channel === null || mode === null) {
                this.showStreamingError('ライブ視聴パラメータが不正です。ページを再読み込みして、番組表から選び直してください。');
            } else if (isWatchModeInRange(mode, StreamQualityUtil.getLiveModeNames(streamType)) === false) {
                this.showStreamingError(`選択した画質設定 (mode=${mode}) は利用できません。ページを再読み込みして、画質を選び直してください。`);
            } else if (this.watchParam !== null) {
                // ニコニコ実況の実況チャンネル ID (jk1 など) を解決する
                const jikkyoChannelId = await this.findJikkyoChannelId(this.watchParam.channel);
                // 待っている間に別の放送局へ移っていたら、古い局の実況 ID を入れない
                if (routeGeneration !== this.routeGeneration || this.watchParam === null) return;

                if (this.watchParam.type === 'hls') {
                    (this.videoParam as LiveHLSParam) = {
                        type: 'LiveHLS',
                        channelId: this.watchParam.channel,
                        mode: this.watchParam.mode,
                        jikkyoChannelId: jikkyoChannelId,
                    };
                } else if (this.watchParam.type === 'm2tsll') {
                    (this.videoParam as LiveMpegTsVideoParam) = {
                        type: 'LiveMpegTs',
                        src: `${window.location.origin}${Util.getSubDirectory()}/api/streams/live/${this.watchParam.channel}/m2tsll?mode=${this.watchParam.mode}`,
                        channelId: this.watchParam.channel,
                        mode: this.watchParam.mode,
                        jikkyoChannelId: jikkyoChannelId,
                    };
                } else if (this.watchParam.type === 'original') {
                    (this.videoParam as LiveMpegTsVideoParam) = {
                        type: 'LiveMpegTs',
                        src: `${window.location.origin}${Util.getSubDirectory()}/api/streams/live/${this.watchParam.channel}/original`,
                        channelId: this.watchParam.channel,
                        mode: 0,
                        directMpeg2: true,
                        jikkyoChannelId: jikkyoChannelId,
                    };
                } else {
                    (this.videoParam as NormalVideoParam) = {
                        type: 'Normal',
                        isLive: true,
                        src: `./api/streams/live/${this.watchParam.channel}/${this.watchParam.type}?mode=${this.watchParam.mode}`,
                        jikkyoChannelId: jikkyoChannelId,
                    };
                }
                // 上部バー・右パネル用の番組情報を取得する
                await this.updateProgramInfo();
            }

            // データ取得完了を通知
            await this.scrollState.emitDoneGetData();
        });
    }

    /**
     * URL の配信パラメータ異常を画面と Snackbar へ表示する。
     * ルート変更時に AppContent が Snackbar を閉じるため、通知はルート監視完了後に表示する。
     * @param message: string
     */
    private showStreamingError(message: string): void {
        this.streamingErrorMessage = message;
        window.setTimeout(() => {
            this.snackbarState.open({ color: 'error', text: message, timeout: 10000 });
        }, 0);
    }

    /**
     * 視聴チャンネルからニコニコ実況の実況チャンネル ID を解決する
     * @param channelId: apid.ChannelId
     * @return Promise<string | undefined> 解決できなかった場合は undefined
     */
    private async findJikkyoChannelId(channelId: apid.ChannelId): Promise<string | undefined> {
        try {
            let channel = this.channelModel.findChannel(channelId, true);
            if (channel === null) {
                await this.channelModel.fetchChannels();
                channel = this.channelModel.findChannel(channelId, true);
            }

            if (channel === null) {
                return undefined;
            }

            const jikkyoChannelId = JikkyoUtil.findJikkyoChannelId(channel);

            return jikkyoChannelId === null ? undefined : jikkyoChannelId;
        } catch (err) {
            console.error(err);

            return undefined;
        }
    }

    /**
     * ページ離脱時に呼ばれる。ダウンロードも投稿もしていない SNS キャプチャが残っている場合は確認する
     */
    public handleBeforeRouteLeave(to: Route, from: Route, next: NavigationGuardNext): void {
        const hasUnsavedCaptures = (this.$refs.snsPostPanel as InstanceType<typeof SnsPostPanel> | undefined)?.hasUnsavedCaptures() ?? false;
        if (hasUnsavedCaptures === true && window.confirm('ダウンロードも投稿もしていない SNS キャプチャがあります。画面を離れると失われますがよろしいですか？') === false) {
            next(false);

            return;
        }
        next();
    }
}

export default Object.assign(toNative(WatchOnAir), {
    beforeRouteLeave(this: WatchOnAir, to: Route, from: Route, next: NavigationGuardNext): void {
        this.handleBeforeRouteLeave(to, from, next);
    },
});
</script>

<style lang="sass" scoped>
// 映像の右端に重ねるチャンネル切り替えボタン
.channel-switch
    position: absolute
    top: 50%
    right: 8px
    z-index: 2
    display: flex
    flex-direction: column
    gap: 8px
    transform: translateY(-50%)
    opacity: 0.6
    transition: opacity 0.2s

    &:hover
        opacity: 1

    .v-btn
        background: rgba(0, 0, 0, 0.5)
        color: #fff

// バックグラウンド音声再生中に映像の代わりに出す枠 (映像と同じ 16:9 の大きさを保つ)
.background-audio-placeholder
    width: 100%
    max-width: calc((100vh - 64px) * 16 / 9)
    aspect-ratio: 16 / 9
    display: flex
    flex-direction: column
    align-items: center
    justify-content: center
    gap: 8px
    padding: 16px
    background: #000
    color: #fff
    text-align: center

.streaming-error
    width: 100%
    min-height: 180px
    margin: 0
    display: flex
    align-items: center
    justify-content: center
    text-align: left
</style>
