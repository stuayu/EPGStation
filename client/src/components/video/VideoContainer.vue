<template>
    <div class="video-container" ref="container">
        <div
            class="video-content"
            v-bind:class="{ 'is-ipad': isiPad === true, 'is-seek-locked': isExternalDlnaPlayback === true }"
            v-bind:title="isExternalDlnaPlayback === true ? seekLockedTitle : undefined"
        >
            <div v-if="isLoading === true" class="loading">
                <v-progress-circular :size="50" color="primary" indeterminate></v-progress-circular>
            </div>
            <div class="video-wrap">
                <NormalVideo
                    v-if="(videoParam.type == 'Normal' || videoParam.type == 'ExternalDlna') && nativeRecordedWanted === false && nativeExternalSource === null"
                    ref="video"
                    v-bind:programName="programName"
                    v-model:videoSrc="videoParam.src"
                    v-bind:videoFileId="videoParam.videoFileId ?? null"
                    v-bind:isLive="videoParam.type === 'Normal' && videoParam.isLive === true"
                    v-bind:playbackType="externalDlnaPlaybackType"
                    v-bind:externalHls="externalDlnaHls"
                    v-bind:externalMenu="externalPlaybackMenu"
                    v-on:externalMenuSelect="(index: number) => $emit('externalPlaybackSelect', index)"
                    v-bind:jikkyoChannelId="videoParam.jikkyoChannelId"
                    v-bind:jikkyoStartAt="videoParam.jikkyoStartAt"
                    v-bind:jikkyoEndAt="videoParam.jikkyoEndAt"
                    v-on:waiting="onWaiting"
                    v-on:play="onPlayerPlay"
                    v-on:loadeddata="onLoadeddata"
                    v-on:canplay="onCanplay"
                    v-on:jikkyoComment="onJikkyoComment"
                    v-on:jikkyoError="onJikkyoError"
                    v-on:timeupdate="onTimeupdate"
                    v-on:pause="onPause"
                    v-on:ended="onEnded"
                    v-on:error="onVideoError"
                    v-on:playbackTransition="onPlaybackTransition"
                    v-on:screenshotRequest="onScreenshotRequest"
                    v-on:playbackBackendReady="onLiveBackendReady"
                ></NormalVideo>
                <OfflineHLSVideo
                    v-if="videoParam.type == 'OfflineHLS'"
                    ref="video"
                    v-bind:programName="programName"
                    v-bind:captureOfflineInfo="captureOfflineInfo"
                    v-bind:videoSrc="videoParam.src"
                    v-bind:durationSeconds="videoParam.durationSeconds"
                    v-bind:offlineChapters="videoParam.chapters"
                    v-bind:offlineDataBroadcastingVideoFileId="videoParam.offlineDataBroadcastingVideoFileId"
                    v-bind:offlineDataBroadcastingFileSize="videoParam.offlineDataBroadcastingFileSize"
                    v-bind:offlineDataBroadcastingChunkSize="videoParam.offlineDataBroadcastingChunkSize"
                    v-bind:offlineDataBroadcastingStartAt="videoParam.offlineDataBroadcastingStartAt"
                    v-bind:jikkyoChannelId="videoParam.jikkyoChannelId"
                    v-bind:jikkyoStartAt="videoParam.jikkyoStartAt"
                    v-bind:jikkyoEndAt="videoParam.jikkyoEndAt"
                    v-on:waiting="onWaiting"
                    v-on:play="onPlayerPlay"
                    v-on:loadeddata="onLoadeddata"
                    v-on:canplay="onCanplay"
                    v-on:timeupdate="onTimeupdate"
                    v-on:pause="onPause"
                    v-on:ended="onEnded"
                    v-on:jikkyoComment="onJikkyoComment"
                    v-on:jikkyoError="onJikkyoError"
                    v-on:error="onVideoError"
                    v-on:playbackTransition="onPlaybackTransition"
                    v-on:screenshotRequest="onScreenshotRequest"
                ></OfflineHLSVideo>
                <OfflineMpeg2Video
                    v-if="videoParam.type == 'OfflineOriginalMpeg2'"
                    ref="video"
                    v-bind:programName="programName"
                    v-bind:captureOfflineInfo="captureOfflineInfo"
                    v-bind:videoSrc="videoParam.src"
                    v-bind:durationSeconds="videoParam.durationSeconds"
                    v-bind:offlineChapters="videoParam.chapters"
                    v-bind:offlineDataBroadcastingVideoFileId="videoParam.offlineDataBroadcastingVideoFileId"
                    v-bind:offlineDataBroadcastingFileSize="videoParam.offlineDataBroadcastingFileSize"
                    v-bind:offlineDataBroadcastingChunkSize="videoParam.offlineDataBroadcastingChunkSize"
                    v-bind:offlineDataBroadcastingStartAt="videoParam.offlineDataBroadcastingStartAt"
                    v-bind:jikkyoChannelId="videoParam.jikkyoChannelId"
                    v-bind:jikkyoStartAt="videoParam.jikkyoStartAt"
                    v-bind:jikkyoEndAt="videoParam.jikkyoEndAt"
                    v-on:waiting="onWaiting"
                    v-on:play="onPlayerPlay"
                    v-on:loadeddata="onLoadeddata"
                    v-on:canplay="onCanplay"
                    v-on:timeupdate="onTimeupdate"
                    v-on:pause="onPause"
                    v-on:jikkyoComment="onJikkyoComment"
                    v-on:jikkyoError="onJikkyoError"
                    v-on:error="onVideoError"
                    v-on:playbackTransition="onPlaybackTransition"
                    v-on:screenshotRequest="onScreenshotRequest"
                ></OfflineMpeg2Video>
                <OfflineHevcVideo
                    v-if="videoParam.type == 'OfflineOriginalHevc'"
                    ref="video"
                    v-bind:programName="programName"
                    v-bind:captureOfflineInfo="captureOfflineInfo"
                    v-bind:videoSrc="videoParam.src"
                    v-bind:durationSeconds="videoParam.durationSeconds"
                    v-bind:offlineOriginalFileSize="videoParam.offlineOriginalFileSize"
                    v-bind:playPosition="videoParam.playPosition"
                    v-bind:offlineChapters="videoParam.chapters"
                    v-bind:offlineAudioTracks="videoParam.offlineAudioTracks"
                    v-bind:offlineDataBroadcastingVideoFileId="videoParam.offlineDataBroadcastingVideoFileId"
                    v-bind:offlineDataBroadcastingFileSize="videoParam.offlineDataBroadcastingFileSize"
                    v-bind:offlineDataBroadcastingChunkSize="videoParam.offlineDataBroadcastingChunkSize"
                    v-bind:offlineDataBroadcastingStartAt="videoParam.offlineDataBroadcastingStartAt"
                    v-bind:jikkyoChannelId="videoParam.jikkyoChannelId"
                    v-bind:jikkyoStartAt="videoParam.jikkyoStartAt"
                    v-bind:jikkyoEndAt="videoParam.jikkyoEndAt"
                    v-on:waiting="onWaiting"
                    v-on:play="onPlayerPlay"
                    v-on:loadeddata="onLoadeddata"
                    v-on:canplay="onCanplay"
                    v-on:timeupdate="onTimeupdate"
                    v-on:pause="onPause"
                    v-on:ended="onEnded"
                    v-on:jikkyoComment="onJikkyoComment"
                    v-on:jikkyoError="onJikkyoError"
                    v-on:error="onVideoError"
                    v-on:playbackTransition="onPlaybackTransition"
                    v-on:screenshotRequest="onScreenshotRequest"
                ></OfflineHevcVideo>
                <NativeVideo
                    v-if="nativeLiveSource !== null || (nativeRecordedSource !== null && nativeResumeLoaded) || nativeExternalSource !== null"
                    ref="nativeVideo"
                    v-bind:channelId="nativeLiveSource?.channelId ?? 0"
                    v-bind:mode="nativeLiveSource?.mode ?? nativeRecordedSource?.mode ?? 0"
                    v-bind:isLive="nativeExternalSource === null && nativeRecordedSource === null"
                    v-bind:videoFileId="nativeRecordedSource?.videoFileId ?? 0"
                    v-bind:recordedId="nativeRecordedSource !== null ? ('recordedId' in videoParam ? videoParam.recordedId : mediaRecordedId) : null"
                    v-bind:externalPath="nativeExternalSource"
                    v-bind:isExternalSource="nativeExternalSource !== null"
                    v-bind:initialPosition="nativeInitialPosition"
                    v-bind:durationSeconds="nativeRecordedDuration"
                    v-bind:hlsMode="nativeRecordedHlsMode"
                    v-bind:jikkyoStartAt="videoParam.jikkyoStartAt"
                    v-bind:jikkyoEndAt="videoParam.jikkyoEndAt"
                    v-on:playbackPosition="onNativePlaybackPosition"
                    v-on:playbackTransition="onPlaybackTransition"
                    v-on:nativeFallback="onNativeFallback"
                    v-bind:dataBroadcastingAvailable="dataBroadcastingAvailable"
                    v-bind:dataBroadcastingEnabled="dataBroadcastingEnabled"
                    v-on:canplay="onNativeCanplay"
                    v-on:dataBroadcastingToggle="$emit('dataBroadcastingToggle')"
                    v-on:pause="onPause"
                    v-on:ended="onEnded"
                    v-bind:programName="programName"
                    v-bind:jikkyoChannelId="videoParam.jikkyoChannelId"
                    v-on:jikkyoComment="onJikkyoComment"
                    v-on:jikkyoError="onJikkyoError"
                    v-on:loadeddata="onLoadeddata"
                    v-bind:qualityOptions="nativeQualityOptions"
                    v-bind:currentQualityMode="nativeCurrentQualityMode"
                    v-on:qualityChange="onNativeQualityChange"
                    v-on:showStatistics="toggleStatsPanel"
                    v-on:controlsVisibleChange="onNativeControlsVisibleChange"
                    v-on:screenshotRequest="onScreenshotRequest"
                ></NativeVideo>
                <LiveHLSVideo
                    v-if="videoParam.type == 'LiveHLS' && nativeLiveSource === null"
                    ref="video"
                    v-bind:programName="programName"
                    v-bind:channelId="videoParam.channelId"
                    v-bind:mode="videoParam.mode"
                    v-bind:jikkyoChannelId="videoParam.jikkyoChannelId"
                    v-bind:playbackProfiles="playbackProfiles"
                    v-bind:selectablePlaybackContainers="selectablePlaybackContainers"
                    v-on:playbackBackendReady="onLiveBackendReady"
                    v-on:waiting="onWaiting"
                    v-on:play="onPlayerPlay"
                    v-on:pause="onPause"
                    v-on:loadeddata="onLoadeddata"
                    v-on:canplay="onCanplay"
                    v-on:jikkyoComment="onJikkyoComment"
                    v-on:jikkyoError="onJikkyoError"
                    v-on:error="onVideoError"
                    v-on:streamLost="onLiveStreamLost"
                    v-on:playbackTransition="onPlaybackTransition"
                    v-on:qualitySwitched="onQualitySwitched"
                    v-on:playbackContainerSwitch="onPlaybackContainerSwitch"
                    v-on:screenshotRequest="onScreenshotRequest"
                ></LiveHLSVideo>
                <RecordedStreamingVideo
                    v-if="videoParam.type == 'RecordedStreaming' && nativeRecordedSource === null"
                    ref="video"
                    v-bind:programName="programName"
                    v-bind:recordedId="videoParam.recordedId"
                    v-bind:videoFileId="videoParam.videoFileId"
                    v-bind:streamingType="videoParam.streamingType"
                    v-bind:mode="videoParam.mode"
                    v-bind:profile="videoParam.profile"
                    v-bind:source="playbackOptions?.source"
                    v-bind:jikkyoChannelId="videoParam.jikkyoChannelId"
                    v-bind:jikkyoStartAt="videoParam.jikkyoStartAt"
                    v-bind:jikkyoEndAt="videoParam.jikkyoEndAt"
                    v-bind:playPosition="videoParam.playPosition"
                    v-bind:playbackProfiles="playbackProfiles"
                    v-bind:selectablePlaybackContainers="selectablePlaybackContainers"
                    v-on:waiting="onWaiting"
                    v-on:play="onPlayerPlay"
                    v-on:loadeddata="onLoadeddata"
                    v-on:canplay="onCanplay"
                    v-on:jikkyoComment="onJikkyoComment"
                    v-on:jikkyoError="onJikkyoError"
                    v-on:timeupdate="onTimeupdate"
                    v-on:pause="onPause"
                    v-on:ended="onEnded"
                    v-on:error="onVideoError"
                    v-on:playbackTransition="onPlaybackTransition"
                    v-on:qualitySwitched="onQualitySwitched"
                    v-on:playbackContainerSwitch="onPlaybackContainerSwitch"
                    v-on:screenshotRequest="onScreenshotRequest"
                ></RecordedStreamingVideo>
                <RecordedHLSStreamingVideo
                    v-if="videoParam.type == 'RecordedHLS' && nativeRecordedSource === null"
                    ref="video"
                    v-bind:programName="programName"
                    v-bind:recordedId="videoParam.recordedId"
                    v-bind:videoFileId="videoParam.videoFileId"
                    v-bind:mode="videoParam.mode"
                    v-bind:profile="videoParam.profile"
                    v-bind:jikkyoChannelId="videoParam.jikkyoChannelId"
                    v-bind:jikkyoStartAt="videoParam.jikkyoStartAt"
                    v-bind:jikkyoEndAt="videoParam.jikkyoEndAt"
                    v-bind:playPosition="videoParam.playPosition"
                    v-bind:playbackProfiles="playbackProfiles"
                    v-bind:selectablePlaybackContainers="selectablePlaybackContainers"
                    v-on:waiting="onWaiting"
                    v-on:play="onPlayerPlay"
                    v-on:loadeddata="onLoadeddata"
                    v-on:canplay="onCanplay"
                    v-on:jikkyoComment="onJikkyoComment"
                    v-on:jikkyoError="onJikkyoError"
                    v-on:timeupdate="onTimeupdate"
                    v-on:pause="onPause"
                    v-on:ended="onEnded"
                    v-on:error="onVideoError"
                    v-on:playbackTransition="onPlaybackTransition"
                    v-on:qualitySwitched="onQualitySwitched"
                    v-on:playbackContainerSwitch="onPlaybackContainerSwitch"
                    v-on:screenshotRequest="onScreenshotRequest"
                ></RecordedHLSStreamingVideo>
                <LiveMpegTsVideo
                    v-if="videoParam.type == 'LiveMpegTs' && nativeLiveSource === null"
                    ref="video"
                    v-bind:programName="programName"
                    v-model:videoSrc="videoParam.src"
                    v-bind:channelId="videoParam.channelId"
                    v-bind:mode="videoParam.mode"
                    v-bind:directMpeg2="videoParam.directMpeg2 === true"
                    v-bind:jikkyoChannelId="videoParam.jikkyoChannelId"
                    v-bind:playbackProfiles="playbackProfiles"
                    v-bind:selectablePlaybackContainers="selectablePlaybackContainers"
                    v-on:playbackBackendReady="onLiveBackendReady"
                    v-on:waiting="onWaiting"
                    v-on:play="onPlayerPlay"
                    v-on:pause="onPause"
                    v-on:loadeddata="onLoadeddata"
                    v-on:canplay="onCanplay"
                    v-on:jikkyoComment="onJikkyoComment"
                    v-on:jikkyoError="onJikkyoError"
                    v-on:error="onVideoError"
                    v-on:playbackTransition="onPlaybackTransition"
                    v-on:qualitySwitched="onQualitySwitched"
                    v-on:playbackContainerSwitch="onPlaybackContainerSwitch"
                    v-on:screenshotRequest="onScreenshotRequest"
                ></LiveMpegTsVideo>
            </div>
            <div
                class="playback-status-tools"
                v-bind:class="{ 'is-controls-hidden': isStatusToolsVisible === false }"
                v-on:focusin="onStatusToolsFocusIn"
                v-on:focusout="onStatusToolsFocusOut"
            >
                <button type="button" class="playback-status-toggle" v-on:click="toggleStatsPanel">
                    {{ isStatsPanelOpen === true ? '統計を閉じる' : '詳細統計' }}
                </button>
            </div>
            <PlaybackDiagnosticOverlay
                v-if="playbackStatusView !== null && (liveRetryActive || playbackStatusView.key !== dismissedStatusKey)"
                v-bind:view="playbackStatusView"
                v-bind:canRetry="true"
                v-bind:canChangeQuality="canChangeQuality"
                v-on:retry="onDiagnosticRetry"
                v-on:changeQuality="onDiagnosticChangeQuality"
                v-on:copy="onCopyDiagnostics"
                v-on:dismiss="dismissPlaybackStatus"
            ></PlaybackDiagnosticOverlay>
            <PlaybackStatsPanel
                v-if="isStatsPanelOpen === true"
                v-bind:rows="statsRows"
                v-bind:recentLines="recentDiagnosticLines"
                v-on:close="closeStatsPanel"
                v-on:copy="onCopyDiagnostics"
            ></PlaybackStatsPanel>
        </div>
        <v-dialog v-model="isShortcutHelpOpen" max-width="560" :fullscreen="isMobile === true">
            <v-card>
                <v-card-title>キーボードショートカット</v-card-title>
                <v-card-text>
                    <v-table density="compact">
                        <tbody>
                            <tr v-for="shortcut in videoShortcuts" v-bind:key="shortcut.keys">
                                <th class="text-no-wrap">{{ shortcut.keys }}</th>
                                <td>{{ shortcut.description }}</td>
                            </tr>
                        </tbody>
                    </v-table>
                </v-card-text>
                <v-card-actions>
                    <v-spacer></v-spacer>
                    <v-btn variant="text" v-on:click="isShortcutHelpOpen = false">閉じる</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </div>
</template>

<script lang="ts">
import { consumeWebResumeIntent } from './native/NativeResumeIntent';
import backgroundAudioSession from '@/platform/BackgroundAudioSession';
import { logApp } from '@/platform/AppLog';
import { isRequestedPlayPositionInRange } from '@/components/video/ResumePositionUtil';
import LiveHLSVideo from '@/components/video/LiveHLSVideo.vue';
import NormalVideo from '@/components/video/NormalVideo.vue';
import RecordedHLSStreamingVideo from '@/components/video/RecordedHLSStreamingVideo.vue';
import RecordedStreamingVideo from '@/components/video/RecordedStreamingVideo.vue';
import LiveMpegTsVideo from '@/components/video/LiveMpegTsVideo.vue';
import { shouldRecoverLiveStream, getLiveStreamRetryDelay, updateLiveUnderrunSince, LiveStreamRecoveryTrigger } from '@/util/LiveStreamRecoveryUtil';
import OfflineHLSVideo from '@/components/video/OfflineHLSVideo.vue';
import OfflineMpeg2Video from '@/components/video/OfflineMpeg2Video.vue';
import OfflineHevcVideo from '@/components/video/OfflineHevcVideo.vue';
import NativeVideo from '@/components/video/NativeVideo.vue';
import type { DataBroadcastingPlayer } from '@/components/video/native/NativeBmlHost';
import PlaybackDiagnosticOverlay from '@/components/video/PlaybackDiagnosticOverlay.vue';
import PlaybackStatsPanel from '@/components/video/PlaybackStatsPanel.vue';
import type { NativePlayerStats } from '@/platform/NativePlayer';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import PlaybackSessionApiModel from '@/model/api/playback/PlaybackSessionApiModel';
import IRepositoryModel from '@/model/api/IRepositoryModel';
import { acquirePlaybackSessionId, currentPlaybackSessionId, releasePlaybackSessionId, renewPlaybackSessionId } from '@/util/PlaybackSessionRegistry';
import {
    acceptPlaybackDiagnostic,
    applyPlaybackDiagnosticSnapshot,
    createClientPlaybackDiagnostic,
    createPlaybackDiagnosticState,
    derivePlaybackStatusView,
    PlaybackDiagnosticState,
    PlaybackStatusView,
    recordLocalPlaybackDiagnostic,
} from '@/util/PlaybackDiagnosticStateUtil';
import { buildPlaybackStatRows, PlaybackStatRow, PlaybackStatsInput, speedKbPerSecondToKbps } from '@/util/PlaybackStatsUtil';
import { buildClientHealthDetail, ClientHealthReporter, createClientHealthReporter } from '@/util/PlaybackClientHealthUtil';
import { buildPlaybackDiagnosticCopyText, formatPlaybackDiagnosticLine } from '@/util/PlaybackDiagnosticCopyUtil';
import { isNativeApp } from '@/platform/nativeApp';
import { getNativeOs, setNativeFullscreen } from '@/platform/NativePlayer';
import { createWebPlayerFullscreenSync } from '@/platform/WebPlayerFullscreenSync';
import MediaSessionController, { getBrowserMediaSession } from '@/util/media/MediaSessionController';
import WakeLockController, { getBrowserWakeLock } from '@/util/media/WakeLockController';
import DocumentPipController, { getBrowserDocumentPictureInPicture } from '@/util/media/DocumentPipController';
import KeyboardShortcutController, { KeyboardShortcutHandlers } from '@/util/media/KeyboardShortcutController';
import { isPlayerControlsSurfaceVisible, readDPlayerControllerShown, shouldRestoreControlsVisibleOnDisconnect } from '@/util/PlayerControlsVisibilityUtil';
import { PlayerReloadGate } from '@/util/PlayerReloadUtil';
import { createNativePlaybackAdapter, NativePlaybackSource, PlaybackControlAdapter } from '@/util/NativePlaybackAdapter';
import { buildNativeQualityOptions, findNativeQualityOption, PlayerQualityOption } from '@/util/PlayerQualityOptionsUtil';
import { CurrentPlaybackSnapshot, setCurrentPlaybackProvider } from '@/util/media/EpisodePlaybackCarry';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import { readNativePlayerSettings, shouldUseNativePlayer } from '@/platform/nativePlayerSettingsUtils';
import * as VideoParam from '@/components/video/ViedoParam';
import UaUtil from '@/util/UaUtil';
import BaseVideo, { PlaybackContainerSwitchRequest, ScreenshotRequest } from '@/components/video/BaseVideo';
import container from '@/model/ModelContainer';
import IVideoApiModel from '@/model/api/video/IVideoApiModel';
import IRecordedApiModel from '@/model/api/recorded/IRecordedApiModel';
import DPlayer from 'dplayer';
import { DataBroadcastingConnectParam } from '@/util/DataBroadcastingManager';
import { JikkyoComment } from '@/util/JikkyoCommentClient';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import { markRaw } from 'vue';
import IPlaybackOptionsState from '@/model/state/video/IPlaybackOptionsState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import StreamSupportUtil from '@/util/StreamSupportUtil';
import { isOriginalHevcPlayback } from '@/util/PlaybackProfileSelectUtil';
import { buildExternalDlnaGatewayPath, getExternalDlnaWebPlaybackType } from '@/util/ExternalDlnaParamUtil';
import {
    canRecoverPlaybackFreeze,
    createPlaybackFreezeRecoveryState,
    decidePlaybackFreezeRecovery,
    PLAYBACK_FREEZE_NUDGE_SEC,
    PlaybackFreezeRecoveryState,
    PlaybackFreezeHealthyPlaybackState,
    updatePlaybackFreezeHealthyPlayback,
} from '@/util/PlaybackFreezeRecoveryUtil';
import * as apid from '../../../../api';
import { getVideoShortcutHelpItems, VideoShortcut } from '../../../../src/util/VideoShortcutUtil';
import {
    canAutoFallback,
    appendPlaybackFreezeSample,
    getPlaybackBufferedAhead,
    classifyPlaybackFreeze,
    isPlaybackThroughputSufficient,
    PlaybackFreezeKind,
    PlaybackFreezeSample,
    PlaybackThroughputSample,
    selectThroughputFallback,
} from '../../../../src/util/PlaybackStallDetector';

@Component({
    components: {
        NormalVideo,
        LiveHLSVideo,
        RecordedStreamingVideo,
        RecordedHLSStreamingVideo,
        LiveMpegTsVideo,
        OfflineHLSVideo,
        OfflineMpeg2Video,
        OfflineHevcVideo,
        NativeVideo,
        PlaybackDiagnosticOverlay,
        PlaybackStatsPanel,
    },
})
class VideoContainer extends Vue {
    @Prop({ default: null }) public captureOfflineInfo!: import('@/util/capture/CaptureManager').CaptureOfflineInfo | null;
    @Prop({ default: null }) public artworkSrc!: string | null;
    @Prop({ default: null }) public mediaRecordedId!: number | null;
    @Prop({ default: false }) public hasNextEpisode!: boolean;
    private recordedArtworkSrc: string | null = null;
    private artworkRequest = 0;
    @Prop({ default: '' })
    public programName!: string;

    @Prop({ required: true })
    public videoParam!: VideoParam.BaseVideoParam;

    // Media Session (OS のメディア表示) に出す局名。省略時は空
    @Prop({ default: '' })
    public channelName!: string;

    @Prop({ default: false })
    public dataBroadcastingAvailable!: boolean;

    @Prop({ default: false })
    public dataBroadcastingEnabled!: boolean;

    public isLoading: boolean = true;
    public playbackOptions: apid.PlaybackOptions | null = null;
    public playbackProfiles: apid.PlaybackProfile[] = [];
    public selectedPlaybackId = 'auto';
    public isShortcutHelpOpen = false;
    // 「?」ヘルプの一覧。キーボードショートカットの別名は設定と再生種別で絞る (定義は VideoShortcutUtil)
    public get videoShortcuts(): VideoShortcut[] {
        return getVideoShortcutHelpItems({ kind: this.isLivePlayback() ? 'live' : 'recorded', keyboardShortcutEnabled: this.isKeyboardShortcutEnabled() });
    }
    public get isMobile(): boolean {
        return this.$vuetify.display.smAndDown;
    }
    /**
     * 外部録画 (DLNA) か。Range 非対応のためシークを止め、通常録画の保存先が無いためキャプチャも出さない
     * @return boolean
     */
    public get isExternalDlnaPlayback(): boolean {
        return this.videoParam.type === 'ExternalDlna';
    }
    /** サーバーで圧縮して HLS で再生する外部録画の指定。それ以外は null */
    public get externalDlnaHls(): { deviceId: number; itemId: number; resource: number; profileId: string; startSec: number; serviceId: number | null } | null {
        if (this.videoParam.type !== 'ExternalDlna' || typeof this.videoParam.hls === 'undefined' || this.videoParam.hls === null) return null;

        return {
            deviceId: Number(this.videoParam.deviceId),
            itemId: Number(this.videoParam.itemId),
            resource: this.videoParam.resource,
            profileId: this.videoParam.hls.profileId,
            startSec: this.videoParam.hls.startSec,
            serviceId: this.videoParam.hls.serviceId ?? null,
        };
    }
    /** プレイヤーの設定メニューに出す再生方式 (外部録画だけ) */
    public get externalPlaybackMenu(): { names: string[]; currentIndex: number } | null {
        return this.videoParam.type === 'ExternalDlna' ? (this.videoParam.playbackMenu ?? null) : null;
    }
    public get externalDlnaPlaybackType(): 'normal' | 'mpegts' | 'mpeg2toh264' | 'hls' {
        if (this.externalDlnaHls !== null) return 'hls';

        return this.videoParam.type === 'ExternalDlna'
            ? getExternalDlnaWebPlaybackType(this.videoParam.mimeType, this.videoParam.videoCodec ?? null, StreamSupportUtil.isMpeg2ToH264Supported())
            : 'normal';
    }
    public get nativeExternalSource(): string | null {
        const param = this.videoParam;
        if (param.type !== 'ExternalDlna' || this.nativeFallback || getNativeOs() !== 'android') return null;
        if (shouldUseNativePlayer({ isNativeApp: isNativeApp(), enabled: readNativePlayerSettings().enabled, isLive: false }) === false) return null;
        return buildExternalDlnaGatewayPath(param.src, window.location.href);
    }
    /** シークを止めている理由 (ツールチップ) */
    public get seekLockedTitle(): string {
        return '外部録画は範囲指定の再生に未対応のため、シークできません';
    }
    /**
     * ネイティブプレイヤーで再生するライブの対象。対象外は null (既存の映像コンポーネントを使う)
     * @return { channelId: number; mode: number } | null 対象の channelId と mode
     */
    public get nativeLiveSource(): { channelId: number; mode: number } | null {
        const param = this.videoParam;
        if (param.type !== 'LiveHLS' && param.type !== 'LiveMpegTs') return null;
        const useNative = shouldUseNativePlayer({ isNativeApp: isNativeApp(), enabled: readNativePlayerSettings().enabled, isLive: true });

        return useNative ? { channelId: param.channelId, mode: this.nativeModeOverride ?? param.mode } : null;
    }
    public nativeFallback = false;
    public nativeResumeLoaded = false;
    public nativeInitialPosition = 0;
    public nativeRecordedDuration = 0;
    private nativePosition: { position: number; duration: number } | null = null;

    /**
     * ネイティブで録画を読む対象の videoFileId。録画の再生 (RecordedStreaming / RecordedHLS / Normal) で、
     * フォールバック前かつ正の整数のときだけ値を返す。
     * @return number | null videoFileId。対象外は null
     */
    private get nativeRecordedVideoFileId(): number | null {
        const param = this.videoParam;
        if (this.nativeFallback || (param.type !== 'RecordedStreaming' && param.type !== 'RecordedHLS' && param.type !== 'Normal')) return null;
        const videoFileId = param.videoFileId;

        return typeof videoFileId === 'number' && Number.isSafeInteger(videoFileId) && videoFileId > 0 ? videoFileId : null;
    }

    /**
     * 録画をネイティブで再生する候補か (端末設定 ON・ネイティブアプリ・フォールバック前)。
     * true の間は DPlayer (NormalVideo) を出さない。mode の解決や読み込み準備の完了は別に待つ。
     * @return boolean
     */
    public get nativeRecordedWanted(): boolean {
        return this.nativeRecordedVideoFileId !== null && shouldUseNativePlayer({ isNativeApp: isNativeApp(), enabled: readNativePlayerSettings().enabled, isLive: false });
    }

    /**
     * ネイティブで読む録画の対象。Normal は録画 HLS の mode (選択中プロファイル) が解決できたときだけ対象にする。
     * mode が無い Normal は loadPlaybackOptions() で DPlayer へ落とす (mode 0 などを推測しない)。
     * @return { videoFileId: number; mode: number } | null
     */
    public get nativeRecordedSource(): { videoFileId: number; mode: number } | null {
        const videoFileId = this.nativeRecordedVideoFileId;
        if (videoFileId === null || this.nativeRecordedWanted === false) return null;
        const param = this.videoParam;
        if (param.type === 'Normal') {
            const hlsMode = this.nativeRecordedHlsMode;
            return hlsMode === null ? null : { videoFileId, mode: this.nativeModeOverride ?? hlsMode };
        }
        if (param.type === 'RecordedStreaming' || param.type === 'RecordedHLS') return { videoFileId, mode: this.nativeModeOverride ?? param.mode };

        return null;
    }

    public get nativeRecordedHlsMode(): number | null {
        const selected = this.playbackProfiles.find(profile => profile.id === this.selectedPlaybackId);
        return selected?.modes.hls ?? this.playbackProfiles.find(profile => typeof profile.modes.hls === 'number')?.modes.hls ?? null;
    }

    private async prepareNativeResume(): Promise<void> {
        const source = this.nativeRecordedSource;
        if (source === null) return;
        const [history, duration] = await Promise.all([
            this.videoApi.getPlaybackPosition(source.videoFileId).catch(() => null),
            this.videoApi.getDuration(source.videoFileId).catch(() => 0),
        ]);
        this.nativeRecordedDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
        const requested = 'playPosition' in this.videoParam ? this.videoParam.playPosition : undefined;
        this.nativeInitialPosition =
            typeof requested === 'number' && isRequestedPlayPositionInRange(requested, this.nativeRecordedDuration)
                ? requested
                : history !== null && history.status !== 'watched' ? history.position : 0;
        this.resumeReady = true;
        this.nativeResumeLoaded = true;
    }

    public onNativePlaybackPosition(value: { position: number; duration: number }): void {
        if (!Number.isFinite(value.position) || !Number.isFinite(value.duration) || value.duration <= 0) return;
        this.nativePosition = value;
        this.checkDataBroadcastingSeekAt(value.position);
        this.$emit('playbackPosition', value);
        this.$emit('remainingTime', Math.max(0, value.duration - value.position));
        if (Date.now() - this.lastSavedAt >= 10000) void this.savePlaybackPosition();
    }

    /** ネイティブの映像が再生可能になった。視聴画面がデータ放送を (再) 初期化するきっかけになる */
    public onNativeCanplay(): void {
        this.isLoading = false;
        this.$emit('canplay');
    }

    public onNativeFallback(): void {
        this.nativeFallback = true;
        this.nativeInitialPosition = this.nativePosition?.position ?? this.nativeInitialPosition;
        this.nativePosition = null;
        this.resumeReady = false;
        this.resumeApplied = false;
        void this.loadPlaybackOptions();
    }

    private shortcutHelpListener(): void {
        this.isShortcutHelpOpen = true;
    }

    public mounted(): void {
        this.subscribePlaybackDiagnostics();
        this.startPlaybackDiagnosticTimer();
        document.addEventListener('epgstation-shortcut-help', this.shortcutHelpListener);
        window.addEventListener('online', this.onLiveReconnectAvailable);
        document.addEventListener('visibilitychange', this.onLiveReconnectAvailable);
        void this.$nextTick(() => this.applyDataBroadcastingControl());
        this.setupMediaPlaybackIntegration();
        this.$el.addEventListener('click', this.onPlayerClickCapture, true);
        this.$el.addEventListener(BaseVideo.PLAYER_RESTART_EVENT, this.onPlayerRestartRequest);
        this.$el.addEventListener('touchstart', this.onPlayerTouchStart, { capture: true, passive: true });
    }
    private playbackOptionsState: IPlaybackOptionsState = container.get<IPlaybackOptionsState>('IPlaybackOptionsState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private fallbackAttempts = 0;
    private fallbackTried = new Set<string>();
    private fallbackNoticeShown = false;
    private pendingPlaybackError: unknown = null;
    private autoPlayback = false;
    private playbackStallSamples: PlaybackFreezeSample[] = [];
    private playbackThroughputSamples: PlaybackThroughputSample[] = [];
    private playbackStallTimerId: number | undefined;
    private playbackStallSuppressedUntil = 0;
    private playbackStallCooldownUntil = 0;
    private lastStallCurrentTime: number | null = null;
    private wasPlaybackTabHidden = false;
    // 映像の固まり (buffered-freeze / video-frozen) からの復旧状態。手動画質でも使う。
    private playbackFreezeRecoveryState: PlaybackFreezeRecoveryState = createPlaybackFreezeRecoveryState();
    private playbackFreezeCooldownUntil = 0;
    // 復旧で作り直した映像が canplay するまでの間は、次の復旧を始めない (多重実行防止)
    private playbackFreezeRecoveringUntil = 0;
    // 打ち切り後も正常再生が連続すれば自動復旧を再開する
    private playbackFreezeGaveUp = false;
    private playbackFreezeHealthyState: PlaybackFreezeHealthyPlaybackState | null = null;
    private playbackFreezeSwitchId: number | null = null;
    private playbackFreezeRetryKind: Extract<PlaybackFreezeKind, 'buffered-freeze' | 'video-frozen'> | null = null;
    // requestVideoFrameCallback で数えた表示フレーム数。描画ループの変数を Vue の反応性へ載せない (markRaw)
    // Media Session / 画面スリープ抑止 / Document PiP (Web 限定。ネイティブでは各コントローラが何もしない)
    // 再生診断: 論理視聴の再生セッション ID と、診断の状態 (socket.io と GET と画面の観測を畳み込む)
    private playbackSessionId: string | null = null;
    private diagnosticState: PlaybackDiagnosticState = createPlaybackDiagnosticState(null);
    private readonly socketIoModel = markRaw(container.get<ISocketIOModel>('ISocketIOModel'));
    private playbackSessionStartedAt: number = 0; // 視聴セッションを始めた時刻 (初回接続での空振り取得を避ける)
    private readonly playbackSessionApi = markRaw(new PlaybackSessionApiModel(container.get<IRepositoryModel>('IRepositoryModel')));
    private healthReporter: ClientHealthReporter = markRaw(createClientHealthReporter());
    private localDiagnosticSequence = 0;
    private diagnosticTimerId: number | undefined;
    private liveRetryTimer: number | undefined;
    private liveRetryAttempt = 0;
    public liveRetryActive = false;
    private liveRetrySwitchId: number | null = null;
    private liveRetryOldVideo: HTMLVideoElement | null = null;
    private liveProgressVideo: HTMLVideoElement | null = null;
    private liveProgressLast = 0;
    private liveProgressSum = 0;
    private liveDirectPlayed = false;
    private liveDirectUnsupported = false;
    private liveDirectMediaErrors = 0;
    private liveDirectErrorVideo: HTMLVideoElement | null = null;
    private liveUserPaused = false;
    private webPlayerPauseTimer: number | undefined;
    /** 画面ロックやバックグラウンド移行で OS / ブラウザが止めた (戻ったら配信を作り直す) */
    private liveSystemPaused = false;
    /** 操作の目印が無い一時停止の時刻。直後に画面が隠れたら OS による停止とみなす */
    private liveUnmarkedPauseAt: number | null = null;
    private liveSourceStalledTimer: number | undefined;
    // サーバは受信停止 3 秒で通知し、5 秒で共有上流を開き直す。猶予を足して 5 秒を越えてから要求する
    private static readonly LIVE_SOURCE_STALLED_GRACE_MS = 2500;
    private static readonly LIVE_SYSTEM_PAUSE_WINDOW_MS = 1000;
    // 応答の無い試行を諦めるまでの時間。失敗は通知で分かるので、正常な開始 (HLS は受信 + 2 セグメント) を打ち切らない長さにする
    private static readonly LIVE_HLS_ATTEMPT_LIMIT_MS = 20_000;
    private static readonly LIVE_MPEGTS_ATTEMPT_LIMIT_MS = 12_000;
    private static readonly LIVE_DIRECT_MEDIA_ERROR_LIMIT = 3;
    private livePauseIntentUntil = 0;
    private liveUnderrunSince: number | null = null;
    private livePendingTrigger: { trigger: LiveStreamRecoveryTrigger; event?: apid.PlaybackDiagnosticEvent; underrunDurationMs: number } | null = null;
    private liveDecodedBaseline: number | null = null;
    private liveDecodedVideo: HTMLVideoElement | null = null;
    private livePlugin: any = null;
    private livePluginKind: 'mpegts' | 'hls' | null = null;
    // 待機の開始時刻 (ms)。映像が読めている間は null
    private waitingSince: number | null = null;
    private diagnosticNow = 0;
    // 利用者が閉じた状態表示の key (解消されるまで出し直さない)
    public dismissedStatusKey: string | null = null;
    private clientFrozenSince: number | null = null;
    private clientFrozenPosition: number | null = null;
    private stallCount = 0;
    public isStatsPanelOpen = false;
    public statsRows: PlaybackStatRow[] = [];
    /**
     * 操作 UI (操作バー) の表示状態。正は VideoContainer で、DPlayer は controller の表示を
     * class 変化の監視で、ネイティブは NativeVideo の controlsVisibleChange で受ける。
     */
    public controlsVisible = true;
    // 操作 UI の中にキーボードフォーカスがあるか (フォーカス保持中は隠さない)
    public statusToolsFocused = false;
    // ネイティブの画質切替で選ばれた mode。videoParam は prop のため書き換えず、ここで上書きする
    public nativeModeOverride: number | null = null;
    // 再読み込みの連打ガードと世代 (進行中の完了が新しい対象を上書きしないため)
    private readonly playerReloadGate = markRaw(new PlayerReloadGate());
    // DPlayer の操作バー監視。対象プレイヤーのルート要素だけを class 変化で見る (document 全体は見ない)
    private readonly controlsObservation = markRaw({
        observer: null as MutationObserver | null,
        player: null as unknown,
        container: null as HTMLElement | null,
    });
    private static readonly DIAGNOSTIC_TICK_MS = 1000;
    private static readonly RECENT_DIAGNOSTIC_LINES = 10;

    private mediaSessionController: MediaSessionController | null = null;
    private wakeLockController: WakeLockController | null = null;
    private documentPipController: DocumentPipController | null = null;
    private keyboardShortcutController: KeyboardShortcutController | null = null;
    // Document PiP で映像を持ち出したプレイヤー。作り直しの判定に使う (DPlayer を reactive に包まないため markRaw)
    private readonly documentPipState = markRaw({ player: null as DPlayer | null });
    private playbackFrameProbe = markRaw({
        element: null as HTMLVideoElement | null,
        handle: null as number | null,
        presentedFrames: null as number | null,
    });

    private static readonly PLAYBACK_STALL_POLL_INTERVAL_MS = 1000;
    // 固まりからの復旧後、次の判定までの最短間隔。作り直し直後の再判定を抑える。
    private static readonly PLAYBACK_FREEZE_COOLDOWN_MS = 10_000;
    // 作り直した映像が canplay するまでの最長待ち。期限切れは対象世代を終了して再試行する。
    private static readonly PLAYBACK_FREEZE_RELOAD_GUARD_MS = 30_000;
    // 起動・切替直後は demuxer/decoder の準備や最初のセグメント取得で waiting になり得る。
    // 実測した M2TS-LL の最大起動時間 10 秒に余裕を足し、12 秒間は回線不足と判定しない。
    private static readonly PLAYBACK_STALL_STARTUP_GRACE_MS = 12_000;
    // シーク・画質切替・タブ復帰は currentTime が一時的に止まるため、8 秒間は監視を抑止する。
    private static readonly PLAYBACK_STALL_TRANSITION_GRACE_MS = 8_000;
    // fallback 直後の再生準備を待つ。足りなければ次の判定でさらに低い段へ落とす。
    private static readonly PLAYBACK_STALL_COOLDOWN_MS = 25_000;

    public isiPad: boolean = UaUtil.isiPadOS();
    private videoApi = container.get<IVideoApiModel>('IVideoApiModel');
    private lastSavedAt = 0;
    // 生成時に固定する再生対象のビデオファイル ID (再生位置の保存・復元に使う)
    private playingVideoFileId: number | null = null;
    private resumeApplied = false;
    // レジューム適用 (GET 待ち) が完了するまで再生位置の保存を抑止し、
    // 最初の timeupdate が position≈0 を PUT して履歴を上書きしてしまうレースを防ぐ
    private resumeReady = false;
    // レジューム位置の取得中に手動シークが始まったら、取得済み位置を適用しない
    private resumePositionGeneration = 0;
    private resumePositionInvalidated = false;

    private syncNativeFullscreen = createWebPlayerFullscreenSync(getNativeOs(), (enabled, backgroundOnly) => void setNativeFullscreen(enabled, backgroundOnly));

    // DPlayer のフルスクリーン時にモバイル端末で画面回転をロックするための状態
    private isEnabledRotation: boolean = typeof window.screen.orientation !== 'undefined' && UaUtil.isMobile();
    private fullScreenListener(): void {
        void this.fullscreenChange();
    }

    // タブを閉じる・リロード・バックグラウンド化した場合でも再生位置を beacon で送信する
    private pageHideListener(): void {
        this.savePlaybackPositionWithBeacon();
    }
    private visibilityChangeListener(): void {
        if (document.visibilityState === 'hidden') this.savePlaybackPositionWithBeacon();
    }

    public created(): void {
        this.resetWebPlayerPause();
        window.addEventListener('keydown', this.onSeekLockedKeyCapture, true);
        window.addEventListener('keydown', this.onPlayKeyCapture, true);
        this.startPlaybackSession(false);
        this.markWaiting(true);
        // 再生対象は生成時に固定する。
        // 動画を切り替えると親が videoParam を差し替えてからこのコンポーネントを破棄するため、
        // 破棄時の再生位置保存で参照すると「古い再生位置を新しいビデオファイルの履歴に書く」ことになる
        this.playingVideoFileId = 'videoFileId' in this.videoParam && typeof this.videoParam.videoFileId === 'number' ? this.videoParam.videoFileId : null;
        void this.loadPlaybackOptions().then(() => this.prepareNativeResume());

        document.addEventListener('webkitfullscreenchange', this.fullScreenListener, false);
        document.addEventListener('mozfullscreenchange', this.fullScreenListener, false);
        document.addEventListener('MSFullscreenChange', this.fullScreenListener, false);
        document.addEventListener('fullscreenchange', this.fullScreenListener, false);
        window.addEventListener('pagehide', this.pageHideListener, false);
        document.addEventListener('visibilitychange', this.visibilityChangeListener, false);
    }

    private async loadPlaybackOptions(): Promise<void> {
        try {
            const param = this.videoParam;
            if (param.type === 'LiveHLS' || param.type === 'LiveMpegTs') {
                await this.playbackOptionsState.loadLive(param.channelId);
            } else if ('videoFileId' in param && typeof param.videoFileId === 'number') {
                await this.playbackOptionsState.loadRecorded(param.videoFileId);
            } else {
                return;
            }
            this.playbackOptions = this.playbackOptionsState.options;
            this.playbackProfiles = this.playbackOptions?.profiles.filter(profile => profile.available === true) ?? [];
            this.selectedPlaybackId = this.playbackOptionsState.selectedPresetId;
            // ネイティブ録画の Normal は変換 HLS の mode が必要。得られなければ DPlayer へ落とす (NativeVideo の nativeFallback と同じ扱い)
            if (this.nativeRecordedWanted === true && this.videoParam.type === 'Normal' && this.nativeRecordedHlsMode === null) this.nativeFallback = true;
            // 録画 API は auto 自体を profiles に含めず resolvedId を選択状態にする。
            // 既定値が auto なら、表示中の ID が解決済みでも自動 fallback を有効に保つ。
            this.autoPlayback =
                this.selectedPlaybackId === 'auto' ||
                (this.playbackOptionsState.preference.preferredQuality === 'auto' && this.selectedPlaybackId === this.playbackOptions?.recommended.resolvedId);
            this.fallbackAttempts = 0;
            this.fallbackTried.clear();
            this.fallbackNoticeShown = false;
            this.playbackStallCooldownUntil = 0;
            this.resetPlaybackFreezeRecovery();
            this.wasPlaybackTabHidden = false;
            this.resetPlaybackStallDetection(VideoContainer.PLAYBACK_STALL_STARTUP_GRACE_MS);
            this.startPlaybackStallMonitor();
            await this.$nextTick();
            if (this.nativeRecordedSource !== null) return;
            const selectedProfile = this.playbackProfiles.find(profile => profile.id === this.selectedPlaybackId);
            const currentContainer = this.getPlaybackContainer();
            if (selectedProfile?.delivery === 'mpeg2toh264' && currentContainer !== 'original') {
                this.$emit('playbackContainerSwitch', {
                    container: 'original',
                    mode: 0,
                    profileId: selectedProfile.id,
                    playPosition: 'playPosition' in this.videoParam ? (this.videoParam.playPosition ?? 0) : 0,
                } satisfies PlaybackContainerSwitchRequest);
                return;
            }
            if (selectedProfile?.id === 'original-hevc' && currentContainer !== 'original' && currentContainer !== 'hls') {
                const mode = selectedProfile.modes.hls;
                if (typeof mode === 'number') {
                    this.$emit('playbackContainerSwitch', {
                        container: 'hls',
                        mode,
                        profileId: selectedProfile.id,
                        playPosition: 'playPosition' in this.videoParam ? (this.videoParam.playPosition ?? 0) : 0,
                    } satisfies PlaybackContainerSwitchRequest);
                    return;
                }
            }
            if (
                selectedProfile?.id === 'original-hevc' &&
                currentContainer === 'original' &&
                isOriginalHevcPlayback(this.playbackOptions?.source, selectedProfile.id) &&
                StreamSupportUtil.isMpegTsHevcSupported() === false
            ) {
                const mode = selectedProfile.modes.hls;
                if (typeof mode === 'number') {
                    this.$emit('playbackContainerSwitch', {
                        container: 'hls',
                        mode,
                        profileId: selectedProfile.id,
                        playPosition: 'playPosition' in this.videoParam ? (this.videoParam.playPosition ?? 0) : 0,
                    } satisfies PlaybackContainerSwitchRequest);
                    return;
                }
            }
            this.applyPlaybackProfilesToVideo();
            const pendingError = this.pendingPlaybackError;
            this.pendingPlaybackError = null;
            if (pendingError !== null) this.onVideoError(pendingError);
        } catch (err) {
            // 旧 config のみの環境では従来の DPlayer quality を使う
            console.error(err);
            // ネイティブで録画を読む Normal は mode が得られないまま待ち続けないよう DPlayer へ落とす
            if (this.nativeRecordedWanted === true && this.videoParam.type === 'Normal') this.nativeFallback = true;
        }
    }

    /**
     * プレイヤー (DPlayer) の設定メニューから画質が切り替えられたときに呼ばれる
     * @param id: string プリセット識別子
     */
    public onQualitySwitched(id: string): void {
        this.liveStreamLostWhilePaused = false;
        this.cancelLiveReconnect();
        this.suppressPlaybackStallDetection();
        this.playbackOptionsState.selectPreset(id);
        this.selectedPlaybackId = id;
        // 明示的に選ばれた画質を自動 fallback で上書きしない
        this.autoPlayback = false;
        this.fallbackTried.clear();
        this.fallbackAttempts = 0;
        // 利用者が選び直した画質では、固まりの復旧を最初からやり直す
        this.resetPlaybackFreezeRecovery();
    }

    /**
     * 自動画質の起動失敗を fallbackChain の順に低負荷方向へ再試行する
     * @param error: unknown
     */
    public onVideoError(error: unknown): void {
        if (this.checkLiveDirectUnsupported()) return;
        if (this.liveRetryActive) { this.scheduleLiveReconnect(); return; }
        if (this.isLiveWebPlayback()) { this.requestLiveReconnect('hls-fatal'); return; }
        this.tryFallback(error);
    }

    /**
     * 再生エラーまたは回線不足の停滞を fallbackChain の順に低負荷方向へ再試行する
     * @param error: unknown
     */
    private tryFallback(error: unknown, fromStall = false): void {
        if (canAutoFallback(this.autoPlayback, this.videoParam.type === 'Normal') === false) return;
        if (this.playbackOptions === null) {
            this.pendingPlaybackError = error;
            return;
        }
        const chain = this.playbackOptionsState.getFallbackChain();
        if (this.autoPlayback === false || this.fallbackAttempts >= chain.length) {
            return;
        }

        const remainingChain = chain.filter(id => this.fallbackTried.has(id) === false && this.playbackProfiles.some(profile => profile.id === id));
        const currentId = this.selectedPlaybackId === 'auto' ? this.playbackOptions.recommended.resolvedId : this.selectedPlaybackId;
        const now = Date.now();
        const throughputSamples = this.getPlaybackThroughputSamples();
        const encodeLimited = fromStall === true && isPlaybackThroughputSufficient(currentId, this.playbackProfiles, throughputSamples, now);
        const errorText = this.getPlaybackErrorText(error);
        const reason = encodeLimited ? `配信側のエンコードが再生に追いつかない可能性があります (${errorText})` : errorText;
        const throughputDecision = selectThroughputFallback(currentId, remainingChain, this.playbackProfiles, throughputSamples, now);
        const nextId = throughputDecision.profileId ?? remainingChain[0];
        if (typeof nextId === 'undefined') {
            return;
        }

        this.fallbackTried.add(nextId);
        this.fallbackAttempts++;
        const nextProfile = this.playbackProfiles.find(profile => profile.id === nextId);
        if (typeof nextProfile === 'undefined') return;

        if (this.fallbackNoticeShown === false) {
            this.fallbackNoticeShown = true;
            const failedLabel = this.playbackOptions.recommended.label;
            this.snackbarState.open({
                color: 'warning',
                text: `${failedLabel} で再生できなかったため、${nextProfile.label} で再生しています。`,
                timeout: 6000,
                action: {
                    text: '詳細',
                    onClick: () => {
                        this.snackbarState.open({ color: 'warning', text: `再生エラー: ${reason}`, timeout: 8000 });
                    },
                },
            });
        }

        this.playbackOptionsState.selectPreset(nextId);
        this.selectedPlaybackId = nextId;
        this.suppressPlaybackStallDetection();
        (this.$refs.video as InstanceType<typeof BaseVideo> | undefined)?.switchQuality(nextId);
    }

    private applyPlaybackProfilesToVideo(): void {
        const container = this.getPlaybackContainer();
        if (container === null) return;
        (this.$refs.video as InstanceType<typeof BaseVideo> | undefined)?.setPlaybackProfiles(
            this.playbackProfiles,
            container,
            this.selectedPlaybackId,
            this.playbackOptions?.source,
            this.getSelectablePlaybackContainers(),
        );
    }

    /** DPlayer の方式切替要求を受け、選択状態を更新して視聴画面へ中継する。 */
    public onPlaybackContainerSwitch(request: PlaybackContainerSwitchRequest): void {
        this.onQualitySwitched(request.profileId);
        this.$emit('playbackContainerSwitch', request);
    }

    /** 固まり復旧の状態を初期化する (画質の選び直し・再読み込み時)。 */
    private resetPlaybackFreezeRecovery(): void {
        this.playbackFreezeRecoveryState = createPlaybackFreezeRecoveryState();
        this.playbackFreezeCooldownUntil = 0;
        this.playbackFreezeRecoveringUntil = 0;
        this.playbackFreezeGaveUp = false;
        this.playbackFreezeHealthyState = null;
        this.playbackFreezeSwitchId = null;
        this.playbackFreezeRetryKind = null;
    }

    /** 子コンポーネントへ渡す配信方式の一覧 (自分の再生成時に一覧が縮まないよう prop で持たせる) */
    public get selectablePlaybackContainers(): Array<'original' | 'm2tsll' | 'mp4' | 'webm' | 'hls'> {
        return this.getSelectablePlaybackContainers();
    }

    private getSelectablePlaybackContainers(): Array<'original' | 'm2tsll' | 'mp4' | 'webm' | 'hls'> {
        const containers: Array<'original' | 'm2tsll' | 'mp4' | 'webm' | 'hls'> =
            this.videoParam.type === 'LiveHLS' || this.videoParam.type === 'LiveMpegTs' ? ['original', 'hls', 'm2tsll'] : ['original', 'hls', 'm2tsll', 'mp4', 'webm'];

        const supported = containers.filter(container => {
            if (container === 'm2tsll') return StreamSupportUtil.isM2TSLLSupported();
            if (container === 'original') {
                if (this.videoParam.type === 'LiveMpegTs' && this.videoParam.directMpeg2 === true) {
                    return StreamSupportUtil.isMpeg2ToH264Supported();
                }
                return this.playbackProfiles.some(
                    profile => typeof profile.modes.original === 'number' && (profile.role !== 'original-mpeg2' || StreamSupportUtil.isMpeg2ToH264Supported()),
                );
            }
            // 録画の MP4 / WebM は Content-Length / Range を返せない chunked 配信なので
            // WebKit (iOS / iPadOS / Safari) では MediaError 4 になり再生できない
            if (container === 'mp4' || container === 'webm') return StreamSupportUtil.isProgressiveFileStreamSupported();

            return true;
        });

        // 全部落ちると画質メニューが空になるため、その場合は現在の方式だけでも残す
        return supported.length > 0 ? supported : containers;
    }

    private getPlaybackContainer(): 'm2ts' | 'm2tsll' | 'mp4' | 'webm' | 'hls' | 'original' | null {
        switch (this.videoParam.type) {
            case 'LiveHLS':
            case 'RecordedHLS':
                return 'hls';
            case 'LiveMpegTs':
                return this.videoParam.directMpeg2 === true ? 'original' : 'm2tsll';
            case 'RecordedStreaming':
                return this.videoParam.streamingType === 'mp4' || this.videoParam.streamingType === 'webm' || this.videoParam.streamingType === 'm2tsll'
                    ? this.videoParam.streamingType
                    : this.videoParam.streamingType === 'original'
                      ? 'original'
                      : null;
            default:
                return null;
        }
    }

    // ---- 再生診断・詳細統計 ----

    /** 論理視聴の対象 (番組・録画)。これが変わったときだけ再生セッションを取り替える */
    public get playbackTargetKey(): string {
        const param = this.videoParam as unknown as Record<string, unknown>;
        return [param.channelId ?? '', param.videoFileId ?? '', param.recordedId ?? ''].join(':');
    }

    @Watch('playbackTargetKey')
    public onPlaybackTargetChanged(): void {
        this.startPlaybackSession(true);
        // 対象が変わったら進行中の再読み込みの完了は以後無効にし、ネイティブの画質選択も元に戻す
        this.playerReloadGate.reset();
        this.nativeModeOverride = null;
    }

    /**
     * 論理視聴の再生セッションを始める。renew=false なら既存の ID を引き継ぐ (背景音声などと共有するため)。
     * 診断の状態・固まりの記録・待機の表示はセッションごとにやり直す。
     * @param renew 対象が変わったため新しい ID にするか
     */
    private startPlaybackSession(renew: boolean): void {
        this.cancelLiveReconnect();
        this.playbackSessionId = renew ? renewPlaybackSessionId() : acquirePlaybackSessionId();
        this.diagnosticState = createPlaybackDiagnosticState(this.playbackSessionId);
        this.healthReporter = markRaw(createClientHealthReporter());
        this.playbackSessionStartedAt = Date.now();
        this.localDiagnosticSequence = 0;
        this.waitingSince = null;
        this.diagnosticNow = 0;
        this.dismissedStatusKey = null;
        this.clientFrozenSince = null;
        this.clientFrozenPosition = null;
        this.stallCount = 0;
    }

    /** socket.io の再生診断と、接続の回復 (取りこぼしを GET で埋める) を購読する */
    private subscribePlaybackDiagnostics(): void {
        try {
            this.socketIoModel.onPlaybackDiagnostic(this.onPlaybackDiagnostic);
            this.socketIoModel.onConnect(this.onPlaybackSocketConnected);
        } catch (err) {
            // socket.io が使えなくても映像は止めない (診断が出ないだけ)
            console.error(err);
        }
        // ここでは取得しない。セッションは配信開始 API が作るため、この時点では必ず 404 になる
    }

    private unsubscribePlaybackDiagnostics(): void {
        try {
            this.socketIoModel.offPlaybackDiagnostic(this.onPlaybackDiagnostic);
            this.socketIoModel.offConnect(this.onPlaybackSocketConnected);
        } catch (err) {
            console.error(err);
        }
    }

    /**
     * サーバからの診断 1 件を受け付ける。別セッション・古い世代・重複は捨てる (acceptPlaybackDiagnostic)。
     * @param event: apid.PlaybackDiagnosticEvent
     */
    public onPlaybackDiagnostic(event: apid.PlaybackDiagnosticEvent): void {
        const result = acceptPlaybackDiagnostic(this.diagnosticState, event);
        logApp(event.severity === 'error' ? 'error' : event.severity === 'warning' ? 'warn' : 'info', 'diag', `${result.result} ${String(event.errorCode)} stage=${String((event as { stage?: unknown }).stage ?? '-')} gen=${String((event as { generation?: unknown }).generation ?? '-')} ${String((event as { message?: unknown }).message ?? '')}`);
        if (result.result === 'accepted') {
            this.diagnosticState = result.state;
            if (event.errorCode === 'STREAM_STOPPED') this.requestLiveReconnect('stream-stopped', event);
            if (event.errorCode === 'SOURCE_STALLED') this.onLiveSourceStalled(event);
        }
    }

    /** socket.io が繋ぎ直ったら、切断中に届かなかった診断を GET で取り直す */
    public onPlaybackSocketConnected(): void {
        // 視聴開始直後の初回接続では、まだ配信 (= セッション) が無く取り直すものも無い
        if (Date.now() - this.playbackSessionStartedAt < 3000) return;
        void this.refreshPlaybackSnapshot();
    }

    /** GET /api/playback/sessions/{id} で状態と最新の診断を取り込む。存在しなければ何もしない */
    private async refreshPlaybackSnapshot(): Promise<void> {
        const id = this.playbackSessionId;
        if (id === null) return;
        try {
            const snapshot = await this.playbackSessionApi.getSnapshot(id);
            if (snapshot === null || id !== this.playbackSessionId) return;
            this.diagnosticState = applyPlaybackDiagnosticSnapshot(this.diagnosticState, snapshot);
            if (!snapshot.active && snapshot.generation === this.diagnosticState.generation) {
                const stopped = [...snapshot.diagnostics].reverse().find(event => event.generation === snapshot.generation && event.errorCode === 'STREAM_STOPPED');
                if (stopped !== undefined) this.requestLiveReconnect('stream-stopped', stopped);
            }
        } catch (err) {
            console.error(err);
        }
    }

    /** クライアント側の観測を履歴へ足す。sequence は負数で採番してサーバの値と衝突させない */
    private recordClientDiagnostic(
        input: {
            errorCode: apid.PlaybackErrorCode;
            origin?: apid.PlaybackDiagnosticOrigin;
            severity: apid.PlaybackDiagnosticSeverity;
            certainty: apid.PlaybackDiagnosticCertainty;
            message: string;
            recoverable: boolean;
            retryable: boolean;
            resolved: boolean;
        },
        now: number,
    ): void {
        this.localDiagnosticSequence++;
        const event = createClientPlaybackDiagnostic(this.diagnosticState, { ...input, timestamp: now }, this.localDiagnosticSequence);
        this.diagnosticState = recordLocalPlaybackDiagnostic(this.diagnosticState, event);
    }

    /** 映像の固まりを検知した。同じ固まりは 1 回だけ数え、申告する */
    private markClientFrozen(kind: 'buffered-freeze' | 'video-frozen', now: number, video: HTMLVideoElement): void {
        if (this.clientFrozenSince !== null) return;
        this.clientFrozenSince = now;
        this.clientFrozenPosition = video.currentTime;
        this.stallCount++;
        this.recordClientDiagnostic(
            {
                errorCode: 'CLIENT_VIDEO_STALLED',
                severity: 'warning',
                certainty: 'confirmed',
                message: kind === 'video-frozen' ? '映像だけが止まっています (音声は進んでいます)' : '再生位置が進まなくなりました (データは届いています)',
                recoverable: true,
                retryable: true,
                resolved: false,
            },
            now,
        );
        this.requestClientHealth(true, false, video, now);
    }

    /** 固まりの後に再生位置が進んだら、解消として記録し申告する */
    private checkClientFreezeRecovered(video: HTMLVideoElement, now: number): void {
        if (this.clientFrozenSince === null || this.clientFrozenPosition === null) return;
        if (!(video.currentTime > this.clientFrozenPosition + 0.5)) return;
        this.clientFrozenSince = null;
        this.clientFrozenPosition = null;
        this.recordClientDiagnostic(
            {
                errorCode: 'CLIENT_VIDEO_STALLED',
                severity: 'warning',
                certainty: 'confirmed',
                message: '映像の再生が再開しました',
                recoverable: true,
                retryable: true,
                resolved: true,
            },
            now,
        );
        this.requestClientHealth(false, true, video, now);
    }

    /**
     * 観測値を申告待ちに積んで、送れるなら送る (10 秒に 1 回まで)。
     * @param stalled 固まりの検知か
     * @param recovered 復旧か
     * @param video 観測元の video 要素
     * @param now 現在時刻 (ms)
     */
    private requestClientHealth(stalled: boolean, recovered: boolean, video: HTMLVideoElement | null, now: number): void {
        this.healthReporter.request(
            buildClientHealthDetail({
                stalled,
                recovered,
                stallCount: this.stallCount,
                currentTime: video?.currentTime ?? null,
                bufferedAheadSec: video !== null ? VideoContainer.readBufferedAhead(video) : null,
                readyState: video?.readyState ?? null,
                decodedFrames: video !== null ? VideoContainer.readDecodedFrameCount(video) : null,
                droppedFrames: video !== null ? VideoContainer.readDroppedFrameCount(video) : null,
            }),
        );
        this.flushClientHealth(now);
    }

    /** 申告待ちがあり間隔を満たすなら POST する。世代が分からないうちは GET で取り直してから送る */
    private flushClientHealth(now: number): void {
        const id = this.playbackSessionId;
        if (id === null || !this.healthReporter.hasPending()) return;
        const generation = this.diagnosticState.generation;
        if (generation === 0) {
            void this.refreshPlaybackSnapshot();
            return;
        }
        const detail = this.healthReporter.flush(now);
        if (detail === null) return;
        void this.playbackSessionApi.postClientHealth(id, { generation, detail }).catch(err => console.error(err));
    }

    /** 待機の開始・終了。映像が読めている (readyState >= HAVE_FUTURE_DATA) 間は待機ではない */
    private markWaiting(waiting: boolean): void {
        if (waiting === false) {
            this.waitingSince = null;
            return;
        }
        if (this.waitingSince !== null) return;
        this.waitingSince = Date.now();
        this.diagnosticNow = this.waitingSince;
    }

    /** timeupdate などから、待機の解除と固まりの解消を見る */
    private observeDiagnosticProgress(): void {
        const video = this.getHtmlVideo();
        if (video === null) return;
        // ライブ MSE は先頭が 0 秒より後だと、再生ボタン待ちでも readyState が 1 のままになる。
        if (
            (video.readyState >= 3 && video.currentTime > 0) ||
            (video.paused && (video.readyState >= 2 || (video.buffered.length > 0 && video.buffered.start(0) >= video.currentTime)))
        ) this.markWaiting(false);
        this.checkClientFreezeRecovered(video, Date.now());
    }

    private getHtmlVideo(): HTMLVideoElement | null {
        return this.getPlaybackDPlayer()?.video ?? null;
    }

    private startPlaybackDiagnosticTimer(): void {
        this.stopPlaybackDiagnosticTimer();
        this.diagnosticTimerId = window.setInterval(this.onPlaybackDiagnosticTick, VideoContainer.DIAGNOSTIC_TICK_MS);
    }

    private stopPlaybackDiagnosticTimer(): void {
        if (typeof this.diagnosticTimerId !== 'undefined') {
            window.clearInterval(this.diagnosticTimerId);
            this.diagnosticTimerId = undefined;
        }
    }

    /** 1 秒ごとの更新。待機の経過表示・詳細統計の更新・申告の送信待ちを進める */
    public onPlaybackDiagnosticTick(): void {
        const now = Date.now();
        // ライブは timeupdate を受けないため、切替後に再生が戻ったことをここで確かめる
        if (this.waitingSince !== null) this.observeDiagnosticProgress();
        if (this.waitingSince !== null) this.diagnosticNow = now;
        if (this.isStatsPanelOpen === true) {
            const native = this.$refs.nativeVideo as { refreshStats?: () => Promise<void> } | undefined;
            void native?.refreshStats?.();
            this.statsRows = this.collectPlaybackStatRows();
        }
        if (this.playbackStatusView === null) this.dismissedStatusKey = null;
        this.flushClientHealth(now);
        this.bindLivePluginEvents();
        this.syncControlsObservation();
    }

    private isLiveWebPlayback(): boolean {
        return this.isWebPlayer() && (this.videoParam.type === 'LiveHLS' || this.videoParam.type === 'LiveMpegTs' || this.isLiveDirectPlayback());
    }

    /** video 要素が直接読むライブ配信 (mp4 / webm など) */
    private isLiveDirectPlayback(): boolean {
        return this.videoParam.type === 'Normal' && this.videoParam.isLive === true;
    }

    private liveStreamLostWhilePaused = false;

    public onLiveStreamLost(): void {
        if (this.liveUserPaused) {
            this.liveStreamLostWhilePaused = true;
            return;
        }
        this.requestLiveReconnect('hls-fatal');
    }

    private requestLiveReconnect(trigger: LiveStreamRecoveryTrigger, event?: apid.PlaybackDiagnosticEvent, underrunDurationMs = 0): void {
        // 単体テストはこのメソッドだけを取り出して実行するため、import した logApp ではなく AppLog.ts が登録する関数を使う
        (globalThis as { __epgsAppLog?: (l: string, c: string, m: string) => void }).__epgsAppLog?.('warn', 'live', `reconnect request trigger=${trigger} active=${this.liveRetryActive} attempt=${this.liveRetryAttempt}`);
        if (this.liveRetryActive) {
            // 新しい backend が失敗したら、試行終了後の指数間隔で次を予約する。
            const pluginError = trigger === 'hls-fatal' || trigger === 'mpegts-complete' || trigger === 'mpegts-fatal-network' || trigger === 'stream-ended';
            // 新しい映像へ切り替わるまでに届く plugin のエラーは、切替前の配信のもの。準備中の試行を取り消さない。
            if (pluginError && (this.liveRetryAttempt === 0 || this.getHtmlVideo() !== this.liveRetryOldVideo)) this.scheduleLiveReconnect();
            return;
        }
        if (!shouldRecoverLiveStream({
            isLive: this.isLiveWebPlayback(), paused: this.liveUserPaused, leaving: false,
            changing: (this.getVideo()?.getActiveQualitySwitchId() ?? null) !== null, online: true,
            trigger, diagnosticReason: typeof event?.detail?.reason === 'string' ? event.detail.reason : undefined,
            diagnosticGeneration: event?.generation, currentGeneration: this.diagnosticState.generation, underrunDurationMs,
        })) return;
        if (!navigator.onLine) {
            this.livePendingTrigger = { trigger, event, underrunDurationMs };
            return;
        }
        this.livePendingTrigger = null;
        this.liveRetryActive = true;
        this.liveRetryAttempt = 0;
        this.dismissedStatusKey = null;
        this.scheduleLiveReconnect();
    }

    /** 受信停止の通知を受け、猶予内に解消しなければ再接続する。 */
    private onLiveSourceStalled(event: apid.PlaybackDiagnosticEvent): void {
        this.clearLiveSourceStalled();
        if (event.resolved) return;
        this.liveSourceStalledTimer = window.setTimeout(() => {
            this.liveSourceStalledTimer = undefined;
            this.requestLiveReconnect('source-stalled', event);
        }, VideoContainer.LIVE_SOURCE_STALLED_GRACE_MS);
    }

    private clearLiveSourceStalled(): void {
        if (this.liveSourceStalledTimer !== undefined) window.clearTimeout(this.liveSourceStalledTimer);
        this.liveSourceStalledTimer = undefined;
    }

    private scheduleLiveReconnect(immediate = false): void {
        if (!this.liveRetryActive || this.liveUserPaused || !navigator.onLine || document.visibilityState === 'hidden') return;
        if (this.liveRetryTimer !== undefined) window.clearTimeout(this.liveRetryTimer);
        const delay = immediate ? 0 : getLiveStreamRetryDelay(this.liveRetryAttempt + 1, Math.random());
        this.liveRetryTimer = window.setTimeout(this.runLiveReconnect, delay);
    }

    public runLiveReconnect(): void {
        this.liveRetryTimer = undefined;
        if (!this.liveRetryActive || this.liveUserPaused || !navigator.onLine || document.visibilityState === 'hidden') return;
        const player = this.getVideo();
        const active = player?.getActiveQualitySwitchId() ?? null;
        // M2TS-LL は作り直した時点で配信要求も出る。続けて画質の読み直しをすると二重に開く
        let rebuilt = false;
        if (active !== null && active === this.liveRetrySwitchId) {
            const old = this.getHtmlVideo();
            try { rebuilt = player?.cancelQualitySwitch(active, true) === true && this.videoParam.type === 'LiveMpegTs' && this.getHtmlVideo() !== old; } catch (err) { console.error(err); }
            if (rebuilt) this.liveRetryOldVideo = old;
        }
        else if (active !== null) { this.cancelLiveReconnect(); return; }
        if (!rebuilt) this.liveRetryOldVideo = this.getHtmlVideo();
        this.liveDecodedVideo = null;
        this.liveDecodedBaseline = null;
        this.liveProgressVideo = null;
        this.liveRetryAttempt++;
        let started = rebuilt;
        if (!rebuilt) try { started = player?.reloadCurrentQuality() === true; } catch (err) { console.error(err); }
        if (!started && this.videoParam.type === 'Normal' && this.videoParam.isLive === true && player !== null) {
            // 画質一覧を持たない直接配信は、同じ URL の video を作り直す
            started = true;
            void player.reloadDirectPlayback().catch(err => console.error(err));
        }
        const startingHls = !started && this.videoParam.type === 'LiveHLS';
        if (startingHls) {
            const live = player as (typeof player & { invalidateLiveStart?: () => void; retryLiveStart?: () => Promise<void> });
            live?.invalidateLiveStart?.();
            void live?.retryLiveStart?.();
        }
        this.liveRetrySwitchId = started && !rebuilt ? (player?.getActiveQualitySwitchId() ?? null) : null;
        const delay = getLiveStreamRetryDelay(this.liveRetryAttempt + 1, Math.random());
        this.liveRetryTimer = window.setTimeout(this.runLiveReconnect, started || startingHls ? Math.max(this.videoParam.type === 'LiveHLS' ? VideoContainer.LIVE_HLS_ATTEMPT_LIMIT_MS : VideoContainer.LIVE_MPEGTS_ATTEMPT_LIMIT_MS, delay) : delay);
    }

    private cancelLiveReconnect(): void {
        this.clearLiveSourceStalled();
        if (this.liveRetryTimer !== undefined) window.clearTimeout(this.liveRetryTimer);
        this.liveRetryTimer = undefined;
        this.liveRetryActive = false;
        this.liveRetryAttempt = 0;
        this.liveRetrySwitchId = null;
        this.liveRetryOldVideo = null;
        this.livePendingTrigger = null;
        this.liveDecodedVideo = null;
        this.liveDecodedBaseline = null;
        this.liveProgressVideo = null;
        this.liveUnderrunSince = null;
    }

    public onLiveReconnectAvailable(): void {
        if (document.visibilityState === 'hidden') {
            this.cancelWebPlayerPause();
            // ブラウザによっては、画面が隠れたと分かる前に pause が届く
            if (this.liveUnmarkedPauseAt !== null && Date.now() - this.liveUnmarkedPauseAt < VideoContainer.LIVE_SYSTEM_PAUSE_WINDOW_MS) {
                this.liveUserPaused = false;
                this.liveSystemPaused = true;
                this.liveUnmarkedPauseAt = null;
            }
            return;
        }
        if (!navigator.onLine) return;
        if (this.liveSystemPaused && !this.liveUserPaused) {
            // 止まっている間に配信が終わっていることがあるので、続きからではなく作り直す
            this.liveSystemPaused = false;
            this.requestLiveReconnect('background-resume');
            if (this.liveRetryActive) this.scheduleLiveReconnect(true);
            return;
        }
        if (this.livePendingTrigger !== null) {
            const pending = this.livePendingTrigger;
            this.livePendingTrigger = null;
            this.requestLiveReconnect(pending.trigger, pending.event, pending.underrunDurationMs);
            if (this.liveRetryActive) this.scheduleLiveReconnect(true);
        } else if (this.liveRetryActive) this.scheduleLiveReconnect(true);
    }

    /**
     * アプリが背景から戻って映像を作り直したとき、背景へ移る前の再生状態を引き継ぐ。
     * iOS の WebView は自動再生しないため、再生していた場合はここで再開する。
     */
    private applyResumeIntent(): void {
        const intent = consumeWebResumeIntent();
        const player = this.getVideo();
        if (intent === null || player === null) return;
        if (intent === 'pause') {
            player.pause();
            // 停止済みの video は pause イベントを出さないので、停止の状態をここで引き継ぐ
            this.liveUserPaused = true;
            this.scheduleWebPlayerPause();
        } else void player.resumeAutomatically();
    }

    /** 背景音声への切替で映像を破棄する前に、利用者の停止を確認する。 */
    public isPausedByUser(): boolean {
        if (!this.liveUserPaused || this.getHtmlVideo()?.paused !== true) return false;

        // 非表示の直前に OS が止めた pause は、利用者の操作ではない
        return !(
            document.visibilityState === 'hidden' &&
            this.liveUnmarkedPauseAt !== null &&
            Date.now() - this.liveUnmarkedPauseAt < VideoContainer.LIVE_SYSTEM_PAUSE_WINDOW_MS
        );
    }

    public onLiveBackendReady(plugins: any): void {
        this.bindLivePluginEvents(plugins);
        // 作り直した映像は停止状態を引き継ぐことがある。DPlayer の切替処理が終わってから再開する
        if (this.liveRetryActive) queueMicrotask(() => void this.resumeLivePlaybackAfterRebuild());
    }

    /**
     * 再接続で作り直した映像を、利用者が止めていなければ再生する。
     * 自動再生を拒否されたら作り直しを繰り返さず、再生ボタンの操作を待つ。
     */
    private async resumeLivePlaybackAfterRebuild(): Promise<void> {
        if (!this.liveRetryActive || this.liveRetryAttempt === 0 || this.liveUserPaused || document.visibilityState === 'hidden') return;
        const player = this.getVideo();
        const video = this.getHtmlVideo();
        if (player === null || video === null || video === this.liveRetryOldVideo) return;
        if ((await player.resumeAutomatically()) === true || this.getVideo() !== player) return;
        this.liveUserPaused = true;
        this.cancelLiveReconnect();
    }

    /** 映像フレームが無い配信 (ラジオ等) は、再生位置が進み続けたことで再接続の成功とみなす。 */
    private observeLiveRetryProgress(): void {
        if (!this.liveRetryActive || this.liveRetryAttempt === 0) return;
        const video = this.getHtmlVideo();
        if (video === null || video === this.liveRetryOldVideo || video.paused) return;
        if (this.liveProgressVideo !== video) {
            this.liveProgressVideo = video;
            this.liveProgressLast = video.currentTime;
            this.liveProgressSum = 0;
            return;
        }
        const advanced = video.currentTime - this.liveProgressLast;
        this.liveProgressLast = video.currentTime;
        // バッファ先頭への移動などの飛びは数えない
        if (advanced > 0 && advanced <= 1.5) this.liveProgressSum += advanced;
        if (this.liveProgressSum >= 2) this.cancelLiveReconnect();
    }

    /**
     * 直接配信 (MP4 等) が一度も再生できないままデコード・形式のエラーを繰り返すときは、再接続を打ち切る。
     * @return boolean 打ち切った (呼び出し元は何もしない)
     */
    private checkLiveDirectUnsupported(): boolean {
        if (this.videoParam?.type !== 'Normal' || this.videoParam.isLive !== true) return false;
        if (this.liveDirectUnsupported) return true;
        if (this.liveDirectPlayed) return false;
        const video = this.getHtmlVideo();
        const code = video?.error?.code;
        if (video === null || (code !== 3 && code !== 4) || video === this.liveDirectErrorVideo) return false;
        this.liveDirectErrorVideo = video;
        if (++this.liveDirectMediaErrors < VideoContainer.LIVE_DIRECT_MEDIA_ERROR_LIMIT) return false;
        this.liveDirectUnsupported = true;
        this.cancelLiveReconnect();
        this.snackbarState.open({
            color: 'error',
            text: `この配信を再生できません (エラー ${code}: ${code === 3 ? '映像・音声をデコードできません' : '形式に対応していないか、配信を取得できません'})。画質を変えるか再読み込みしてください。`,
            timeout: 10000,
        });
        return true;
    }

    private bindLivePluginEvents(readyPlugins?: any): void {
        if (!this.isLiveWebPlayback()) { this.unbindLivePluginEvents(); return; }
        const plugins = readyPlugins ?? (this.getPlaybackDPlayer() as any)?.plugins;
        const kind = this.videoParam.type === 'LiveHLS' ? 'hls' : 'mpegts';
        const plugin = plugins?.[kind];
        if (plugin === this.livePlugin) return;
        this.unbindLivePluginEvents();
        if (!plugin?.on) return;
        this.livePlugin = markRaw(plugin);
        this.livePluginKind = kind;
        if (kind === 'mpegts') {
            plugin.on('loading_complete', this.onLiveMpegtsComplete);
            plugin.on('error', this.onLiveMpegtsError);
        } else plugin.on('hlsError', this.onLiveHlsError);
    }

    private unbindLivePluginEvents(): void {
        const plugin = this.livePlugin;
        const kind = this.livePluginKind;
        // 破棄済みの mpegts.js は off() で例外を投げる。ここで止まると新しいプレイヤーの監視に進めない
        try {
            if (kind === 'mpegts') {
                plugin?.off?.('loading_complete', this.onLiveMpegtsComplete);
                plugin?.off?.('error', this.onLiveMpegtsError);
            } else plugin?.off?.('hlsError', this.onLiveHlsError);
        } catch {
            // 破棄済みなので解除するものが無い
        }
        this.livePlugin = null;
        this.livePluginKind = null;
    }

    public onLiveMpegtsComplete(): void { this.requestLiveReconnect('mpegts-complete'); }
    public onLiveMpegtsError(type: string, detail?: string, info?: unknown): void { logApp('error', 'mpegts', `error type=${type} detail=${String(detail ?? '-')} ${info === undefined ? '' : JSON.stringify(info).slice(0, 200)}`); if (type === 'NetworkError') this.requestLiveReconnect('mpegts-fatal-network'); }
    public onLiveHlsError(_event: string, data: { fatal?: boolean; type?: string; details?: string }): void { logApp(data?.fatal === true ? 'error' : 'warn', 'hlsjs', `error type=${data?.type ?? '-'} details=${data?.details ?? '-'} fatal=${data?.fatal === true}`); if (data?.fatal === true) this.requestLiveReconnect('hls-fatal'); }

    /** 画面に出す状態表示 (無ければ null)。待機の経過と診断の状態から決まる */
    public get playbackStatusView(): PlaybackStatusView | null {
        if (this.liveRetryActive) return {
            key: 'live-reconnecting', kind: 'waiting', stage: 'client-decode', stageLabel: '再接続',
            title: `配信が途切れました。再接続しています (${Math.max(1, this.liveRetryAttempt)} 回目)`, causeLabel: null,
            certaintyLabel: '', recoveryLabel: '', retryable: false, count: 1, errorCode: null,
        };
        return derivePlaybackStatusView(this.diagnosticState, { waitingSince: this.waitingSince, now: this.diagnosticNow });
    }

    /** 直近の診断 (新しい順、1 行ずつ) */
    public get recentDiagnosticLines(): string[] {
        return this.diagnosticState.events
            .slice(-VideoContainer.RECENT_DIAGNOSTIC_LINES)
            .reverse()
            .map(event => formatPlaybackDiagnosticLine(event));
    }

    /** 画質の選び直し (DPlayer の画質メニュー) を出せるか。ネイティブ・プロファイル 1 つだけなら出さない */
    public get canChangeQuality(): boolean {
        if (this.isWebPlayer() === false) return this.nativeQualityOptions.length > 1;
        if (this.externalPlaybackMenu !== null) return true;
        return this.playbackProfiles.length > 1 || this.selectablePlaybackContainers.length > 1;
    }

    /** DPlayer で再生しているか (ネイティブプレイヤーでは映像コンポーネントの操作が効かない) */
    public isWebPlayer(): boolean {
        return this.nativeLiveSource === null && this.nativeRecordedSource === null;
    }

    /** 状態表示を閉じる。同じ状態は解消されるまで出し直さない */
    public dismissPlaybackStatus(): void {
        this.dismissedStatusKey = this.playbackStatusView?.key ?? null;
    }

    /** 再試行 (診断オーバーレイ)。同じ画質で作り直す。経路は requestPlayerReload に一本化 */
    public onDiagnosticRetry(): void {
        void this.requestPlayerReload();
    }

    /**
     * プレイヤーの再読み込みの共通入口 (診断オーバーレイの再試行・操作バーの再読み込みボタン)。
     * 経路: ネイティブ → NativeVideo.retryPlayback() / DPlayer で画質一覧あり → reloadCurrentQuality() /
     * 画質一覧なしの直接再生 → reloadDirectPlayback()。再生位置・画質・音量などは各経路が引き継ぐ。
     * 進行中の再要求は捨て、完了・失敗のどちらでも解除する。ページ全体の再読み込みは行わない。
     * @return 再読み込みを開始したら true
     */
    public async requestPlayerReload(): Promise<boolean> {
        const generation = this.playerReloadGate.begin();
        if (generation === null) return false;
        try {
            const native = this.$refs.nativeVideo as { retryPlayback?: () => Promise<void> } | undefined;
            if (typeof native?.retryPlayback === 'function') {
                this.markWaiting(true);
                await native.retryPlayback();
                return true;
            }
            const video = this.getVideo();
            if (video === null) return false;
            // 画質切替が進行中なら、その完了を待つ (二重に作り直さない。既存の quality switch ID を使う)
            if (video.getActiveQualitySwitchId() !== null) return false;
            this.suppressPlaybackStallDetection(VideoContainer.PLAYBACK_STALL_STARTUP_GRACE_MS);
            if (video.reloadCurrentQuality() === true) return true;
            return await video.reloadDirectPlayback();
        } catch (err) {
            console.error(err);
            return false;
        } finally {
            this.playerReloadGate.finish(generation);
            this.syncControlsObservation();
        }
    }

    /**
     * 外部録画のとき、シークに当たるキーを capture 段階で止める (DPlayer の hotkey と視聴のショートカットより先に受ける)。
     * 入力欄にフォーカスがあるときは横取りしない
     * @param e: KeyboardEvent
     */
    public onSeekLockedKeyCapture(e: KeyboardEvent): void {
        if (this.isExternalDlnaPlayback === false) return;
        const target = e.target as HTMLElement | null;
        if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable === true) return;
        if (['ArrowLeft', 'ArrowRight', ',', '.', '[', ']'].includes(e.key) === false) return;
        e.stopPropagation();
        e.preventDefault();
    }

    /** DPlayer のホットキー (Space) は pause を直接呼ぶため、利用者の操作として印を付ける。再接続中の停止を打ち消させない。 */
    public onPlayKeyCapture(event: KeyboardEvent): void {
        if (event.code !== 'Space' && event.key !== ' ') return;
        const target = event.target as HTMLElement | null;
        if (target !== null && (target.isContentEditable === true || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
        this.livePauseIntentUntil = Date.now() + 1000;
    }

    /** 操作バーの再読み込みボタン (BaseVideo が発火し、ルート要素で受ける) */
    public onPlayerRestartRequest(): void {
        this.liveDirectMediaErrors = 0;
        this.liveDirectUnsupported = false;
        void this.requestPlayerReload();
    }

    /** 操作バーの表示状態を、DPlayer 側の制御 (controller) が見えているかで更新する */
    private onDPlayerControllerMutated(): void {
        this.refreshControlsVisible();
    }

    /** ネイティブの操作バーの表示状態 (NativeVideo の controlsVisibleChange) */
    public onNativeControlsVisibleChange(visible: boolean): void {
        this.controlsVisible = visible === true;
    }

    /** タッチで操作バーを出す (マウスの hover に依存しない)。DPlayer の controller に任せる */
    public onPlayerTouchStart(): void {
        if (this.isWebPlayer() === false) return;
        const controller = (this.getPlaybackDPlayer() as unknown as { controller?: { show?: () => void } } | null)?.controller;
        if (typeof controller?.show === 'function') controller.show();
        this.refreshControlsVisible();
    }

    /** 操作 UI の中にフォーカスが入った (フォーカス保持中は隠さない) */
    public onStatusToolsFocusIn(): void {
        this.statusToolsFocused = true;
    }

    public onStatusToolsFocusOut(): void {
        this.statusToolsFocused = false;
    }

    /** 詳細統計ボタンなどを出すか (controlsVisible・統計パネル・フォーカス保持の合成) */
    public get isStatusToolsVisible(): boolean {
        return isPlayerControlsSurfaceVisible({
            controlsVisible: this.controlsVisible,
            statsPanelOpen: this.isStatsPanelOpen === true,
            focusWithin: this.statusToolsFocused,
        });
    }

    /**
     * DPlayer の操作バーの監視を、対象プレイヤーとルート要素に合わせる。
     * 1 秒ごとの診断 tick から呼ぶ (プレイヤー再生成・画質切替で古い個体を見続けないため)。
     * ネイティブでは監視せず、表示状態は NativeVideo から受ける。
     */
    private syncControlsObservation(): void {
        if (this.isWebPlayer() === false) {
            this.disconnectControlsObservation();
            return;
        }
        const player = this.getPlaybackDPlayer();
        const root = ((player as unknown as { container?: HTMLElement } | null)?.container ?? null) as HTMLElement | null;
        const obs = this.controlsObservation;
        if (obs.observer !== null && obs.player === player && obs.container === root) {
            this.refreshControlsVisible();
            return;
        }
        this.disconnectControlsObservation();
        if (player === null || root === null || typeof MutationObserver === 'undefined') return;
        obs.observer = new MutationObserver(this.onDPlayerControllerMutated);
        obs.observer.observe(root, { attributes: true, attributeFilter: ['class'] });
        obs.player = player;
        obs.container = root;
        // 監視を付け直すときは前の状態 (ネイティブ由来の隠れた状態など) を持ち越さず、controller の実値で揃える
        this.controlsVisible = true;
        this.refreshControlsVisible();
    }

    private disconnectControlsObservation(): void {
        const obs = this.controlsObservation;
        const hadObserver = obs.observer !== null;
        obs.observer?.disconnect();
        obs.observer = null;
        obs.player = null;
        obs.container = null;
        // 監視を外したときだけ表示へ戻す。ネイティブは監視を持たず NativeVideo が正なので、毎秒の tick では触らない
        // (触ると NativeVideo が隠した左上の操作 UI が 1 秒ごとに再表示される)
        if (shouldRestoreControlsVisibleOnDisconnect(hadObserver) === true) this.controlsVisible = true;
    }

    private refreshControlsVisible(): void {
        const shown = readDPlayerControllerShown((this.getPlaybackDPlayer() as unknown as { controller?: unknown } | null)?.controller);
        if (shown !== null) this.controlsVisible = shown;
    }

    /** ネイティブで選べる画質 (配信の mode と表示名)。NativeVideo の qualityOptions へ渡す */
    public get nativeQualityOptions(): PlayerQualityOption[] {
        // ライブの Android は m2tsll を読むため、mode は m2tsll の番号で揃える (hls の番号を渡すと別の画質を読んでしまう)
        const container = this.isLivePlayback() && getNativeOs() === 'android' ? 'm2tsll' : 'hls';
        return buildNativeQualityOptions(this.playbackProfiles, this.playbackOptions?.source, this.playbackOptions?.recommended, container);
    }

    /** ネイティブで現在配信している mode */
    public get nativeCurrentQualityMode(): number | null {
        return this.nativeLiveSource?.mode ?? this.nativeRecordedSource?.mode ?? null;
    }

    /**
     * ネイティブの画質が選ばれた。提示した項目の中から選び、選択中のプロファイルと mode を更新する。
     * NativeVideo は mode prop の変化で配信元を読み直すため、ここで mode を変えれば配信が切り替わる。
     * @param mode NativeVideo が通知した mode
     */
    public onNativeQualityChange(mode: number): void {
        const option = findNativeQualityOption(this.nativeQualityOptions, mode);
        if (option === null || option.mode === this.nativeCurrentQualityMode) return;
        this.selectedPlaybackId = option.profileId;
        this.nativeModeOverride = option.mode;
    }

    /** NativeVideo の操作 (togglePlay / seekBy / seekTo / getPosition / getDuration) を BaseVideo 互換にしたもの。Web では null */
    private getNativePlaybackAdapter(): PlaybackControlAdapter | null {
        if (this.isWebPlayer()) return null;
        return createNativePlaybackAdapter((this.$refs.nativeVideo as Partial<NativePlaybackSource> | undefined) ?? null);
    }

    /** 配信方式の変更: DPlayer の設定ボタンを押して既存の画質メニューを開く */
    public onDiagnosticChangeQuality(): void {
        if (this.isWebPlayer() === false) {
            // ネイティブは DOM の設定ボタンを持たない。NativeVideo の画質メニューを開く
            const native = this.$refs.nativeVideo as { openQualityMenu?: () => void } | undefined;
            native?.openQualityMenu?.();
            return;
        }
        const icon = (this.$el as HTMLElement).querySelector('.dplayer-setting-icon') as HTMLElement | null;
        icon?.click();
    }

    public toggleStatsPanel(): void {
        this.isStatsPanelOpen = !this.isStatsPanelOpen;
        if (this.isStatsPanelOpen === true) this.statsRows = this.collectPlaybackStatRows();
    }

    public closeStatsPanel(): void {
        this.isStatsPanelOpen = false;
    }

    /** 診断情報をクリップボードへ。秘密情報は含めない (PlaybackDiagnosticCopyUtil) */
    public async onCopyDiagnostics(): Promise<void> {
        const text = buildPlaybackDiagnosticCopyText({
            createdAt: Date.now(),
            generation: this.diagnosticState.generation,
            streamId: this.currentStreamId(),
            statRows: this.collectPlaybackStatRows(),
            events: this.diagnosticState.events,
        });
        try {
            await navigator.clipboard.writeText(text);
            this.snackbarState.open({ color: 'success', text: '診断情報をコピーしました', timeout: 3000 });
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: 'コピーできませんでした。ブラウザの権限を確認してください', timeout: 5000 });
        }
    }

    /** 現在の世代に紐付く配信 ID (診断から拾う。無ければ null) */
    private currentStreamId(): number | null {
        const generation = this.diagnosticState.generation;
        const latest = [...this.diagnosticState.events].reverse().find(event => event.generation === generation && event.streamId !== null);
        return latest?.streamId ?? null;
    }

    /** 詳細統計の行。取れない値は「不明」になる (推測で埋めない) */
    private collectPlaybackStatRows(): PlaybackStatRow[] {
        const el = this.getHtmlVideo();
        const nativeRef = this.$refs.nativeVideo as { getNativeStatsSnapshot?: () => { stats: NativePlayerStats | null; bufferedSec: number }; getJikkyoConnectionState?: () => PlaybackStatsInput['jikkyoState'] } | undefined;
        const video = this.getVideo();
        const native = nativeRef?.getNativeStatsSnapshot?.() ?? null;
        const selected = this.playbackProfiles.find(profile => profile.id === this.selectedPlaybackId) ?? null;
        const mpegtsSpeed = (this.getPlaybackDPlayer() as any)?.plugins?.mpegts?.statisticsInfo?.speed;
        const input: PlaybackStatsInput = {
            deliveryLabel: this.describeDelivery(),
            profileLabel: selected?.label ?? null,
            videoCodec: selected?.videoCodec === 'h264' || selected?.videoCodec === 'hevc' ? selected.videoCodec : (this.playbackOptions?.source.codec ?? null),
            width: el !== null && el.videoWidth > 0 ? el.videoWidth : (native?.stats?.videoFormat?.width ?? null),
            height: el !== null && el.videoHeight > 0 ? el.videoHeight : (native?.stats?.videoFormat?.height ?? null),
            targetBitrateKbps: selected?.videoBitrate ?? null,
            measuredBitrateKbps: speedKbPerSecondToKbps(mpegtsSpeed),
            bufferedAheadSec: el !== null ? VideoContainer.readBufferedAhead(el) : (native?.bufferedSec ?? null),
            liveLatencySec: el !== null && this.isLivePlayback() ? VideoContainer.readLiveLatency(el) : null,
            decodedFrames: el !== null ? VideoContainer.readDecodedFrameCount(el) : (native?.stats?.totalFrames ?? null),
            droppedFrames: el !== null ? VideoContainer.readDroppedFrameCount(el) : (native?.stats?.droppedFrames ?? null),
            stallCount: this.stallCount,
            jikkyoState: nativeRef?.getJikkyoConnectionState?.() ?? video?.getJikkyoConnectionState() ?? null,
            commentStats: video?.getCommentStats() ?? null,
        };

        return buildPlaybackStatRows(input);
    }

    /** 配信方式の表示名 (ネイティブ・録画・ライブの区別) */
    private describeDelivery(): string | null {
        if (this.nativeLiveSource !== null || this.nativeRecordedSource !== null) return 'ネイティブプレイヤー';
        const param = this.videoParam;
        switch (param.type) {
            case 'LiveHLS':
                return 'ライブ HLS';
            case 'LiveMpegTs':
                return param.directMpeg2 === true ? 'ライブ MPEG-2 (端末変換)' : 'ライブ M2TS-LL';
            case 'RecordedHLS':
                return '録画 HLS';
            case 'RecordedStreaming':
                return `録画 ${param.streamingType}`;
            default:
                return null;
        }
    }

    private static readBufferedAhead(video: HTMLVideoElement): number | null {
        try {
            return getPlaybackBufferedAhead(video.buffered, video.currentTime);
        } catch {
            return null;
        }
    }

    /** ライブの遅延 = 取得可能な末尾との差。取れなければ null */
    private static readLiveLatency(video: HTMLVideoElement): number | null {
        try {
            const seekable = video.seekable;
            if (seekable.length === 0) return null;
            const latency = seekable.end(seekable.length - 1) - video.currentTime;
            return Number.isFinite(latency) && latency >= 0 ? latency : null;
        } catch {
            return null;
        }
    }

    private static readDroppedFrameCount(video: HTMLVideoElement): number | null {
        try {
            if (typeof video.getVideoPlaybackQuality !== 'function') return null;
            const dropped = video.getVideoPlaybackQuality().droppedVideoFrames;
            return Number.isFinite(dropped) ? dropped : null;
        } catch {
            return null;
        }
    }


    private getPlaybackErrorText(error: unknown): string {
        if (error instanceof Error && error.message.length > 0) return error.message;
        if (typeof error === 'string' && error.length > 0) return error;
        if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') return error.message;
        return 'プレイヤーがストリームを開始できませんでした';
    }

    public beforeUnmount(): void {
        this.resetWebPlayerPause();
        window.removeEventListener('keydown', this.onSeekLockedKeyCapture, true);
        window.removeEventListener('keydown', this.onPlayKeyCapture, true);
        this.disconnectControlsObservation();
        this.playerReloadGate.reset();
        this.$el.removeEventListener(BaseVideo.PLAYER_RESTART_EVENT, this.onPlayerRestartRequest);
        this.$el.removeEventListener('touchstart', this.onPlayerTouchStart, { capture: true });
        this.cancelLiveReconnect();
        this.unbindLivePluginEvents();
        window.removeEventListener('online', this.onLiveReconnectAvailable);
        document.removeEventListener('visibilitychange', this.onLiveReconnectAvailable);
        this.unsubscribePlaybackDiagnostics();
        this.stopPlaybackDiagnosticTimer();
        releasePlaybackSessionId(this.playbackSessionId);
        this.playbackSessionId = null;
        document.removeEventListener('epgstation-shortcut-help', this.shortcutHelpListener);
        this.$el.removeEventListener('click', this.onPlayerClickCapture, true);
        this.documentPipController?.dispose();
        this.mediaSessionController?.dispose();
        this.wakeLockController?.dispose();
        this.keyboardShortcutController?.dispose();
        this.mediaSessionController = null;
        this.wakeLockController = null;
        this.documentPipController = null;
        this.keyboardShortcutController = null;
        setCurrentPlaybackProvider(null);
        this.stopPlaybackStallMonitor();
        this.savePlaybackPositionWithBeacon();
        document.removeEventListener('webkitfullscreenchange', this.fullScreenListener, false);
        document.removeEventListener('mozfullscreenchange', this.fullScreenListener, false);
        document.removeEventListener('MSFullscreenChange', this.fullScreenListener, false);
        document.removeEventListener('fullscreenchange', this.fullScreenListener, false);
        this.syncNativeFullscreen(false);
        window.removeEventListener('pagehide', this.pageHideListener, false);
        document.removeEventListener('visibilitychange', this.visibilityChangeListener, false);
    }

    /**
     * fullscreen の状態が変化したときに呼ばれる (モバイル端末での画面回転ロック用)
     */
    private async fullscreenChange(): Promise<void> {
        this.syncNativeFullscreen(this.checkFullscreen());

        if (this.isEnabledRotation === false) {
            return;
        }

        const isFullscreen = this.checkFullscreen();

        try {
            if (isFullscreen === true) {
                if (this.isLandscape() === false) {
                    await (window.screen as any).orientation.lock('landscape');
                }
            } else {
                await (window.screen as any).orientation.lock('natural');
            }
        } catch (err) {
            console.error(err);
        }
    }

    private checkFullscreen(): boolean {
        return !!(
            (document as any).fullScreen ||
            (document as any).webkitIsFullScreen ||
            (document as any).mozFullScreen ||
            (document as any).msFullscreenElement ||
            (document as any).fullscreenElement
        );
    }

    /**
     * 回転状態か？
     * @return boolean true で回転状態
     */
    private isLandscape(): boolean {
        return !this.isEnabledRotation || (window.screen as any).orientation.angle !== 0;
    }

    /** 再生遷移 (シーク・画質切替) 中の停滞判定を一時停止する。 */
    public onPlaybackTransition(): void {
        if (this.resumeApplied === false) this.resumePositionInvalidated = true;
        this.resumePositionGeneration++;
        this.suppressPlaybackStallDetection();
    }

    // 読み込み中
    public onWaiting(): void {
        this.bindLivePluginEvents();
        this.playbackFreezeHealthyState = null;
        this.isLoading = true;
        this.markWaiting(true);
        this.observePlaybackStall('waiting');
    }

    // 読み込み完了
    public onLoadeddata(): void {
        this.isLoading = false;
        if (!this.isWebPlayer()) this.markWaiting(false);
        this.observeDiagnosticProgress();
    }

    // 再生可能
    public onCanplay(): void {
        this.bindLivePluginEvents();
        this.applyResumeIntent();
        // 自動再生しない WebView では、再生ボタンを待つ映像は pause イベントを出さない。
        // 停止として伝えないと、退避で背景音声が始まり、復帰時に勝手に再生される
        if (this.getHtmlVideo()?.paused === true) this.scheduleWebPlayerPause();
        this.isLoading = false;
        this.observeDiagnosticProgress();
        // 固まり復旧で作り直した映像が再生可能になった (次の復旧判定を許す)
        if (this.playbackFreezeSwitchId !== null && this.getVideo()?.isQualitySwitchReady(this.playbackFreezeSwitchId) === true) {
            this.playbackFreezeRecoveringUntil = 0;
            this.playbackFreezeSwitchId = null;
            this.playbackFreezeRetryKind = null;
        }
        this.observePlaybackStall('timeupdate');
        this.applyDataBroadcastingControl();
        this.closeDocumentPipIfPlayerChanged();
        void this.applyResumePosition();
        this.$emit('canplay');
    }

    /** DPlayer のカメラボタンから届いたキャプチャ要求を親へ中継する。 */
    public onScreenshotRequest(request: ScreenshotRequest): void {
        if (this.isExternalDlnaPlayback === true) {
            this.snackbarState.open({ color: 'info', text: '外部録画のキャプチャは未対応です' });
            return;
        }
        this.$emit('screenshotRequest', request);
    }

    /** データ放送機能・表示状態の変更を DPlayer 操作バーへ反映する。 */
    @Watch('dataBroadcastingAvailable')
    @Watch('dataBroadcastingEnabled')
    public applyDataBroadcastingControl(): void {
        // BML は映像要素を自分の中へ移すため、Document PiP で映像を持ち出している間は先に戻す
        if (this.dataBroadcastingEnabled === true) this.documentPipController?.close();
        const video = this.getVideo();
        if (video === null) return;
        video.setDataBroadcastingControl(this.dataBroadcastingAvailable, this.dataBroadcastingEnabled, () => {
            this.$emit('dataBroadcastingToggle');
        });
    }

    // 実況コメント (弾幕として描画したものを視聴画面の右パネルへ中継する)
    public onJikkyoComment(comment: JikkyoComment): void {
        this.$emit('jikkyoComment', comment);
    }

    /** 過去ログ取得失敗を視聴画面へ中継する。再生エラーにはしない。 */
    public onJikkyoError(message: string): void {
        // 実況の失敗は映像の状態表示には出さず、診断の履歴 (詳細統計・コピー) にだけ残す
        this.recordClientDiagnostic(
            {
                errorCode: 'JIKKYO_CONNECTION_FAILED',
                origin: 'jikkyo',
                severity: 'warning',
                certainty: 'likely',
                message,
                recoverable: true,
                retryable: false,
                resolved: false,
            },
            Date.now(),
        );
        this.$emit('jikkyoError', message);
    }

    // 直前の timeupdate 時点の再生位置 (秒)。データ放送のシーク検知に使う
    private lastPlaybackTimeSec: number | null = null;
    // この秒数を超える再生位置の飛びをシークとみなす (通常再生の timeupdate は数百ms〜数秒間隔の連続増加のため)
    private readonly dataBroadcastingSeekThresholdSec = 3;

    public onTimeupdate(): void {
        // 直接配信のライブは停滞監視が無いため、作り直した映像が進んだことをここで確かめる
        if (this.liveRetryActive && this.liveRetryAttempt > 0 && this.videoParam.type === 'Normal' && this.videoParam.isLive === true) {
            const video = this.getHtmlVideo();
            if (video !== null && video !== this.liveRetryOldVideo && !video.paused && video.readyState >= 3) this.cancelLiveReconnect();
        }
        if (this.liveRetryActive) this.observeLiveRetryProgress();
        if (this.videoParam?.type === 'Normal' && this.videoParam.isLive === true && (this.getHtmlVideo()?.currentTime ?? 0) > 0) this.liveDirectPlayed = true;
        this.observePlaybackStall('timeupdate');
        this.observeDiagnosticProgress();
        this.emitRemainingTime();
        this.mediaSessionController?.updatePositionState();
        this.checkDataBroadcastingSeek();
        if (this.resumeReady === false) return;
        if (Date.now() - this.lastSavedAt >= 10000) void this.savePlaybackPosition();
        const video = this.getVideo();
        if (video !== null) {
            const duration = video.getDuration();
            if (Number.isFinite(duration) && duration > 0) this.$emit('playbackPosition', { position: video.getCurrentTime(), duration });
        }
    }

    private cancelWebPlayerPause(): void {
        if (this.webPlayerPauseTimer !== undefined) window.clearTimeout(this.webPlayerPauseTimer);
        this.webPlayerPauseTimer = undefined;
    }

    private resetWebPlayerPause(): void {
        this.cancelWebPlayerPause();
        backgroundAudioSession.setPlaybackPaused(false);
    }

    private scheduleWebPlayerPause(): void {
        this.cancelWebPlayerPause();
        if (!isNativeApp() || !this.isWebPlayer() || document.visibilityState !== 'visible') return;
        const video = this.getHtmlVideo();
        if (video === null) return;
        // 非表示の直前に OS が止めた場合は、背景音声を抑止しない。
        this.webPlayerPauseTimer = window.setTimeout(() => {
            this.webPlayerPauseTimer = undefined;
            if (document.visibilityState !== 'visible' || this.getHtmlVideo() !== video || !video.paused) return;
            // 通知済みの停止を、直後の非表示で OS による停止へ戻さない。
            this.liveUnmarkedPauseAt = null;
            backgroundAudioSession.setPlaybackPaused(true);
        }, 500);
    }

    public onPause(): void {
        // 直接配信の終端は ended の前に pause が届く。利用者の一時停止にしない
        if (this.videoParam?.type === 'Normal' && this.videoParam.isLive === true && this.getHtmlVideo()?.ended === true) return;
        // 切替中に DPlayer が旧 video を停止した場合と、利用者の一時停止を区別する。
        const marked = Date.now() < this.livePauseIntentUntil;
        if (!this.liveRetryActive || marked) {
            if (!marked && document.visibilityState === 'hidden') {
                this.liveSystemPaused = true;
            } else {
                this.liveUserPaused = true;
                this.liveUnmarkedPauseAt = marked ? null : Date.now();
                this.scheduleWebPlayerPause();
                this.cancelLiveReconnect();
            }
        }
        this.playbackFreezeHealthyState = null;
        void this.savePlaybackPosition();
        this.emitPlaybackPosition();
        this.syncPlaybackState(false);
    }

    private emitPlaybackPosition(): void {
        const video = this.getVideo();
        if (video === null) return;
        const duration = video.getDuration();
        if (Number.isFinite(duration) && duration > 0) this.$emit('playbackPosition', { position: video.getCurrentTime(), duration });
    }

    /**
     * 再生停滞を定期観測する。
     * 自動画質はバッファ枯渇による画質降格のため、手動画質は映像の固まりからの復旧のために動かす。
     */
    private startPlaybackStallMonitor(): void {
        this.stopPlaybackStallMonitor();
        if (this.autoPlayback === false && canRecoverPlaybackFreeze(this.videoParam.type) === false) return;
        this.playbackStallTimerId = window.setInterval(() => {
            this.observePlaybackStall('poll');
        }, VideoContainer.PLAYBACK_STALL_POLL_INTERVAL_MS);
    }

    private stopPlaybackStallMonitor(): void {
        if (typeof this.playbackStallTimerId !== 'undefined') {
            window.clearInterval(this.playbackStallTimerId);
            this.playbackStallTimerId = undefined;
        }
        this.releasePlaybackFrameProbe();
    }

    /**
     * requestVideoFrameCallback の購読を、現在の video 要素へ付け替える。
     * 作り直しで video 要素が変わったときは古い購読を解除してから付け直す。
     * @param video: HTMLVideoElement 監視対象の video 要素
     */
    private ensurePlaybackFrameProbe(video: HTMLVideoElement): void {
        const probe = this.playbackFrameProbe;
        if (probe.element === video) return;

        this.releasePlaybackFrameProbe();
        probe.element = video;
        if (typeof video.requestVideoFrameCallback !== 'function') return;
        probe.handle = video.requestVideoFrameCallback(this.onPlaybackVideoFrame);
    }

    /** requestVideoFrameCallback の購読を解除する。監視停止・破棄・要素の付け替え時に呼ぶ。 */
    private releasePlaybackFrameProbe(): void {
        const probe = this.playbackFrameProbe;
        if (probe.element !== null && probe.handle !== null && typeof probe.element.cancelVideoFrameCallback === 'function') {
            probe.element.cancelVideoFrameCallback(probe.handle);
        }
        probe.element = null;
        probe.handle = null;
        probe.presentedFrames = null;
    }

    /**
     * 表示フレームが描画されるたびに呼ばれ、表示フレーム数を記録して次の購読を登録する。
     * @param _now: number 描画時刻 (未使用)
     * @param metadata: { presentedFrames?: number } 描画時のフレーム情報
     */
    private onPlaybackVideoFrame(_now: number, metadata: { presentedFrames?: number }): void {
        const probe = this.playbackFrameProbe;
        if (probe.element === null) return;
        if (typeof metadata.presentedFrames === 'number') probe.presentedFrames = metadata.presentedFrames;
        if (this.liveRetryActive && probe.element !== this.liveRetryOldVideo && this.liveRetryAttempt > 0) this.cancelLiveReconnect();
        probe.handle = probe.element.requestVideoFrameCallback(this.onPlaybackVideoFrame);
    }

    /**
     * 復号済みフレーム数を返す。getVideoPlaybackQuality が無い Safari は webkitDecodedFrameCount を使う。
     * @param video: HTMLVideoElement
     * @return number | null 取得できないときは null
     */
    private static readDecodedFrameCount(video: HTMLVideoElement): number | null {
        try {
            if (typeof video.getVideoPlaybackQuality === 'function') {
                const count = video.getVideoPlaybackQuality().totalVideoFrames;
                if (Number.isFinite(count)) return count;
            }
            const webkitCount = (video as unknown as { webkitDecodedFrameCount?: unknown }).webkitDecodedFrameCount;
            return typeof webkitCount === 'number' && Number.isFinite(webkitCount) ? webkitCount : null;
        } catch {
            return null;
        }
    }

    private suppressPlaybackStallDetection(durationMs: number = VideoContainer.PLAYBACK_STALL_TRANSITION_GRACE_MS): void {
        this.playbackStallSamples = [];
        this.liveUnderrunSince = null;
        this.playbackThroughputSamples = [];
        this.lastStallCurrentTime = null;
        this.playbackFreezeHealthyState = null;
        this.playbackStallSuppressedUntil = Date.now() + durationMs;
    }

    private resetPlaybackStallDetection(graceMs: number): void {
        this.playbackStallSamples = [];
        this.liveUnderrunSince = null;
        this.playbackThroughputSamples = [];
        this.lastStallCurrentTime = null;
        this.playbackFreezeHealthyState = null;
        this.playbackStallSuppressedUntil = Date.now() + graceMs;
    }

    /** Resource Timing API から現在の配信セグメント/パートの取得実績を集める。 */
    private getPlaybackThroughputSamples(): PlaybackThroughputSample[] {
        const result = [...this.playbackThroughputSamples];
        if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') return result;

        let entries: PerformanceEntry[];
        try {
            entries = performance.getEntriesByType('resource');
        } catch {
            // Resource Timing が制限された Safari / cross-origin 環境では帯域推定を使わず、
            // 停滞判定後の通常の1段 fallbackへ戻す。
            return result;
        }
        for (const entry of entries) {
            const resource = entry as PerformanceResourceTiming;
            if (resource.name.includes('/streamfiles/') === false || /\.(?:m4s|ts)(?:[?#]|$)/u.test(resource.name) === false) {
                continue;
            }
            const bytes = resource.transferSize > 0 ? resource.transferSize : resource.encodedBodySize;
            if (bytes <= 0 || resource.duration <= 0) continue;
            result.push({
                at: performance.timeOrigin + resource.startTime + resource.duration,
                bytes,
                durationMs: resource.duration,
            });
        }

        return result;
    }

    /** mpegts.js の連続配信速度を Resource Timing と同じ形式で蓄積する。 */
    private recordPlaybackThroughputSample(at: number): void {
        const statistics = (this.getPlaybackDPlayer() as any)?.plugins?.mpegts?.statisticsInfo;
        const speedKbPerSecond = Number(statistics?.speed);
        if (Number.isFinite(speedKbPerSecond) === false || speedKbPerSecond <= 0) return;
        if (this.playbackThroughputSamples.some(sample => sample.at === at)) return;

        this.playbackThroughputSamples.push({
            at,
            // mpegts.js の speed は KB/s。durationMs=1000 で kbps へ換算できる。
            bytes: speedKbPerSecond * 1024,
            durationMs: 1000,
        });
        if (this.playbackThroughputSamples.length > 60) this.playbackThroughputSamples.shift();
    }

    /**
     * video 要素の実測値を停滞判定へ渡す。
     * `seeking` / 非表示タブは回線不足と区別し、復帰後に再観測する。
     */
    private observePlaybackStall(event: PlaybackFreezeSample['event']): void {
        // 監視を始めていない (読み込み前・破棄後) ときは観測しない
        if (this.playbackStallTimerId === undefined) return;
        const checkNow = Date.now();
        if (event === 'poll' && this.playbackFreezeRecoveringUntil > 0 && checkNow >= this.playbackFreezeRecoveringUntil) {
            const id = this.playbackFreezeSwitchId;
            this.playbackFreezeRecoveringUntil = 0;
            this.playbackFreezeSwitchId = null;
            const target = this.getVideo();
            const activeId = target?.getActiveQualitySwitchId() ?? null;
            if (id !== null && activeId !== null && activeId !== id) {
                this.playbackFreezeRetryKind = null;
                return;
            }
            if (id !== null && activeId === id) target?.cancelQualitySwitch(id);
            this.playbackFreezeCooldownUntil = checkNow;
            if (this.playbackFreezeRetryKind !== null) this.recoverPlaybackFreeze(this.playbackFreezeRetryKind, checkNow);
        }
        if (document.visibilityState === 'hidden') {
            // 非表示中はブラウザーが video の進行を止めるため、回線不足の観測値を捨てる。
            this.playbackFreezeHealthyState = null;
            this.wasPlaybackTabHidden = true;
            this.playbackStallSamples = [];
            this.playbackThroughputSamples = [];
            this.lastStallCurrentTime = null;
            return;
        }
        if (this.wasPlaybackTabHidden === true) {
            this.wasPlaybackTabHidden = false;
            this.suppressPlaybackStallDetection();
            return;
        }
        const video = this.getPlaybackDPlayer()?.video;
        if (video === null || typeof video === 'undefined' || Number.isFinite(video.currentTime) === false) return;

        const now = Date.now();
        this.recordPlaybackThroughputSample(now);
        this.checkClientFreezeRecovered(video, now);
        if (this.liveRetryActive && this.liveRetryAttempt > 0 && video !== this.liveRetryOldVideo && typeof video.requestVideoFrameCallback !== 'function') {
            const count = VideoContainer.readDecodedFrameCount(video);
            if (this.liveDecodedVideo !== video) { this.liveDecodedVideo = video; this.liveDecodedBaseline = count; }
            else if (count !== null && this.liveDecodedBaseline !== null && count > this.liveDecodedBaseline) this.cancelLiveReconnect();
            else if (this.liveDecodedBaseline === null) this.liveDecodedBaseline = count;
        }
        if (video.seeking === true) {
            this.suppressPlaybackStallDetection();
            return;
        }

        const currentTime = video.currentTime;
        if (this.lastStallCurrentTime !== null && Math.abs(currentTime - this.lastStallCurrentTime) > 2) {
            // VirtualTimeline のシークやライブ端への追従を、5 秒無進行として数えない。
            this.suppressPlaybackStallDetection();
            this.lastStallCurrentTime = currentTime;
            return;
        }
        this.lastStallCurrentTime = currentTime;

        if (this.playbackFrameProbe.element !== null && this.playbackFrameProbe.element !== video) {
            this.suppressPlaybackStallDetection();
        }
        this.ensurePlaybackFrameProbe(video);
        let bufferedAhead: number | null = null;
        try {
            bufferedAhead = getPlaybackBufferedAhead(video.buffered, currentTime);
        } catch {
            // SourceBuffer の更新中に取得できない場合は不明として扱う。
        }
        const previousSample = this.playbackStallSamples.at(-1);
        this.playbackStallSamples = appendPlaybackFreezeSample(this.playbackStallSamples, {
            at: now,
            currentTime,
            bufferedAhead,
            paused: video.paused === true,
            seeking: false,
            readyState: video.readyState,
            hidden: false,
            hasVideoTrack: video.videoWidth > 0 && video.videoHeight > 0,
            totalVideoFrames: VideoContainer.readDecodedFrameCount(video),
            presentedFrames: this.playbackFrameProbe.presentedFrames,
            event,
        });
        if (now < this.playbackStallSuppressedUntil) {
            this.playbackFreezeHealthyState = null;
            return;
        }

        this.liveUnderrunSince = updateLiveUnderrunSince(this.liveUnderrunSince, {
            at: now, currentTime, previousCurrentTime: previousSample?.currentTime,
            bufferedAhead, paused: video.paused, readyState: video.readyState,
        });
        const decision = classifyPlaybackFreeze(this.playbackStallSamples, now);
        if (event === 'poll') {
            const healthy = updatePlaybackFreezeHealthyPlayback(this.playbackFreezeHealthyState, {
                at: now, currentTime, kind: decision.kind, paused: video.paused, seeking: video.seeking,
                hidden: false, readyState: video.readyState,
            });
            this.playbackFreezeHealthyState = healthy.state;
            if (healthy.reset) this.resetPlaybackFreezeRecovery();
        }
        if (decision.kind === 'buffer-underrun') {
            if (this.isLiveWebPlayback()) {
                this.requestLiveReconnect('buffer-underrun', undefined, now - (this.liveUnderrunSince ?? now));
                return;
            }
            // 前方バッファ枯渇は従来どおり、おまかせ時だけ画質を1段降格する
            if (this.autoPlayback === true && now >= this.playbackStallCooldownUntil) {
                this.playbackStallCooldownUntil = now + VideoContainer.PLAYBACK_STALL_COOLDOWN_MS;
                this.tryFallback(new Error(`再バッファリング (${decision.reason})`), true);
                this.resetPlaybackStallDetection(VideoContainer.PLAYBACK_STALL_TRANSITION_GRACE_MS);
            }
            return;
        }
        if (decision.kind === 'buffered-freeze' || decision.kind === 'video-frozen') {
            this.markClientFrozen(decision.kind, now, video);
            if (this.isLiveWebPlayback()) {
                this.requestLiveReconnect('frame-stalled');
                return;
            }
            this.recoverPlaybackFreeze(decision.kind, now);
        }
    }

    /**
     * 映像の固まり (バッファはあるのに再生が進まない / 音声だけ進んで映像が止まる) から復旧する。
     * 1 回目の buffered-freeze は微小シークを試し、それ以外は同一画質のまま作り直す。
     * 画質は変えない (手動画質でも同じ)。上限を超えたら自動復旧を止めて snackbar で知らせる。
     * @param kind: 'buffered-freeze' | 'video-frozen' 検出された固まりの種類
     * @param now: number 判定時刻 (ms)
     */
    private recoverPlaybackFreeze(kind: Extract<PlaybackFreezeKind, 'buffered-freeze' | 'video-frozen'>, now: number): void {
        if (canRecoverPlaybackFreeze(this.videoParam.type) === false) return;
        if (this.playbackFreezeGaveUp === true) return;
        if (now < this.playbackFreezeCooldownUntil || now < this.playbackFreezeRecoveringUntil) return;

        const decision = decidePlaybackFreezeRecovery(kind, this.playbackFreezeRecoveryState, now);
        this.playbackFreezeRecoveryState = decision.state;
        if (decision.action === 'give-up') {
            this.playbackFreezeGaveUp = true;
            console.error(`映像の固まりから回復できなかったため、自動復旧を停止します (${kind})`);
            this.snackbarState.open({
                color: 'error',
                text: '映像が固まり、自動では回復できませんでした。画質を選び直すか、画面を再読み込みしてください。',
                timeout: 8000,
            });
            return;
        }

        this.playbackFreezeCooldownUntil = now + VideoContainer.PLAYBACK_FREEZE_COOLDOWN_MS;
        if (decision.action === 'nudge') {
            const video = this.getPlaybackDPlayer()?.video;
            if (typeof video !== 'undefined' && Number.isFinite(video.currentTime)) {
                video.currentTime = video.currentTime + PLAYBACK_FREEZE_NUDGE_SEC;
            }
            this.suppressPlaybackStallDetection(VideoContainer.PLAYBACK_STALL_TRANSITION_GRACE_MS);
            return;
        }

        // 同一画質の作り直し。画質切替と同じ経路 (URL 解決 → DPlayer の切替) を使い、再生位置も切替と同じく引き継ぐ。
        const video = this.getVideo();
        const started = video !== null && typeof video.reloadCurrentQuality === 'function' && video.reloadCurrentQuality();
        this.playbackFreezeRetryKind = kind;
        if (started === false) {
            this.playbackFreezeRecoveringUntil = now + VideoContainer.PLAYBACK_FREEZE_COOLDOWN_MS;
            return;
        }
        this.playbackFreezeSwitchId = video.getActiveQualitySwitchId();
        this.playbackFreezeRecoveringUntil = now + VideoContainer.PLAYBACK_FREEZE_RELOAD_GUARD_MS;
        this.suppressPlaybackStallDetection(VideoContainer.PLAYBACK_STALL_STARTUP_GRACE_MS);
    }

    /**
     * データ放送 (BML) レイヤーが録画ファイル内のバイト位置を再計算すべきタイミング (シーク) を検知して親へ通知する。
     * レジューム適用直後 (再生開始位置の確定) も対象に含める
     */
    private checkDataBroadcastingSeek(): void {
        const video = this.getVideo();
        if (video === null) return;
        this.checkDataBroadcastingSeekAt(video.getCurrentTime());
    }

    /** 再生位置が大きく動いた (シーク・レジューム適用) ら、データ放送の再接続を親へ頼む */
    private checkDataBroadcastingSeekAt(current: number): void {
        if (this.lastPlaybackTimeSec === null || Math.abs(current - this.lastPlaybackTimeSec) > this.dataBroadcastingSeekThresholdSec) {
            this.$emit('dataBroadcastingSeek', current);
        }
        this.lastPlaybackTimeSec = current;
    }

    public onEnded(): void {
        if (this.isLiveDirectPlayback()) {
            this.requestLiveReconnect('stream-ended');
            return;
        }
        void this.savePlaybackPosition();
        this.syncPlaybackState(false);
        this.$emit('ended');
    }

    /**
     * 再生終了までの残り秒数を親コンポーネントへ通知する (連続再生のカウントダウン表示用)
     */
    private emitRemainingTime(): void {
        const video = this.getVideo();
        if (video === null) return;
        const duration = video.getDuration();
        if (duration <= 0) return;
        this.$emit('remainingTime', Math.max(0, duration - video.getCurrentTime()));
    }

    /**
     * 保存できる再生位置へ丸める。
     * ストリーミング再生ではシーク中に getCurrentTime() が負を返すことがあり、
     * そのまま送ると API のスキーマ (position は 0 以上) に弾かれて
     * 視聴位置が保存されなくなる
     * @param video: 動画コンポーネント
     * @param duration: number 動画の長さ (秒)
     * @return number
     */
    private static normalizePosition(current: number, duration: number): number {
        if (Number.isFinite(current) === false) return 0;

        return Math.min(Math.max(0, current), duration);
    }

    public async savePlaybackPosition(): Promise<void> {
        // レジューム適用が完了する前に保存すると position≈0 で履歴を上書きしてしまうため抑止する
        if (this.resumeReady === false) return;
        const id = this.getVideoFileId();
        const video = this.getVideo();
        if (id === null) return;
        const duration = this.nativePosition?.duration ?? video?.getDuration() ?? 0;
        if (Number.isFinite(duration) === false || duration <= 0) return;
        const position = VideoContainer.normalizePosition(this.nativePosition?.position ?? video?.getCurrentTime() ?? 0, duration);
        this.lastSavedAt = Date.now();
        await this.videoApi.savePlaybackPosition(id, { position: position, duration }).catch(console.error);
    }

    private savePlaybackPositionWithBeacon(): void {
        const id = this.getVideoFileId();
        const video = this.getVideo();
        // 再開位置の適用前 (currentTime≈0) に離脱しても、保存済みの視聴位置を上書きしない
        if (id === null || this.resumeReady === false) return;
        const duration = this.nativePosition?.duration ?? video?.getDuration() ?? 0;
        if (Number.isFinite(duration) === false || duration <= 0) return;
        this.videoApi.savePlaybackPositionWithBeacon(id, {
            position: VideoContainer.normalizePosition(this.nativePosition?.position ?? video?.getCurrentTime() ?? 0, duration),
            duration: duration,
        });
    }

    private async applyResumePosition(): Promise<void> {
        if (this.resumeApplied) return;
        this.resumeApplied = true;
        const video = this.getVideo();
        if (video === null) {
            this.resumeReady = true;

            return;
        }
        const id = this.getVideoFileId();
        if (this.nativeFallback && this.nativeInitialPosition > 0) {
            video.setCurrentTime(this.nativeInitialPosition);
            this.resumeReady = true;
            return;
        }
        // 配信では初期位置から既に開始しているため、履歴による再シークを行わない。
        if ((this.videoParam.type === 'RecordedHLS' || this.videoParam.type === 'RecordedStreaming') && typeof this.videoParam.playPosition === 'number') {
            this.resumeReady = true;
            return;
        }
        // 視聴 URL で位置が指定された通常の録画は、視聴位置の履歴より優先する (長さの範囲外は無視して従来どおり)
        const requestedPosition = this.videoParam.type === 'Normal' && 'playPosition' in this.videoParam ? this.videoParam.playPosition : undefined;
        if (typeof requestedPosition === 'number' && isRequestedPlayPositionInRange(requestedPosition, video.getDuration())) {
            video.setCurrentTime(requestedPosition);
            this.resumeReady = true;
            return;
        }
        if (id === null) {
            const position = 'playPosition' in this.videoParam ? this.videoParam.playPosition : undefined;
            if (typeof position === 'number' && position > 0) video.setCurrentTime(position);
            this.resumeReady = true;
            return;
        }
        try {
            const generation = this.resumePositionGeneration;
            const history = await this.videoApi.getPlaybackPosition(id).catch(() => null);
            if (this.resumePositionInvalidated === true || generation !== this.resumePositionGeneration) return;
            if (history !== null && history.status !== 'watched' && history.position > 0) video.setCurrentTime(history.position);
        } finally {
            this.resumeReady = true;
        }
    }

    /**
     * データ放送 (BML) 機能の初期化に必要な DPlayer インスタンスと接続パラメータを返す
     * どちらも揃わない (video 未生成・当該 video が非対応) 場合は null
     * @return { dp: DPlayer; param: DataBroadcastingConnectParam } | null
     */
    public getDataBroadcastingContext(): { dp: DataBroadcastingPlayer; param: DataBroadcastingConnectParam; getBroadcastTime: () => number | null } | null {
        // ネイティブプレイヤー (映像は WebView の背面) のときは、DPlayer の代わりに NativeVideo の窓口を渡す
        const native = this.$refs.nativeVideo as InstanceType<typeof NativeVideo> | undefined;
        if (native !== undefined && (this.nativeLiveSource !== null || this.nativeRecordedSource !== null)) {
            const context = native.getDataBroadcastingContext();

            return context === null ? null : { dp: context.host, param: context.param, getBroadcastTime: context.getBroadcastTime };
        }

        const video = this.getVideo();
        if (video === null) return null;

        const dp = video.getDPlayer();
        const param = video.getDataBroadcastingParam();
        if (dp === null || param === null) return null;

        return { dp, param, getBroadcastTime: () => video.getDataBroadcastingTime() };
    }

    private getVideo(): BaseVideo | null {
        return (this.$refs.video as BaseVideo | undefined) ?? null;
    }

    /**
     * 映像コンポーネントの play イベント。再生状態を OS 側と画面スリープ抑止へ伝える
     */
    public onPlayerPlay(): void {
        this.resetWebPlayerPause();
        this.liveUserPaused = false;
        this.liveSystemPaused = false;
        this.liveUnmarkedPauseAt = null;
        if (this.liveStreamLostWhilePaused) {
            this.liveStreamLostWhilePaused = false;
            this.requestLiveReconnect('hls-fatal');
        }
        if (this.isLoading === true) this.markWaiting(true);
        this.syncPlaybackState(true);
    }

    /**
     * 再生状態 (再生中 / 停止) を Media Session と画面スリープ抑止へ反映する。ネイティブ・非対応では何もしない
     * @param playing 再生中なら true
     */
    private syncPlaybackState(playing: boolean): void {
        this.mediaSessionController?.setPlaying(playing);
        this.wakeLockController?.setPlaying(playing);
    }

    /**
     * Media Session・画面スリープ抑止・Document PiP を生成する。
     * コントローラー自身がネイティブ・非対応のとき何もしない (isNative / 機能検出)
     */
    private setupMediaPlaybackIntegration(): void {
        const isNative = isNativeApp();
        this.mediaSessionController = markRaw(
            new MediaSessionController({
                kind: this.isLivePlayback() ? 'live' : 'recorded',
                isNative,
                mediaSession: getBrowserMediaSession(),
                MediaMetadataConstructor: typeof MediaMetadata === 'undefined' ? null : MediaMetadata,
                handlers: {
                    play: (): void => {
                        void this.getVideo()?.play();
                    },
                    pause: (): void => {
                        this.livePauseIntentUntil = Date.now() + 1000;
                        this.getVideo()?.pause();
                    },
                    seekBy: (offsetSeconds: number): void => {
                        const video = this.getVideo();
                        if (video !== null) video.setCurrentTime(Math.max(0, video.getCurrentTime() + offsetSeconds));
                    },
                    seekTo: (seconds: number): void => {
                        this.getVideo()?.setCurrentTime(seconds);
                    },
                },
                // 動画全体の時間軸 (VirtualTimeline 側の値)。video.duration は使わない
                getPosition: (): number => this.getVideo()?.getCurrentTime() ?? 0,
                getDuration: (): number => this.getVideo()?.getDuration() ?? 0,
            }),
        );
        this.wakeLockController = markRaw(new WakeLockController({ isNative, wakeLock: getBrowserWakeLock(), document }));
        this.documentPipController = markRaw(
            new DocumentPipController({
                isNative,
                api: getBrowserDocumentPictureInPicture(),
                sourceDocument: document,
                isBlocked: (): boolean => this.dataBroadcastingEnabled === true,
                // PiP 窓の中でもキー操作を効かせるため、窓の document へ listener を付け替える
                onDocumentChanged: (doc: Document | null): void => {
                    this.keyboardShortcutController?.attachPictureInPictureDocument(doc);
                },
                onClosed: (): void => {
                    this.documentPipState.player = null;
                },
            }),
        );
        this.keyboardShortcutController = markRaw(
            new KeyboardShortcutController({
                kind: this.isLivePlayback() ? 'live' : 'recorded',
                // 端末設定 (既定 ON)。設定値は毎回読む。ネイティブ (Capacitor) の映像は DPlayer ではないため対象外
                isEnabled: (): boolean => this.isKeyboardShortcutEnabled(),
                handlers: this.createKeyboardShortcutHandlers(),
            }),
        );
        this.keyboardShortcutController.attach(document);
        // 録画の再生中だけ、同じ話数の別録画へ切り替えるときの再生位置を NextUp が読めるようにする
        setCurrentPlaybackProvider(this.isLivePlayback() ? null : (): CurrentPlaybackSnapshot | null => this.readCurrentPlaybackSnapshot());
        this.updateMediaSessionMetadata();
        this.onNextEpisodeAvailabilityChanged();
        void this.onMediaRecordedIdChanged();
    }

    /**
     * キーボードショートカットの処理を映像・PiP・字幕などの既存処理へ結び付ける
     * @return KeyboardShortcutHandlers
     */
    private createKeyboardShortcutHandlers(): KeyboardShortcutHandlers {
        return {
            // K: 再生 / 一時停止 (Space と同じ)
            togglePlay: (): void => {
                const nativeAdapter = this.getNativePlaybackAdapter();
                if (nativeAdapter !== null) {
                    nativeAdapter.togglePlay();
                    return;
                }
                const base = this.getVideo();
                const el = this.getHtmlVideo();
                if (base === null || el === null) return;
                if (el.paused) void base.play();
                else { this.livePauseIntentUntil = Date.now() + 1000; base.pause(); }
            },
            // M: ミュート (Q と同じ)
            toggleMute: (): void => {
                if (this.isWebPlayer() === false) {
                    (this.$refs.nativeVideo as { toggleMute?: () => void } | undefined)?.toggleMute?.();
                    return;
                }
                const el = this.getHtmlVideo();
                if (el !== null) el.muted = !el.muted;
            },
            // P: PiP (E と同じ)
            togglePip: (): void => this.toggleKeyboardPip(),
            // N: 次の話 (録画のみ。Media Session の nexttrack と同じ)
            nextEpisode: (): void => {
                if (this.isLivePlayback() === false && this.hasNextEpisode === true) this.$emit('nextEpisode');
            },
        };
    }

    /**
     * キーボードショートカット (別名) を使う設定か。既定 ON
     * @return boolean
     */
    private isKeyboardShortcutEnabled(): boolean {
        return container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().isEnableKeyboardShortcut !== false;
    }

    /**
     * P キー: Document PiP を開いていれば閉じ、設定が有効なら専用窓を開く。それ以外は DPlayer の PiP ボタンに任せる
     */
    private toggleKeyboardPip(): void {
        // ネイティブは Document PiP を使えない。端末の PiP (操作バーと同じ) へ回す
        if (this.isWebPlayer() === false) {
            (this.$refs.nativeVideo as { enterPip?: () => void } | undefined)?.enterPip?.();
            return;
        }
        const pip = this.documentPipController;
        if (pip !== null && pip.isOpen() === true) {
            pip.close();
            return;
        }
        if (pip !== null && pip.canOpen() === true && container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().isUseDocumentPictureInPicture === true) {
            void this.openDocumentPip();
            return;
        }
        const dp = this.getPlaybackDPlayer() as unknown as { template?: { pipButton?: HTMLElement } } | null;
        dp?.template?.pipButton?.click();
    }

    /**
     * NextUp の話数引き継ぎに渡す再生中の状態。映像が無ければ null
     * @return CurrentPlaybackSnapshot | null
     */
    private readCurrentPlaybackSnapshot(): CurrentPlaybackSnapshot | null {
        const native = this.getNativePlaybackAdapter();
        const base = native ?? this.getVideo();
        if (base === null) return null;
        return { videoFileId: this.getVideoFileId(), position: base.getCurrentTime(), duration: base.getDuration() };
    }

    /** 再生種別がライブか (ライブは seek 系を Media Session に出さない) */
    private isLivePlayback(): boolean {
        return this.videoParam.type === 'LiveHLS' || this.videoParam.type === 'LiveMpegTs';
    }

    /** 番組名・局名を Media Session へ反映する */
    private updateMediaSessionMetadata(): void {
        this.mediaSessionController?.setMetadata({
            title: this.programName === '' ? 'EPGStation' : this.programName,
            artist: this.channelName,
            artworkSrc: this.mediaRecordedId === null ? this.artworkSrc : this.recordedArtworkSrc,
            artworkType: this.isLivePlayback() ? 'image/png' : 'image/jpeg',
        });
    }

    @Watch('programName')
    @Watch('channelName')
    @Watch('artworkSrc')
    public onMediaSessionMetadataChanged(): void {
        this.updateMediaSessionMetadata();
    }

    @Watch('mediaRecordedId')
    public async onMediaRecordedIdChanged(): Promise<void> {
        const request = ++this.artworkRequest;
        const id = this.mediaRecordedId;
        this.recordedArtworkSrc = null;
        this.updateMediaSessionMetadata();
        if (id === null) return;
        try {
            const recorded = await container.get<IRecordedApiModel>('IRecordedApiModel').get(id, false);
            if (request !== this.artworkRequest) return;
            this.recordedArtworkSrc = recorded.thumbnails?.length ? `./api/thumbnails/${recorded.thumbnails[0]}` : null;
            this.updateMediaSessionMetadata();
        } catch {
            // サムネイルが取れない場合も再生を続ける
        }
    }

    @Watch('hasNextEpisode')
    public onNextEpisodeAvailabilityChanged(): void {
        this.mediaSessionController?.setNextTrack(this.hasNextEpisode ? () => this.$emit('nextEpisode') : null);
    }

    /**
     * DPlayer の PiP ボタン (クリック・ホットキー) を捕捉する (キャプチャ段階)。
     * 設定が有効で Document PiP を開けるときだけ横取りし、開けないときは DPlayer 標準の PiP に任せる。
     * @param event クリックイベント
     */
    private onPlayerClickCapture(event: MouseEvent): void {
        const target = event.target;
        if (target instanceof Element && target.closest('.dplayer-play-icon, .dplayer-video-wrap') !== null) {
            this.livePauseIntentUntil = Date.now() + 1000;
        }
        if (!(target instanceof Element) || target.closest('.dplayer-pip-icon') === null) return;
        if (container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().isUseDocumentPictureInPicture !== true) return;
        const pip = this.documentPipController;
        if (pip === null) return;

        // 開いている間のボタンは閉じる操作にする
        if (pip.isOpen() === true) {
            event.stopPropagation();
            event.preventDefault();
            pip.close();
            return;
        }
        if (pip.canOpen() === false) return;

        // DPlayer のボタン個別リスナーへ届かせない (届くと video の標準 PiP が走る)
        event.stopPropagation();
        event.preventDefault();
        void this.openDocumentPip();
    }

    /**
     * 現在のプレイヤーの映像・字幕・実況レイヤーを Document PiP 窓へ移す。開けなければ標準の Video PiP へ戻す
     */
    private async openDocumentPip(): Promise<void> {
        const pip = this.documentPipController;
        const dp = this.getPlaybackDPlayer();
        if (pip === null) return;
        if (dp === null) return;

        const layers = [dp.container.querySelector<HTMLElement>('.dplayer-video-wrap'), dp.container.querySelector<HTMLElement>('.dplayer-danmaku')].filter(
            (layer): layer is HTMLElement => layer !== null,
        );
        const opened = await pip.open({ layers, video: dp.video });
        if (opened === true) {
            this.documentPipState.player = dp;
            return;
        }
        // 開けなかった場合は従来どおり映像要素の標準 PiP を使う
        void dp.video.requestPictureInPicture().catch(() => undefined);
    }

    /**
     * プレイヤーが作り直されたとき Document PiP を閉じる (古いプレイヤーの映像を PiP に残さないため)
     */
    private closeDocumentPipIfPlayerChanged(): void {
        const pip = this.documentPipController;
        if (pip === null || pip.isOpen() === false) return;
        if (this.getPlaybackDPlayer() !== this.documentPipState.player) pip.close();
    }

    /**
     * 停滞監視・固まり復旧の対象になる DPlayer を返す。
     * ネイティブプレイヤー (NativeVideo) は DPlayer を持たないため、メソッドの有無を確かめてから呼ぶ。
     * @return DPlayer | null
     */
    private getPlaybackDPlayer(): DPlayer | null {
        const video = this.getVideo();
        if (video === null || typeof video.getDPlayer !== 'function') return null;

        return video.getDPlayer();
    }
    private getVideoFileId(): number | null {
        return this.playingVideoFileId;
    }
}

export default toNative(VideoContainer);
</script>

<style lang="sass" scoped>
.video-container
    position: relative
    max-width: 100%
    background: black

    &::before
        content: ""
        display: block
        padding-top: 56.25%

    .video-content
        position: absolute
        top: 0
        left: 0
        width: 100%
        height: 100%

    .loading
        z-index: 2
        position: absolute
        height: 100%
        width: 100%
        display: flex
        flex-direction: column
        justify-content: center
        align-items: center
        pointer-events: none

    .video-wrap
        z-index: 1
        position: absolute
        top: 0
        right: 0
        bottom: 0
        left: 0
        margin: auto
        width: 100%
        height: 100%

        .dplayer-wrap
            width: 100%
            height: 100%

    .video-content
        &.is-ipad
            .dplayer-subtitle
                font-size: 26px

        // 外部録画はシーク不可 (Range 非対応)。シークバーのクリック・タップを受けない
        // DPlayer が作る要素は Vue の scoped 属性を持たないため :deep で届かせる
        &.is-seek-locked
            :deep(.dplayer-bar-wrap)
                pointer-events: none

    .playback-status-tools
        position: absolute
        top: 8px
        left: 8px
        z-index: 4

    // 操作 UI と同じく隠す。visibility で押下・フォーカスの対象からも外す (フォーカス保持中は controlsVisible 側で残す)
    .playback-status-tools.is-controls-hidden
        opacity: 0
        visibility: hidden
        pointer-events: none
        transition: opacity 0.2s, visibility 0.2s

    .playback-status-tools
        transition: opacity 0.2s, visibility 0.2s

    .playback-status-toggle
        padding: 2px 8px
        border-radius: 4px
        background: rgba(0, 0, 0, 0.6)
        color: #fff
        font-size: 12px
        border: 1px solid rgba(255, 255, 255, 0.4)
        cursor: pointer

    :deep(.dplayer-data-broadcasting-icon)
        color: inherit
        background: transparent
        border: 0

        &.dplayer-data-broadcasting-enabled
            .dplayer-icon-content
                color: rgb(var(--v-theme-primary))
</style>
