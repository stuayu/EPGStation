<template>
    <div
        class="native-video"
        :class="{ 'native-video-fullscreen': fullscreen }"
        @keydown.esc="exitFullscreen"
        @pointerdown="onPointerActivity"
        @pointermove="onPointerActivity"
        @touchstart.passive="onPointerActivity"
    >
        <!-- データ放送 (BML) の置き場。BML ブラウザはここの先頭へ入り、下の映像枠 (media) を自分の映像領域へ移して縮小表示する -->
        <div ref="bmlWrap" class="native-video-bml-wrap">
            <!--
                映像枠 (media) と中身の配置は、インラインスタイルで持つ。
                BML は閉じた shadow DOM の中へ media を取り込み、そこにはページの CSS が効かないため、
                クラスの CSS に頼ると placeholder が 0x0 になり、ネイティブ映像の矩形も 0 になる。
                BML の既定スタイルは要素の幅・高さを 0 にするため、width / height も明示する。
            -->
            <div ref="media" class="native-video-media" style="position: absolute; inset: 0; width: 100%; height: 100%">
                <div ref="placeholder" class="native-video-placeholder" style="position: absolute; inset: 0; width: 100%; height: 100%; background: transparent" @click="onVideoAreaClick"></div>
                <canvas ref="subtitleCanvas" class="native-video-subtitle" style="position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none" aria-hidden="true"></canvas>
                <canvas ref="danmakuCanvas" style="position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none"></canvas>
            </div>
        </div>
        <div v-show="controlsVisible" class="native-video-mobile-controls" role="group" aria-label="タッチ再生操作"
            @focusin="onInteractionStart" @focusout="onInteractionEnd">
            <v-btn v-if="!isLive && !isExternalSource" icon="mdi-rewind-10" aria-label="10秒戻る" variant="text" color="white" :disabled="!ready" @click="seekBy(-10)"></v-btn>
            <v-btn :icon="showPauseIcon ? 'mdi-pause' : 'mdi-play'" :aria-label="showPauseIcon ? '一時停止' : '再生'"
                variant="text" color="white" :disabled="!ready || ended" @click="togglePlay"></v-btn>
            <v-btn v-if="!isLive && !isExternalSource" icon="mdi-fast-forward-10" aria-label="10秒進む" variant="text" color="white" :disabled="!ready" @click="seekBy(10)"></v-btn>
        </div>
        <NativeVideoControls
            ref="controls"
            :is-live="isLive"
            :is-external="isExternalSource"
            :ready="ready"
            :is-playing="showPauseIcon"
            :ended="ended"
            :capturing="capturing"
            :display-position="displayPosition"
            :total-duration="totalDuration"
            :chapters="chapters"
            :scene-search="sceneSearch"
            :status-text="statusText"
            :stats-text="statsText"
            :buffered-end="bufferedEnd"
            :visible="controlsVisible"
            :reloading="isReloading"
            :cm-ranges="cmRanges"
            :quality-options="qualityOptions"
            :current-quality-mode="effectiveQualityMode"
            :volume="volume"
            :playback-rate="playbackRate"
            :fullscreen="fullscreen"
            :loop="loop"
            :comments-visible="commentsVisible"
            :has-comments="jikkyoChannelId !== null"
            :has-subtitles="subtitleAvailable"
            :subtitles-visible="subtitleVisible"
            :data-broadcasting-available="dataBroadcastingAvailable && nativeDataBroadcastingEnabled"
            :data-broadcasting-enabled="dataBroadcastingEnabled"
            :cm-auto-skip="cmAutoSkip"
            :audio-tracks="audioTracks"
            :audio-track="audioTrack"
            :pip-available="pipAvailable"
            @audio-change="changeAudioTrack"
            @toggle-cm-skip="toggleCmAutoSkip"
            @enter-pip="enterPip"
            @toggle-loop="loop = !loop"
            @toggle-comments="toggleComments"
            @toggle-subtitles="toggleSubtitles"
            @toggle-data-broadcasting="$emit('dataBroadcastingToggle')"
            @volume-change="changeVolume"
            @toggle-mute="toggleMute"
            @sync-live="syncLive"
            @rate-change="changePlaybackRate"
            @toggle-fullscreen="toggleFullscreen"
            @statistics="onShowStatistics"
            @seek="onSeek"
            @toggle-play="togglePlay"
            @capture="captureFrame"
            @reload="retryPlayback"
            @quality-change="$emit('qualityChange', $event)"
            @interaction-start="onInteractionStart"
            @interaction-end="onInteractionEnd"
        />
    </div>
</template>

<script lang="ts">
import './NativeVideo.css';
import type { VideoChapter, VideoSceneSearch } from '../../../../api';
import container from '@/model/ModelContainer';
import IStreamApiModel from '@/model/api/streams/IStreamApiModel';
import IVideoApiModel from '@/model/api/video/IVideoApiModel';
import IRecordedApiModel from '@/model/api/recorded/IRecordedApiModel';
import IScheduleApiModel from '@/model/api/schedule/IScheduleApiModel';
import IChannelModel from '@/model/channels/IChannelModel';
import IVersionState from '@/model/state/version/IVersionState';
import { buildCaptureProgramSnapshot, CaptureProgramSnapshot, createCaptureSnapshot, formatCaptureSoftware, resolveCaptureOutputSettings, resolveRecordedCaptureTime } from '@/util/capture/CaptureManager';
import JikkyoKakologClient from '@/util/JikkyoKakologClient';
import { resolveRecordedJikkyoPlaybackTime } from '../../../../src/util/RecordedJikkyoSync';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { BackgroundAudio } from '@/platform/BackgroundAudio';
import JikkyoCommentClient, { JikkyoComment } from '@/util/JikkyoCommentClient';
import { compileCommentMuteSettings, CompiledCommentMuteSettings } from '@/util/CommentMuteUtil';
import { getJikkyoLiveDelayMs, isJikkyoCommentMuted } from '@/util/JikkyoLiveCommentUtil';
import NativeDanmakuRenderer from '@/util/NativeDanmakuRenderer';
import { describeCaptureError } from '@/util/NativeCaptureErrorUtil';
import { createCaptureFilename } from '../../../../src/util/CaptureUtil';
import { EpgsShare } from '@/platform/EpgsShare';
import { playbackClock, takeDueComments } from '@/util/NativeCommentClock';
import { loadVideoDecoders } from '@/platform/EpgsCodecs';
import {
    getNativeOs,
    getNativeControls,
    enterNativePip,
    selectNativeAudioTrack,
    captureNativeFrame,
    getNativeStats,
    loadNativePlayer,
    getNativeClock,
    onNativePlayerPictureInPicture,
    NativePlayerClock,
    NativePlayerStats,
    NativePlayerError,
    NativePlayerState,
    onNativeClock,
    onNativeTimedMetadata,
    onNativeError,
    onNativeState,
    pauseNativePlayer,
    playNativePlayer,
    releaseNativePlayer,
    seekNativePlayer,
    setNativeFullscreen,
    setNativeRect,
    setNativeRate,
    setNativeVolume,
    syncNativeLive,
} from '@/platform/NativePlayer';
import {
    decideNativeSource,
    formatNativeStatsLine,
    hasMpeg2HardwareDecoder,
    NativeSourceDecision,
} from '@/platform/nativePlayerSourceUtils';
import { currentPlaybackSessionId } from '@/util/PlaybackSessionRegistry';
import { resolveNativeAutoplay, resolveRetryPosition, shouldAcceptRetry } from '@/util/NativeReloadIntentUtil';
import { NATIVE_CONTROLS_AUTO_HIDE_MS, canAutoHideNativeControls } from '@/util/NativeControlsVisibilityUtil';
import {
    type NativeQualityOption,
    resolveNativeBufferedEnd,
    resolveNativeCurrentQualityMode,
    resolveNativePlaybackDuration,
    resolveNativePlaybackPosition,
    resolveNativeClockTotalDuration,
    resolveNativeShowPauseIcon,
    resolveNativeToggleAction,
    resolveWantsPlaybackAfterClock,
    toNativeCmRanges,
} from '@/util/NativePlaybackOperationUtil';
import { getCmBlocks } from '../../../../src/util/CmSkipUtil';
import { resolveNativeHotkey, nextPlaybackRate, findChapterJumpTarget, resolveNativeFrameStep, NATIVE_FRAME_STEP_SEC, type NativeHotkeyAction } from '@/util/NativeHotkeyUtil';
import { findCmSkipTarget } from '@/util/NativeCmAutoSkipUtil';
import { isEditableKeyboardTarget } from '@/util/media/KeyboardShortcutController';
import NativeVideoControls from './native/NativeVideoControls.vue';
import NativeRectTracker from './native/NativeRectTracker';
import NativeHlsSession from './native/NativeHlsSession';
import NativeStallWatchdog, { isSuspendedGap } from './native/NativeStallWatchdog';
import { logApp } from '@/platform/AppLog';
import NativeSubtitleRenderer from './native/NativeSubtitleRenderer';
import { fitSubtitleBox } from './native/NativeSubtitleCueStore';
import NativeBmlHost, { isNativeDataBroadcastingEnabled } from './native/NativeBmlHost';
import { resolveDataBroadcastingTime } from '../../../../src/model/service/dataBroadcasting/DataBroadcastingTime';
import type { DataBroadcastingConnectParam } from '@/util/DataBroadcastingManager';
import { createAribb24Options } from '@/util/Aribb24Options';
import { composeNativeCapture } from './native/NativeCapture';
import { markRaw } from 'vue';
import NativeSubscriptions from './native/NativeSubscriptions';
import NativeLiveReconnect from './native/NativeLiveReconnect';
import releaseNativePlayerForReload from './native/NativeReloadRelease';
import { consumeResumePaused, publishAudioTrack, resolveIntentAtHidden } from './native/NativeResumeIntent';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';

/** 現在読み込んでいる配信の種別。original の NO_DECODER だけ m2tsll へ切り替える判定に使う */
type NativeContainer = 'hls' | 'original' | 'm2tsll';

/**
 * ネイティブ映像プレイヤーのライブ表示。映像は WebView の背面に描かれ、この要素は透明な placeholder と操作バーを持つ。
 * 操作バーは NativeVideoControls、録画シークバーは NativeSeekBar、矩形追従は NativeRectTracker、
 * HLS の準備待ちと keep は NativeHlsSession、キャプチャの合成は NativeCapture が受け持つ。
 * BaseVideo は継承しない (DPlayer 経路と独立させるため)。
 */
@Component({ components: { NativeVideoControls } })
class NativeVideo extends Vue {
    @Prop({ default: 0 })
    public channelId!: number;

    @Prop({ default: true })
    public isLive!: boolean;

    @Prop({ default: 0 })
    public videoFileId!: number;

    @Prop({ default: null })
    public externalPath!: string | null;

    @Prop({ default: false })
    public isExternalSource!: boolean;

    @Prop({ default: null })
    public recordedId!: number | null;

    @Prop({ default: 0 })
    public initialPosition!: number;

    @Prop({ default: 0 })
    public durationSeconds!: number;

    @Prop({ default: null })
    public jikkyoStartAt!: number | null;

    @Prop({ default: null })
    public jikkyoEndAt!: number | null;

    @Prop({ required: true })
    public mode!: number;

    @Prop({ default: null })
    public hlsMode!: number | null;

    @Prop({ default: null })
    public jikkyoChannelId!: string | null;

    @Prop({ default: '' })
    public programName!: string;

    /** 画質メニューの項目 (録画・ライブとも親が作る)。空なら設定ボタンを出さない */
    @Prop({ default: () => [] })
    public qualityOptions!: NativeQualityOption[];

    /** 選択中の画質 (mode)。無ければ再生中の mode を選択中として扱う */
    @Prop({ default: null })
    public currentQualityMode!: number | null;

    /** データ放送の機能が使えるか (サーバーの機能フラグ)。使えるときだけ操作バーへ切替ボタンを出す */
    @Prop({ default: false })
    public dataBroadcastingAvailable!: boolean;

    /** データ放送を表示する設定か */
    @Prop({ default: false })
    public dataBroadcastingEnabled!: boolean;

    public ready = false;
    public isPlaying = false;
    public isBuffering = false;
    public ended = false;
    public fullscreen = false;
    public loop = false;
    public commentsVisible = true;
    /** ARIB 字幕を重ねて描くか (端末ごとに記憶する) */
    public subtitleVisible = NativeVideo.readSubtitleVisible();
    /** この配信が字幕データ (ID3 PRIV) を持っているか。設定メニューの「字幕表示」を出すかの判断に使う */
    public subtitleAvailable = false;
    private subtitleRenderer: NativeSubtitleRenderer | null = null;
    /** ネイティブプレイヤーのデータ放送 (実験的) を使う設定か。無効なら操作バーのボタンも、視聴画面への窓口も出さない */
    public nativeDataBroadcastingEnabled = isNativeDataBroadcastingEnabled();
    /** データ放送 (BML) が DOM に介入するための窓口 (DPlayer の代わり) */
    private bmlHost: NativeBmlHost | null = null;
    /** 録画のデータ放送のシーク位置 (byte) の概算と、録画ファイル先頭の放送時刻の計算に使う */
    private dataBroadcastingFileSize: number | null = null;
    private dataBroadcastingStartAt: number | null = null;
    private subtitleTimerId: number | null = null;
    private subtitleResizeObserver: ResizeObserver | null = null;
    private static readonly SUBTITLE_STORAGE_KEY = 'epgstation.native.subtitleVisible';
    private static readonly SUBTITLE_TICK_MS = 100;

    private static readSubtitleVisible(): boolean {
        try {
            return localStorage.getItem(NativeVideo.SUBTITLE_STORAGE_KEY) !== 'false';
        } catch (_err) {
            return true;
        }
    }

    /** 字幕の表示・非表示を切り替える (端末ごとに記憶する) */
    public toggleSubtitles(): void {
        this.subtitleVisible = !this.subtitleVisible;
        try {
            localStorage.setItem(NativeVideo.SUBTITLE_STORAGE_KEY, String(this.subtitleVisible));
        } catch (_err) {
            // 記憶できなくても切り替えは有効
        }
        this.updateSubtitles();
    }

    /**
     * データ放送 (BML) の初期化に必要な窓口・接続パラメータ・放送時刻を返す。まだ使えない (映像の準備前・非対応) ときは null。
     * 呼び出し側 (視聴画面) は、これで DataBroadcastingManager を作る。
     */
    public getDataBroadcastingContext(): { host: NativeBmlHost; param: DataBroadcastingConnectParam; getBroadcastTime: () => number | null } | null {
        if (this.bmlHost === null || this.ready === false || this.nativeDataBroadcastingEnabled === false) return null;
        if (this.isLive === true) {
            if (this.channelId <= 0) return null;

            return { host: this.bmlHost, param: { type: 'epgStationLive', channelId: this.channelId }, getBroadcastTime: () => null };
        }
        if (this.videoFileId <= 0) return null;
        const size = this.dataBroadcastingFileSize;
        const duration = this.totalDuration;
        const seek = size !== null && duration > 0 ? Math.max(0, Math.floor(size * (this.displayPosition / duration))) : undefined;

        return {
            host: this.bmlHost,
            param: seek === undefined ? { type: 'epgStationRecorded', videoFileId: this.videoFileId } : { type: 'epgStationRecorded', videoFileId: this.videoFileId, seek },
            // 録画ファイル先頭の放送時刻 + 絶対再生位置。録画の開始時刻が無いときは null (サーバーの時刻を使う)
            getBroadcastTime: () => resolveDataBroadcastingTime(this.dataBroadcastingStartAt, this.displayPosition),
        };
    }

    /** ネイティブから届いた timed metadata (ID3 PRIV) を字幕として取り込む */
    private onTimedMetadata(metadata: { time: number; data: string }): void {
        if (this.destroyed === true || this.subtitleRenderer === null) return;
        if (this.subtitleRenderer.push(metadata.time, metadata.data) === true) this.subtitleAvailable = true;
    }

    /** 再生時刻に合わせて字幕を描き直す。時刻はネイティブ映像の時刻 (録画 HLS の開始位置は含めない) */
    private updateSubtitles(): void {
        const renderer = this.subtitleRenderer;
        if (renderer === null) return;
        const time = this.getPlaybackClock() - this.getHlsOffset();
        renderer.update(time, this.subtitleVisible === true && this.audioOnly === false);
        renderer.prune(time);
    }

    /** 字幕の canvas を、表示の大きさに合わせた解像度にする */
    private resizeSubtitleCanvas(): void {
        const canvas = this.$refs.subtitleCanvas as HTMLCanvasElement | undefined;
        if (canvas === undefined) return;
        // ネイティブの映像は枠の中に 16:9 で収まる (余白は黒)。字幕もその範囲へ置く
        // (枠いっぱいに描くと、縦長の画面で字幕が映像の外へはみ出し、文字も大きくなりすぎる)
        const parent = canvas.parentElement;
        if (parent !== null && parent.clientWidth > 0 && parent.clientHeight > 0) {
            const box = fitSubtitleBox(parent.clientWidth, parent.clientHeight);
            canvas.style.inset = 'auto';
            canvas.style.left = `${box.left}px`;
            canvas.style.top = `${box.top}px`;
            canvas.style.width = `${box.width}px`;
            canvas.style.height = `${box.height}px`;
        }
        const ratio = window.devicePixelRatio || 1;
        const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
        const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
    }
    public audioTracks = 0;
    public audioTrack: number | null = null;
    public pipAvailable = false;
    public volume = 1;
    public playbackRate = 1;
    private volumeBeforeMute = 1;
    /** CM 自動スキップ (設定と同じ値。設定メニューの切替で書き戻す) */
    public cmAutoSkip = false;
    /** 直前に CM 区間を飛ばした区間の開始 (同じ区間を二度飛ばさないため。手動シークで解除する) */
    private lastCmSkipStart: number | null = null;

    public changeVolume(volume: number): void {
        if (!Number.isFinite(volume) || volume < 0 || volume > 1) return;
        if (volume > 0) this.volumeBeforeMute = volume;
        this.volume = volume;
        void setNativeVolume(volume).catch(error => console.error(error));
    }

    public toggleMute(): void {
        this.changeVolume(this.volume === 0 ? this.volumeBeforeMute : 0);
    }

    public changePlaybackRate(rate: number): void {
        if (this.isLive) return;
        const generation = this.generation;
        void setNativeRate(rate).then(() => {
            if (this.isStale(generation)) return;
            this.clockPosition = this.getPlaybackClock();
            this.clockAt = performance.now();
            this.playbackRate = rate;
        }).catch(error => console.error(error));
    }

    public toggleComments(): void {
        this.commentsVisible = !this.commentsVisible;
        if (!this.commentsVisible) this.danmakuRenderer?.clear();
    }

    /**
     * CM 自動スキップを切り替える。DPlayer の設定メニューと同じ設定値 (isEnableCmAutoSkip) を書き換える。
     */
    public toggleCmAutoSkip(): void {
        const setting = container.get<ISettingStorageModel>('ISettingStorageModel');
        setting.tmp.isEnableCmAutoSkip = !setting.getSavedValue().isEnableCmAutoSkip;
        setting.save();
        this.refreshCmAutoSkip();
    }

    /** 設定から CM 自動スキップの値を読む */
    private refreshCmAutoSkip(): void {
        this.cmAutoSkip = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().isEnableCmAutoSkip === true;
    }

    /** CM 区間に入ったら末尾へ飛ばす (録画・自動スキップ ON のときだけ。シーク中と一時停止中は飛ばさない) */
    private maybeSkipCm(): void {
        if (!this.cmAutoSkip || this.isLive || this.seekingRecorded || !this.ready || !this.isPlaying) return;
        const hit = findCmSkipTarget(this.cmRanges, this.clockPosition, this.lastCmSkipStart);
        if (hit === null) return;
        this.lastCmSkipStart = hit.start;
        void this.seekRecorded(hit.target);
    }

    /**
     * 映像の領域をクリックしたとき、マウス操作 (fine ポインタ) なら再生・一時停止にする (DPlayer と同じ)。
     * タッチ端末は pointerdown で操作バーを出すだけにする。
     */
    public onVideoAreaClick(): void {
        if (this.destroyed === true) return;
        if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: fine)').matches) this.togglePlay();
    }

    /**
     * キーボード操作 (DPlayer の標準ホットキーと独自キーに合わせる)。入力欄・ボタンのフォーカス中は横取りしない。
     * K / M / P / N は KeyboardShortcutController が処理する。
     * @param event keydown (document の capture 段階)
     */
    public onHotkey(event: KeyboardEvent): void {
        if (this.destroyed === true) return;
        if (isEditableKeyboardTarget(event.target as Parameters<typeof isEditableKeyboardTarget>[0])) return;
        const target = event.target as HTMLElement | null;
        // Space / Enter は押したボタンに任せる (ボタン操作と再生操作の二重発火を防ぐ)
        if (event.key === ' ' && target?.closest?.('button, a, input, select, textarea, [role="button"]') != null) return;
        const action = resolveNativeHotkey(event, this.isLive);
        if (action === null) return;
        if (this.isExternalSource && ['seek', 'frameStep', 'capture', 'comments', 'chapter', 'rate'].includes(action.kind)) return;
        event.preventDefault();
        event.stopPropagation();
        this.runHotkey(action);
    }

    private runHotkey(action: NativeHotkeyAction): void {
        switch (action.kind) {
            case 'togglePlay':
                this.togglePlay();
                break;
            case 'seek':
                this.seekBy(action.deltaSec);
                break;
            case 'frameStep':
                // コマ送りは一時停止してから 1 フレームぶん動かす (DPlayer と同じ)
                if (this.showPauseIcon) this.togglePlay();
                void this.stepFrame(action.direction * NATIVE_FRAME_STEP_SEC);
                break;
            case 'volume':
                // 浮動小数の誤差 (0.30000000000000004) を残さないため 1/100 単位へ丸める
                this.changeVolume(Math.round(Math.max(0, Math.min(1, this.volume + action.delta)) * 100) / 100);
                break;
            case 'mute':
                this.toggleMute();
                break;
            case 'fullscreen':
                this.toggleFullscreen();
                break;
            case 'pip':
                if (this.pipAvailable) this.enterPip();
                break;
            case 'capture':
                void this.captureFrame();
                break;
            case 'comments':
                this.toggleComments();
                break;
            case 'rate':
                if (!this.isLive) this.changePlaybackRate(nextPlaybackRate(this.playbackRate, action.direction));
                break;
            case 'chapter': {
                if (this.isLive) break;
                const target = findChapterJumpTarget(this.chapters, this.displayPosition, action.direction);
                if (target !== null) this.seekTo(target);
                break;
            }
            case 'stats':
                this.onShowStatistics();
                break;
        }
    }

    public changeAudioTrack(index: number): void {
        if (this.audioTrack === index) return;
        const generation = this.generation;
        void selectNativeAudioTrack(index).then(() => {
            if (this.isStale(generation)) return;
            this.audioTrack = index;
            publishAudioTrack(index);
        }).catch(error => console.error(error));
    }

    public syncLive(): void {
        if (this.isLive) void syncNativeLive().catch(error => console.error(error));
    }

    public enterPip(): void {
        void enterNativePip().catch(error => console.error(error));
    }

    private async refreshNativeControls(): Promise<void> {
        const generation = this.generation;
        try {
            const controls = await getNativeControls();
            if (this.isStale(generation)) return;
            this.audioTracks = controls.audioTracks;
            this.pipAvailable = controls.pip;
        } catch {
            // 古いアプリでは任意の操作を出さない。
        }
    }

    public toggleFullscreen(): void {
        this.fullscreen = !this.fullscreen;
        // 端末の向きとシステムバーも切り替える。回転後の寸法は少し遅れて確定するため、矩形は遅れても取り直す
        void setNativeFullscreen(this.fullscreen);
        void this.$nextTick(() => this.rectTracker?.schedule());
        window.setTimeout(() => {
            if (this.destroyed === false) this.rectTracker?.schedule();
        }, 400);
    }

    public exitFullscreen(): void {
        if (this.fullscreen) this.toggleFullscreen();
    }

    public onShowStatistics(): void {
        this.exitFullscreen();
        this.$emit('showStatistics');
    }
    public errorMessage = '';
    public statsText = '';
    public noDecoderSeen = false;
    public capturing = false;
    public displayPosition = 0;
    public totalDuration = 0;
    public chapters: VideoChapter[] = [];
    public sceneSearch: VideoSceneSearch | null = null;
    private hlsOffset = 0;
    // 録画の読み込み方式。file は元ファイル (時計は絶対位置)、hls は変換 HLS (時計は開始位置からの相対値)
    private recordedSourceKind: 'file' | 'hls' | null = null;
    private pendingPosition = 0;
    private kakologClient: JikkyoKakologClient | null = null;
    private seekingRecorded = false;
    private seekSequence = 0;

    // 直前に読み込んだ配信種別。NO_DECODER を受けたとき original からだけ切り替える
    private currentContainer: NativeContainer | null = null;
    // iOS の HLS ストリーム ID。unmount と配信切替で停止する
    private streamId: number | null = null;
    private destroyed = false;
    // 開始・切替の世代。古い非同期処理の結果を捨てるために使う
    private generation = 0;
    private rectTracker: NativeRectTracker | null = null;
    private statsTimerId: number | null = null;
    private subscriptions: NativeSubscriptions | null = null;
    private danmakuRenderer: NativeDanmakuRenderer | null = null;
    private commentClient: JikkyoCommentClient | null = null;
    private liveJikkyoErrorShown = false;
    private compiledMuteSettings: CompiledCommentMuteSettings | null = null;
    private pendingComments: Array<{ comment: JikkyoComment; due: number }> = [];
    private commentTimer: number | null = null;
    private broadcastTimer: number | null = null;
    private broadcastTime: { time: number; receivedAt: number } | null = null;
    private bufferedSec = 0;
    // bufferedSec を取った時点の絶対位置。バッファ済みの終端 (絶対位置) を求めるのに使う。未取得は null
    private bufferedAnchor: number | null = null;
    // 操作バーの表示状態。タイマーを持つのはこのコンポーネントだけ (NativeVideoControls は持たない)
    public controlsVisible = true;
    private hideTimerId: number | null = null;
    // 操作中 (押下・フォーカス・画質メニュー) か。NativeVideoControls の interaction-start / end で届く
    private interactionActive = false;
    // 録画の元ファイル再生中に画質が変わったら、元ファイル (画質を持たない) から変換 HLS へ切り替えるための印
    private preferRecordedHls = false;
    // 配信先の読み直しを 1 tick に 1 回へまとめるための印 (channelId / mode / hlsMode が同時に変わっても 1 回だけ)
    private sourceReloadQueued = false;
    // 直近に取れた統計 (詳細統計パネルが読む。取れていなければ null)
    private lastNativeStats: NativePlayerStats | null = null;
    private clockPosition = 0;
    private clockAt = 0;
    private clockRunning = false;
    private audioOnly = false;
    private lastLoggedClockKey = '';
    private lastLoggedClockAt = 0;
    /** 音声専用の間に映像プレイヤーがエラーになった (復帰時に読み直す) */
    private audioOnlyPlayerError = false;
    private awaitingResumeClock = false;

    // 再生が止まったままになったときの読み直し判定 (位置が進まない / buffering が続く)
    private stallWatchdog: NativeStallWatchdog = markRaw(new NativeStallWatchdog());
    private stallTimerId: number | null = null;
    /** 直前の停止確認の時刻。確認の間隔が空いたら (JS が止まっていた) 計測を仕切り直す */
    private lastStallCheckAt: number | null = null;
    // clock が報告した生の再生位置 (補間前)。停止の判定に使う
    private lastClockPosition: number | null = null;
    // 利用者が一時停止していない (再生を求めている) か。clock の一時停止報告で false になる
    private wantsPlayback = true;
    // clock の停止報告で wantsPlayback が false になった時刻 (利用者の操作で止めたときは null)
    private pausedByClockAt: number | null = null;
    // 非表示になった時点の状態。前面へ戻ったときに再生を戻すのに使う
    private hiddenSnapshot: { at: number; wantsPlayback: boolean } | null = null;
    private resumeTimerId: number | null = null;
    // 直近に非表示の間を含めて PiP になったか (PiP 中はネイティブが再生を保つので、読み直さない)
    private pipSinceVisible = false;
    private pipListener: { remove: () => Promise<void> } | null = null;
    // ライブの終了・エラーからの再接続
    private liveReconnect: NativeLiveReconnect = markRaw(new NativeLiveReconnect());
    private reconnectTimerId: number | null = null;
    // 読み直しの最中。読み直しの結果を待つ間は監視しない
    private recovering = false;
    // 配信先の読み直し (reloadSource) を進めている世代。進行中の再試行 (連打) を捨てるために使う
    private reloadingGeneration: number | null = null;

    // 前面復帰の通知 (resumeVideo など) が先に届くのを待ってから、再生の状態を確かめる
    private static readonly RESUME_CHECK_DELAY_MS = 500;
    // サーバーの停止タイマーより短い非表示では、録画の配信は生きている
    private static readonly RECORDED_RELOAD_AFTER_HIDDEN_MS = 10000;
    private static readonly STATS_INTERVAL_MS = 5000;
    private static readonly STALL_CHECK_INTERVAL_MS = 1000;

    private streamApi: IStreamApiModel = markRaw(container.get<IStreamApiModel>('IStreamApiModel'));
    private hlsSession: NativeHlsSession = markRaw(
        new NativeHlsSession(container.get<IStreamApiModel>('IStreamApiModel')),
    );
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    /** 操作バーに出す状態文言 */
    public get statusText(): string {
        if (this.errorMessage !== '') return this.errorMessage;
        if (this.ended === true) return '配信が終了しました';
        if (this.ready === false || this.isBuffering === true) return '読み込み中…';

        return this.isPlaying === true ? '再生中' : '一時停止中';
    }

    public mounted(): void {
        document.documentElement.classList.add('native-video-active');
        this.rectTracker = markRaw(new NativeRectTracker(() => this.getPlaceholder(), setNativeRect));
        this.rectTracker.start();
        this.statsTimerId = window.setInterval(this.refreshStats, NativeVideo.STATS_INTERVAL_MS);
        this.startStallWatch();
        const canvas = this.$refs.danmakuCanvas as HTMLCanvasElement | undefined;
        if (canvas !== undefined) this.danmakuRenderer = markRaw(new NativeDanmakuRenderer(canvas, this.getPlaybackClock));
        const bmlWrap = this.$refs.bmlWrap as HTMLElement | undefined;
        const media = this.$refs.media as HTMLElement | undefined;
        if (bmlWrap !== undefined && media !== undefined) this.bmlHost = markRaw(new NativeBmlHost(bmlWrap, media));
        const subtitleCanvas = this.$refs.subtitleCanvas as HTMLCanvasElement | undefined;
        if (subtitleCanvas !== undefined) {
            this.subtitleRenderer = markRaw(new NativeSubtitleRenderer(subtitleCanvas, createAribb24Options()));
            this.resizeSubtitleCanvas();
            this.subtitleResizeObserver = new ResizeObserver(() => this.resizeSubtitleCanvas());
            this.subtitleResizeObserver.observe(subtitleCanvas);
            // 映像枠の大きさが変わったとき (全画面・回転) も、字幕の枠を映像の表示範囲へ合わせ直す
            if (subtitleCanvas.parentElement !== null) this.subtitleResizeObserver.observe(subtitleCanvas.parentElement);
            this.subtitleTimerId = window.setInterval(() => this.updateSubtitles(), NativeVideo.SUBTITLE_TICK_MS);
        }
        this.refreshMuteSettings();
        this.refreshCmAutoSkip();
        document.addEventListener('keydown', this.onHotkey, true);
        document.addEventListener('visibilitychange', this.onVisibilityChange);
        window.addEventListener('storage', this.onMuteStorage);
        window.addEventListener('jikkyo-comment-mute-settings-updated', this.refreshMuteSettings);
        this.pendingPosition = Math.max(0, this.initialPosition || 0);
        this.displayPosition = this.pendingPosition;
        this.totalDuration = Math.max(0, this.durationSeconds || 0);
        this.startComments();
        void this.initialize();
    }

    public beforeUnmount(): void {
        this.destroyed = true;
        this.clearHideTimer();
        this.clearReconnectTimer();
        this.clearResumeTimer();
        window.dispatchEvent(new CustomEvent('jikkyo-connection-error', { detail: null }));
        this.stopStallWatch();
        this.stopComments();
        this.danmakuRenderer?.dispose();
        this.danmakuRenderer = null;
        if (this.subtitleTimerId !== null) window.clearInterval(this.subtitleTimerId);
        this.subtitleTimerId = null;
        this.subtitleResizeObserver?.disconnect();
        this.subtitleResizeObserver = null;
        this.subtitleRenderer = null;
        this.bmlHost?.dispose();
        this.bmlHost = null;
        document.removeEventListener('keydown', this.onHotkey, true);
        document.removeEventListener('visibilitychange', this.onVisibilityChange);
        window.removeEventListener('storage', this.onMuteStorage);
        window.removeEventListener('jikkyo-comment-mute-settings-updated', this.refreshMuteSettings);
        document.documentElement.classList.remove('native-video-active');
        // 全画面のまま離れても、向きの固定とバーの非表示を残さない
        if (this.fullscreen) void setNativeFullscreen(false);
        this.rectTracker?.stop();
        this.rectTracker = null;
        this.clearTimers();
        this.subscriptions?.dispose();
        this.subscriptions = null;
        void this.pipListener?.remove();
        this.pipListener = null;
        const streamId = this.streamId;
        this.streamId = null;
        void this.teardown(streamId);
    }

    /**
     * 配信先が切り替わったら (チャンネル・画質) 読み直す。
     * 画質は親 (VideoContainer) が mode / hlsMode を更新して渡す。ここでは mode を書き換えない。
     */
    @Watch('channelId')
    @Watch('mode')
    public onSourceChange(): void {
        this.queueSourceReload();
    }

    @Watch('hlsMode')
    public onHlsModeChange(): void {
        this.queueSourceReload();
    }

    /** 画質メニューで選んだ画質 (mode) を親へそのまま渡す。読み直しは親が mode を変えたときに onSourceChange が行う */
    public get effectiveQualityMode(): number | null {
        return resolveNativeCurrentQualityMode(this.currentQualityMode, this.mode);
    }

    /** 読み直しの最中 (reloadSource が進行中)。再読み込みボタンを無効にする */
    public get isReloading(): boolean {
        return this.reloadingGeneration !== null;
    }

    /** 再生ボタンを一時停止のアイコンにするか (押すと一時停止になる状態) */
    public get showPauseIcon(): boolean {
        return resolveNativeShowPauseIcon({ ready: this.ready, isPlaying: this.isPlaying, wantsPlayback: this.wantsPlayback });
    }

    /** 録画の CM 区間 (シークバーの帯) */
    public get cmRanges(): ReturnType<typeof toNativeCmRanges> {
        return toNativeCmRanges(getCmBlocks(this.chapters));
    }

    /** バッファ済みの終端 (絶対位置・秒)。未取得・ライブでは 0 */
    public get bufferedEnd(): number {
        return resolveNativeBufferedEnd({ isLive: this.isLive, anchor: this.bufferedAnchor, bufferedSec: this.bufferedSec });
    }

    /**
     * 配信先の読み直しを 1 tick 1 回へまとめて予約する。同じ tick に channelId / mode / hlsMode が
     * 変わっても reloadSource は 1 回だけ走る (二重に配信を開始して片方を止める無駄を避ける)。
     */
    private queueSourceReload(): void {
        // 元ファイル (original) は画質の区別を持たないため、画質が変わったら変換 HLS で指定の mode を読む
        if (this.isLive === false && this.currentContainer === 'original') this.preferRecordedHls = true;
        if (this.sourceReloadQueued === true) return;
        this.sourceReloadQueued = true;
        void this.$nextTick(() => {
            this.sourceReloadQueued = false;
            if (this.destroyed === true) return;
            // 読み直しの開始位置は今の再生位置。pendingPosition は seek でしか更新されないため、ここで合わせないと直前の seek 位置へ戻る
            if (this.isLive === false) this.pendingPosition = resolveRetryPosition(this.seekingRecorded, this.pendingPosition, this.getPlaybackClock());
            void this.reloadSource();
        });
    }

    @Watch('jikkyoChannelId')
    public onJikkyoChannelChange(): void {
        this.stopComments();
        this.danmakuRenderer?.clear();
        this.startComments();
    }

    /** 録画シークバーの位置が確定したとき (利用者の手動シーク。CM の消費済みを解除する) */
    public onSeek(position: number): void {
        this.lastCmSkipStart = null;
        void this.seekRecorded(position);
    }

    /**
     * 録画の 1 フレーム送り・戻し。HLS の再読み込みは開始位置 (ss) を整数秒に丸めるため、1/30 秒では位置が動かない
     * (戻すと最大 1 秒戻ってしまう)。コマ送りは再生中の位置のすぐ近くなので、ネイティブ側の正確なシークで動かす。
     * @param deltaSec 進める秒数 (負なら戻る)
     */
    private async stepFrame(deltaSec: number): Promise<void> {
        if (this.isLive || this.seekingRecorded || this.ended || this.ready !== true) return;
        const step = resolveNativeFrameStep({ position: this.displayPosition, deltaSec, hlsOffset: this.getHlsOffset(), durationSec: this.totalDuration });
        if (step === null) return;
        this.lastCmSkipStart = null;
        this.stallWatchdog.reset(performance.now());
        this.displayPosition = step.target;
        this.pendingPosition = step.target;
        const generation = this.generation;
        const sequence = this.seekSequence;
        try {
            await seekNativePlayer(step.playerPositionSec);
            if (this.isStale(generation) || sequence !== this.seekSequence) return;
            this.clockPosition = step.target;
            this.clockAt = performance.now();
            this.kakologClient?.sync(resolveRecordedJikkyoPlaybackTime(step.target));
            this.$emit('playbackPosition', { position: step.target, duration: this.totalDuration });
        } catch (err) {
            // コマ送りの失敗では再生を作り直さない
            if (sequence === this.seekSequence && !this.isStale(generation)) this.failWith(err instanceof Error ? err.message : 'シークできません', { keepPlayback: true });
        }
    }

    /**
     * 録画の現在位置から deltaSec 秒ずらしてシークする。ライブでは何もしない。
     * @param deltaSec 進める秒数 (負なら戻る)
     */
    public seekBy(deltaSec: number): void {
        this.lastCmSkipStart = null;
        void this.seekRecorded(this.displayPosition + deltaSec);
    }

    /**
     * 録画の論理位置 (秒) へシークする。ライブでは何もしない。
     * @param positionSec 論理時間軸の位置 (秒)
     */
    public seekTo(positionSec: number): void {
        this.lastCmSkipStart = null;
        void this.seekRecorded(positionSec);
    }

    /**
     * 録画の論理再生位置 (秒) を返す。iOS の HLS オフセットは displayPosition に込み済みなので、ここでは足さない。
     * @return 0 以上の有限値。ライブは 0
     */
    public getPosition(): number {
        return this.isLive === true ? 0 : resolveNativePlaybackPosition(this.displayPosition);
    }

    /**
     * 録画の総時間 (秒) を返す。未確定は 0。ライブは 0
     * @return 0 以上の有限値
     */
    public getDuration(): number {
        return this.isLive === true ? 0 : resolveNativePlaybackDuration(this.totalDuration);
    }

    private async seekRecorded(position: number): Promise<void> {
        if (this.isLive || !Number.isFinite(position)) return;
        const target = Math.max(0, this.totalDuration > 0 ? Math.min(position, this.totalDuration) : position);
        // 失敗後はプレイヤーも配信も解放済みなので、指定位置から作り直す
        if (this.errorMessage !== '') {
            this.setClockRunning(false);
            this.clockPosition = target;
            this.pendingPosition = target;
            this.displayPosition = target;
            await this.retryPlayback();
            return;
        }
        this.stallWatchdog.reset(performance.now());
        this.$emit('playbackTransition');
        this.danmakuRenderer?.clear();
        this.displayPosition = target;
        this.pendingPosition = target;
        this.ended = false;
        this.seekingRecorded = true;
        const sequence = ++this.seekSequence;
        logApp('info', 'native', `seekRecorded target=${target.toFixed(1)} seq=${sequence} kind=${this.recordedSourceKind}`);
        try {
            // 変換 HLS の時計は開始位置からの相対値なので、範囲外への移動は配信を作り直す (iOS / Android 共通)
            if (getNativeOs() === 'ios' || this.recordedSourceKind === 'hls') {
                await this.reloadRecordedHls(target);
            } else {
                await seekNativePlayer(target);
                this.clockPosition = target;
                this.clockAt = performance.now();
            }
            if (sequence !== this.seekSequence || this.destroyed) return;
            this.kakologClient?.sync(resolveRecordedJikkyoPlaybackTime(target));
            this.$emit('playbackPosition', { position: target, duration: this.totalDuration });
        } catch (err) {
            if (sequence === this.seekSequence && !this.destroyed) this.failWith(err instanceof Error ? err.message : 'シークできません');
        } finally {
            if (sequence === this.seekSequence) this.seekingRecorded = false;
        }
    }

    /** 再生・一時停止を切り替える */
    public togglePlay(): void {
        // バッファリング中も再生を求めていれば一時停止にする (isPlaying だけで決めると再生扱いになり止められない)
        const shouldPlay = resolveNativeToggleAction({ isPlaying: this.isPlaying, wantsPlayback: this.wantsPlayback }) === 'play';
        this.wantsPlayback = shouldPlay;
        this.pausedByClockAt = null;
        if (shouldPlay === true) this.stallWatchdog.reset(performance.now());
        const action = shouldPlay === false ? pauseNativePlayer() : playNativePlayer();
        action.catch(err => console.error(err));
        this.syncControlsVisibility();
    }

    /** 映像の再生位置に対応する弾幕を重ねて添付または保存する。 */
    public async captureFrame(): Promise<void> {
        if (this.capturing) return;
        this.capturing = true;
        try {
            const generation = this.generation;
            const capturedAtMs = this.broadcastTime === null ? Date.now() : this.broadcastTime.time + Date.now() - this.broadcastTime.receivedAt;
            const target = { isLive: this.isLive, channelId: this.channelId, recordedId: this.recordedId, videoFileId: this.videoFileId };
            const settings = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue();
            const output = resolveCaptureOutputSettings(settings);
            const captured = await captureNativeFrame({ format: 'jpeg' });
            if (this.isStale(generation)) throw new Error('映像の切替中です');
            const sourceTime = captured.positionSec + this.getHlsOffset();
            if (Math.abs(this.getPlaybackClock() - sourceTime) > 5) {
                throw new Error('映像と弾幕の時刻を合わせられません');
            }
            const overlay = this.danmakuRenderer?.captureAt(sourceTime) ?? null;
            const snapshot = output.embedMetadata ? await this.captureSnapshot(target, capturedAtMs, sourceTime, settings.isHalfWidthDisplayed === true) : null;
            const software = formatCaptureSoftware(container.get<IVersionState>('IVersionState').getInfo()?.version ?? null);
            const dataUrl = await composeNativeCapture(captured, overlay, snapshot === null ? null : { snapshot, software }, output.format);
            if (this.isStale(generation)) throw new Error('映像の切替中です');
            const now = this.broadcastTime === null ? new Date() : new Date(this.broadcastTime.time + Date.now() - this.broadcastTime.receivedAt);
            const filename = createCaptureFilename(this.programName || 'capture', now).replace(/\.jpg$/i, output.format === 'png' ? '.png' : '.jpg');
            let claimed = false;
            this.$emit('screenshotRequest', { dataUrl, filename, claim: () => { claimed = true; } });
            if (claimed) return;
            await EpgsShare.saveImage({ dataUrl, fileName: filename });
            this.snackbarState.open({
                color: 'success', text: '保存しました', timeout: 8000,
                action: { text: '共有', onClick: async () => {
                    try { await EpgsShare.shareImage({ dataUrl, fileName: filename }); }
                    catch (err) { this.showCaptureError(err); }
                } },
            });
        } catch (err) {
            this.showCaptureError(err);
        } finally {
            this.capturing = false;
        }
    }

    /** 撮影時の放送・録画情報を取得し、EXIF 用に固定する。 */
    private async captureSnapshot(target: { isLive: boolean; channelId: number; recordedId: number | null; videoFileId: number }, capturedAtMs: number, position: number, isHalfWidth: boolean) {
        let program: CaptureProgramSnapshot | null = null;
        let channelName: string | null = null;
        let startAt: number | null = null;
        if (target.isLive) {
            channelName = container.get<IChannelModel>('IChannelModel').findChannel(target.channelId, isHalfWidth)?.name ?? null;
            try {
                const schedules = await container.get<IScheduleApiModel>('IScheduleApiModel').getScheduleOnAir({ isHalfWidth, time: Math.round(capturedAtMs - Date.now()) });
                const item = schedules.find(schedule => schedule.channel.id === target.channelId)?.programs.find(p => p.startAt <= capturedAtMs && capturedAtMs < p.endAt);
                if (item) program = buildCaptureProgramSnapshot({ channelId: target.channelId, eventId: item.id % 100000, title: item.name, description: item.description, startAt: item.startAt, endAt: item.endAt });
            } catch (err) { console.warn('キャプチャ用の番組情報を取得できませんでした', err); }
        } else {
            if (target.recordedId !== null) {
                try {
                    const item = await container.get<IRecordedApiModel>('IRecordedApiModel').get(target.recordedId, isHalfWidth);
                    program = buildCaptureProgramSnapshot({ channelId: item.channelId, eventId: item.programId === undefined ? null : item.programId % 100000, title: item.name, description: item.description, startAt: item.startAt, endAt: item.endAt });
                    channelName = item.tsChannelName ?? item.channelName ?? null;
                } catch (err) { console.warn('キャプチャ用の録画番組情報を取得できませんでした', err); }
            }
            try { startAt = (await container.get<IVideoApiModel>('IVideoApiModel').getMetadata(target.videoFileId)).startAt ?? null; }
            catch (err) { console.warn('キャプチャ用の録画ファイル情報を取得できませんでした', err); }
        }
        return createCaptureSnapshot({ source: target.isLive ? 'live' : 'recorded', capturedAtMs: target.isLive ? capturedAtMs : resolveRecordedCaptureTime(startAt, position), playbackPositionSec: target.isLive ? null : position, program, channelName, recordedId: target.isLive ? null : target.recordedId, videoFileId: target.isLive ? null : target.videoFileId });
    }

    private showCaptureError(error: unknown): void {
        const reason = describeCaptureError(error);
        this.snackbarState.open({ color: 'error', text: `キャプチャに失敗しました: ${reason}` });
    }

    /**
     * 録画の変換 HLS は開始位置 (ss) からの相対時計なので、その分を足して映像の時刻へ直す。
     * 元ファイルの読み込みでは hlsOffset が 0 のため何も足さない (OS によらず同じ規則)。
     */
    private getHlsOffset(): number {
        return this.isLive ? 0 : this.hlsOffset;
    }

    private getPlaceholder(): HTMLElement | null {
        return (this.$refs.placeholder as HTMLElement | undefined) ?? null;
    }

    /** 映像の矩形を現在の位置で必ず送る。失敗しても再生は止めない */
    private async syncRect(): Promise<void> {
        try {
            await this.rectTracker?.resend();
        } catch (err) {
            console.error(err);
        }
    }

    /** 購読を張ってから再生を始める (初期イベントを取りこぼさないため) */
    private async initialize(): Promise<void> {
        if (this.destroyed || this.subscriptions !== null) return;
        const group = markRaw(new NativeSubscriptions());
        this.subscriptions = group;
        this.errorMessage = '';
        // remove が失敗した場合でも以前の購読からのイベントを反映しない。
        const current = (): boolean => this.subscriptions === group && !this.destroyed;
        try {
            const ready = await group.open([
                () => onNativeState(state => { if (current()) this.onNativeState(state); }),
                () => onNativeClock(clock => { if (current()) this.onNativeClock(clock); }),
                () => onNativeError(error => { if (current()) this.onNativeError(error); }),
            ], [
                ['字幕・データ放送', () => onNativeTimedMetadata(data => { if (current()) this.onTimedMetadata(data); })],
                ['背景音声への切替', () => BackgroundAudio.addListener('audioOnlyStarted', () => { if (current()) this.onAudioOnlyStarted(); })],
                ['背景音声からの復帰', () => BackgroundAudio.addListener('resumeVideo', event => { if (current()) this.onResumeVideo(event); })],
            ], feature => this.snackbarState.open({ color: 'warning', text: feature + 'の通知を受信できません' }));
            if (!ready || !current()) return;
        } catch (err) {
            if (!current()) return;
            this.subscriptions = null;
            console.error(err);
            this.failWith('再生状態の通知を受信できません。再読み込みしてください');
            return;
        }
        this.rectTracker?.schedule();
        this.listenPictureInPicture(group);
        // 初回は再生を始める。背景音声を停止したまま戻った場合だけ、停止したまま読み込む
        const autoplay = resolveNativeAutoplay({ initial: !consumeResumePaused(), wantsPlayback: false, reason: 'quality-switch' });
        this.wantsPlayback = autoplay;
        publishAudioTrack(null);
        await this.startPlayback(autoplay);
    }

    private isStale(generation: number): boolean {
        return this.destroyed === true || generation !== this.generation;
    }

    /**
     * 端末能力と配信対象から再生方式を決めて読み込む。
     * @param autoplay 読み込み後に再生するか。読み直しでは利用者の再生意図 (一時停止の保持) を渡す
     */
    private async startPlayback(autoplay: boolean): Promise<void> {
        const generation = ++this.generation;
        logApp('info', 'native', `startPlayback gen=${generation} live=${this.isLive} autoplay=${autoplay} mode=${String(this.hlsMode ?? this.mode)} ${this.isLive ? `channel=${String(this.channelId)}` : `video=${String(this.videoFileId)} pos=${this.pendingPosition}`}`);
        this.stallWatchdog.arm(performance.now());
        // 配信を作り直すと時刻の基準が変わるため、前の配信の字幕は捨てる
        this.subtitleRenderer?.reset();
        try {
            const os = getNativeOs();
            const decoders = os === 'android' ? await loadVideoDecoders() : null;
            if (this.isStale(generation) === true) return;
            // 映像を載せる矩形を読み込みの前に確定させる。矩形が古いまま再生を始めると、映像が本来の位置に出ない (黒く残る)
            await this.syncRect();
            if (this.isStale(generation) === true) return;

            if (this.externalPath !== null) {
                if (os !== 'android') {
                    this.$emit('nativeFallback');
                    return;
                }
                this.currentContainer = 'original';
                await loadNativePlayer({ path: this.externalPath, autoplay });
                return;
            }

            if (!this.isLive) {
                if (os === 'ios' && this.hlsMode === null) { this.$emit('nativeFallback'); return; }
                let videoCodec: string | null = null;
                const videoApi = container.get<IVideoApiModel>('IVideoApiModel');
                try {
                    const metadata = await videoApi.getMetadata(this.videoFileId);
                    videoCodec = metadata.videoCodec;
                    if (metadata.duration !== null && metadata.duration > 0) this.totalDuration = metadata.duration;
                    this.dataBroadcastingFileSize = metadata.size > 0 ? metadata.size : null;
                    this.dataBroadcastingStartAt = Number.isFinite(metadata.startAt) ? metadata.startAt : null;
                } catch (err) { console.error(err); }
                void videoApi.getChapters(this.videoFileId).then(chapters => {
                    if (!this.isStale(generation)) this.chapters = chapters;
                }).catch(err => console.error(err));
                void videoApi.getSceneSearch(this.videoFileId).then(sceneSearch => {
                    if (!this.isStale(generation)) this.sceneSearch = sceneSearch;
                }).catch(err => console.error(err));
                if (this.isStale(generation)) return;
                // 画質を変えた後は元ファイルを読まず変換 HLS へ回す (decideNativeSource は noDecoderSeen で HLS を選ぶ)
                const recordedDecision = decideNativeSource({ kind: 'recorded', os, videoFileId: this.videoFileId, mode: this.hlsMode ?? this.mode, videoCodec, decoders, noDecoderSeen: this.noDecoderSeen || this.preferRecordedHls });
                if (recordedDecision.kind === 'unsupported') { this.$emit('nativeFallback'); return; }
                if (recordedDecision.kind === 'recorded-file') {
                    this.currentContainer = 'original';
                    // 元ファイルは時計が絶対位置なので、前の HLS の開始位置を持ち越さない
                    this.recordedSourceKind = 'file';
                    this.hlsOffset = 0;
                    await loadNativePlayer({ path: recordedDecision.path, positionSec: this.pendingPosition, autoplay });
                } else if (recordedDecision.kind === 'recorded-hls') {
                    await this.startRecordedHls(this.pendingPosition, generation, autoplay);
                }
                return;
            }
            const decision = decideNativeSource({
                os,
                hasMpeg2Hw: hasMpeg2HardwareDecoder(decoders),
                channelId: this.channelId,
                mode: this.mode,
                noDecoderSeen: this.noDecoderSeen,
                playbackSessionId: currentPlaybackSessionId(),
            });
            await this.loadDecision(decision, generation, autoplay);
        } catch (err) {
            if (this.isStale(generation) === true) return;
            console.error(err);
            const message = err instanceof Error ? err.message : '再生を開始できません';
            // 再接続の途中の失敗は、残りの回数まで待ち直す
            if (this.isLive && this.liveReconnect.attempts > 0) this.reconnectLive(message);
            else this.failWith(message);
        }
    }

    private async loadDecision(decision: NativeSourceDecision, generation: number, autoplay: boolean): Promise<void> {
        logApp('info', 'native', `source decision kind=${decision.kind} gen=${generation}`);
        if (decision.kind === 'unsupported') {
            this.failWith(decision.reason);

            return;
        }
        if (decision.kind === 'ts') {
            this.currentContainer = decision.container;
            await loadNativePlayer({ path: decision.path, autoplay });

            return;
        }

        if (decision.kind !== 'hls') return;
        this.currentContainer = 'hls';
        // ネイティブ時計はライブ HLS の seekable 範囲を公開しないため、DVR 用ファイルを作らない。
        const { streamId } = await this.streamApi.startLiveHLS(decision.channelId, decision.mode, undefined, undefined, true);
        if (this.isStale(generation) === true) {
            await this.streamApi.stop(streamId).catch(err => console.error(err));

            return;
        }
        await this.withOwnedHls(streamId, generation, 'live', async () => {
            await loadNativePlayer({ path: `/streamfiles/stream${streamId}.m3u8`, autoplay });
        });
    }

    private async startRecordedHls(position: number, generation: number, autoplay: boolean): Promise<void> {
        // サーバは ss を整数秒に切り捨てて配信するため、時計の基準もその値にそろえる (小数のままだと最大 1 秒ずれる)
        const start = Math.max(0, Math.floor(Number.isFinite(position) ? position : 0));
        this.recordedSourceKind = 'hls';
        this.hlsOffset = start;
        this.clockPosition = start;
        this.clockAt = performance.now();
        const streamId = await this.streamApi.startRecordedHLS(this.videoFileId, start, this.hlsMode ?? this.mode);
        logApp('info', 'native', `recorded HLS started stream=${streamId} start=${start}`);
        if (this.isStale(generation)) { await this.streamApi.stop(streamId).catch(err => console.error(err)); return; }
        await this.withOwnedHls(streamId, generation, 'recorded', async () => {
            // The native rendering surface must be restored before loading the new recording.
            await this.syncRect();
            if (!this.isStale(generation) && this.streamId === streamId) {
                await loadNativePlayer({ path: `/streamfiles/stream${streamId}.m3u8`, autoplay });
            }
        });
    }

    private async withOwnedHls(streamId: number, generation: number, kind: 'live' | 'recorded', load: () => Promise<void>): Promise<void> {
        const stale = (): boolean => this.isStale(generation) || this.streamId !== streamId;
        this.streamId = streamId;
        try {
            this.hlsSession.startKeep(() => stale() ? null : streamId);
            await this.hlsSession.waitForVariantPlaylist(streamId, stale, kind);
            if (!stale()) await load();
        } catch (err) {
            // A later generation owns its own timer and stream, even if the numeric ID was reused.
            if (stale()) return;
            this.streamId = null;
            this.hlsSession.stopKeep();
            await this.streamApi.stop(streamId).catch(stopError => console.error(stopError));
            if (!this.isStale(generation)) throw err;
        }
    }

    private async reloadRecordedHls(position: number): Promise<void> {
        // シーク時の読み直し: バッファリング中でも再生を求めていれば再生を続け、一時停止中は止めたままにする
        const autoplay = resolveNativeAutoplay({ initial: false, wantsPlayback: this.wantsPlayback, reason: 'quality-switch' });
        const generation = ++this.generation;
        const oldStream = this.streamId;
        this.streamId = null;
        this.hlsSession.stopKeep();
        this.ready = false;
        this.setClockRunning(false);
        this.syncControlsVisibility();
        await this.teardown(oldStream, false);
        if (!this.isStale(generation)) await this.startRecordedHls(position, generation, autoplay);
    }

    /** 配信先の変更: 今の再生を止めてから読み直す */
    private async reloadSource(): Promise<void> {
        if (!this.subscriptions?.ready) return;
        const generation = ++this.generation;
        // 読み直す前に利用者の再生意図を確定する。一時停止なら止めたまま、再生中・バッファリング中なら再生を続ける
        const autoplay = resolveNativeAutoplay({ initial: false, wantsPlayback: this.wantsPlayback, reason: 'quality-switch' });
        this.wantsPlayback = autoplay;
        this.clearReconnectTimer();
        this.liveReconnect.reset();
        publishAudioTrack(null);
        this.reloadingGeneration = generation;
        try {
            this.stallWatchdog.reset(performance.now());
            const streamId = this.streamId;
            this.streamId = null;
            this.hlsSession.stopKeep();
            this.stopComments();
            this.danmakuRenderer?.clear();
            this.setClockRunning(false);
            this.ready = false;
            this.ended = false;
            this.audioTracks = 0;
            this.audioTrack = null;
            this.pipAvailable = false;
            this.isPlaying = false;
            this.isBuffering = false;
            this.errorMessage = '';
            this.statsText = '';
            this.bufferedSec = 0;
            this.bufferedAnchor = null;
            this.noDecoderSeen = false;
            this.rectTracker?.schedule();
            this.syncControlsVisibility();
            // 古いプレイヤーを release し、配信を止めてから新しい再生を始める
            await this.teardown(streamId, false);
            if (this.isStale(generation)) return;
            this.startComments();
            await this.startPlayback(autoplay);
        } finally {
            // 自分が進めている読み直しだけ解除する (後から来た読み直しの印は消さない)
            if (this.reloadingGeneration === generation) this.reloadingGeneration = null;
        }
    }

    /**
     * 現在の再生位置を保って同じ配信を再試行する。読み直しの進行中に来た再試行は捨てる (連打の二重起動を防ぐ)。
     */
    public async retryPlayback(): Promise<void> {
        if (shouldAcceptRetry(this.reloadingGeneration !== null) === false) return;
        if (!this.subscriptions?.ready) return this.initialize();
        // シーク中は確定済みのシーク位置を使い、古い論理時計で上書きしない
        if (!this.isLive) this.pendingPosition = resolveRetryPosition(this.seekingRecorded, this.pendingPosition, this.getPlaybackClock());
        await this.reloadSource();
    }

    /** 映像を解放し、HLS を止める。release を先に行う。読み直し (clearAll=false) では全画面と PiP を保つ */
    private async teardown(streamId: number | null, clearAll = true): Promise<void> {
        logApp('info', 'native', `teardown stream=${String(streamId)} clearAll=${clearAll}`);
        await (clearAll ? releaseNativePlayer() : releaseNativePlayerForReload()).catch(err => console.error(err));
        if (streamId !== null) {
            await this.streamApi.stop(streamId).catch(err => console.error(err));
        }
        if (clearAll === true) this.clearTimers();
    }

    private onNativeState(state: NativePlayerState): void {
        if (this.destroyed === true) return;
        logApp(state === 'error' ? 'error' : 'info', 'native', `state=${state} gen=${this.generation} pos=${this.lastClockPosition ?? '-'} audioOnly=${this.audioOnly}`);
        if (state === 'buffering') {
            this.isBuffering = true;
            this.setClockRunning(false);
            this.syncControlsVisibility();

            return;
        }
        if (state === 'ready') {
            this.isBuffering = false;
            this.ready = true;
            void this.refreshNativeControls();
            if (this.volume !== 1) void setNativeVolume(this.volume).catch(error => console.error(error));
            if (!this.isLive && this.playbackRate !== 1) void setNativeRate(this.playbackRate).catch(error => console.error(error));
            this.setClockRunning(this.isPlaying && !this.audioOnly && !this.awaitingResumeClock);
            this.$emit('loadeddata');
            // 視聴画面がデータ放送を (再) 初期化するきっかけ (DPlayer の canplay と同じ)
            this.$emit('canplay');
            this.bmlHost?.emit('canplay');
            this.refreshStats().catch(err => console.error(err));
            this.syncControlsVisibility();

            return;
        }
        if (state === 'ended') {
            if (this.isLive) {
                // 放送が終わっていなくても、配信の作り直しや通信の切れ目で終了が届く
                this.reconnectLive('配信が終了しました', true);
                return;
            }
            if (this.loop && !this.seekingRecorded) {
                this.wantsPlayback = true;
                void this.seekRecorded(0).then(() => {
                    if (!this.destroyed && this.wantsPlayback) return playNativePlayer();
                }).catch(error => console.error(error));
                return;
            }
            // シーク中に届いた前のプレイヤーの終了は、読み直し中の配信を止めない
            if (this.seekingRecorded) return;
            this.ended = true;
            this.setClockRunning(false);
            this.$emit('loadeddata');
            if (this.totalDuration > 0) this.$emit('playbackPosition', { position: this.displayPosition, duration: this.totalDuration });
            // 最終フレームは残し、変換配信だけを止める。シークや再読み込みで作り直す
            this.releaseStream();
            this.$emit('ended');
            this.syncControlsVisibility();
        }
    }

    private onNativeClock(clock: NativePlayerClock): void {
        if (this.destroyed === true) return;
        this.logClockTransition(clock);
        if (!this.audioOnly) this.awaitingResumeClock = false;
        this.lastClockPosition = clock.positionSec;
        this.liveReconnect.observe(performance.now(), clock.playing === true && clock.buffering !== true);
        this.bmlHost?.emit('timeupdate');
        // 読み込み中の buffering 待ちは再生を求めている扱い。読み込み完了後の一時停止報告だけで停止と見なす
        // バッファリング中は意図を変えない (一時停止中に buffering が続いても再生希望に戻さない)
        // 非表示の間の停止は OS の自動停止なので、意図を変えない
        if (document.visibilityState !== 'hidden') {
            const wanted = this.wantsPlayback;
            this.wantsPlayback = resolveWantsPlaybackAfterClock({ wantsPlayback: wanted, ready: this.ready, playing: clock.playing === true, buffering: clock.buffering === true });
            if (wanted && !this.wantsPlayback) this.pausedByClockAt = performance.now();
            else if (this.wantsPlayback) this.pausedByClockAt = null;
        }
        this.clockPosition = clock.positionSec + this.getHlsOffset();
        if (!this.isLive && !this.seekingRecorded) {
            this.displayPosition = this.clockPosition;
            this.totalDuration = resolveNativeClockTotalDuration({
                current: this.totalDuration,
                clockDurationSec: clock.durationSec,
                sourceKind: this.recordedSourceKind,
                os: getNativeOs(),
            });
            if (this.totalDuration > 0) this.$emit('playbackPosition', { position: this.displayPosition, duration: this.totalDuration });
            if (clock.playing && !clock.buffering && !this.audioOnly) this.kakologClient?.tick();
        }
        this.clockAt = performance.now();
        const wasPlaying = this.isPlaying;
        this.isPlaying = clock.playing === true;
        this.maybeSkipCm();
        if (!this.isLive && wasPlaying && !this.isPlaying && !clock.buffering && !this.seekingRecorded && !this.audioOnly) this.$emit('pause');
        this.isBuffering = clock.buffering === true;
        this.clockRunning = this.isPlaying && !this.isBuffering && !this.audioOnly;
        this.danmakuRenderer?.setPlaying(this.clockRunning);
        this.updateCommentTimer();
        this.syncControlsVisibility();
    }

    /** 再生・バッファリングの切り替わりと、10 秒ごとの様子を記録する (毎回は出さない) */
    private logClockTransition(clock: NativePlayerClock): void {
        const key = `${clock.playing === true}/${clock.buffering === true}`;
        const now = performance.now();
        const changed = key !== this.lastLoggedClockKey;
        if (!changed && now - this.lastLoggedClockAt < 10000) return;
        this.lastLoggedClockKey = key;
        this.lastLoggedClockAt = now;
        logApp(changed ? 'info' : 'debug', 'native', `clock ${changed ? 'change' : 'tick'} pos=${clock.positionSec.toFixed(2)} playing=${clock.playing === true} buffering=${clock.buffering === true} buffered=${this.bufferedSec.toFixed(1)}s duration=${String(clock.durationSec)}`);
    }

    private onNativeError(error: NativePlayerError): void {
        if (this.destroyed === true) return;
        logApp('error', 'native', `error code=${error.code} message=${error.message} gen=${this.generation} audioOnly=${this.audioOnly}`);
        // 音声専用の間は映像の配信が切られるため、映像プレイヤーのエラーは失敗にせず、復帰時の読み直しに回す
        if (this.audioOnly === true) {
            this.audioOnlyPlayerError = true;

            return;
        }
        // 終了・失敗で解放した後に届くエラーは反映しない
        if (this.ended || this.errorMessage !== '') return;
        if (!this.isLive && error.code === 'NO_DECODER') { this.$emit('nativeFallback'); return; }
        // 映像デコーダが無い端末では original を諦めて m2tsll へ 1 回だけ切り替える
        if (error.code === 'NO_DECODER' && this.currentContainer === 'original' && this.noDecoderSeen === false) {
            this.noDecoderSeen = true;
            void this.restartForDecoder();

            return;
        }
        const message = `再生できません (${error.code}): ${error.message}`;
        // デコーダが無いのは読み直しても直らない
        if (this.isLive && error.code !== 'NO_DECODER') this.reconnectLive(message);
        else this.failWith(message);
    }

    /**
     * ライブを間隔を空けて読み直す。回数を使い切ったら理由を出して配信を解放する。
     * @param message 断念したときに出す理由
     * @param ended 終了が理由か (断念後はエラーではなく「配信が終了しました」にする)
     */
    private reconnectLive(message: string, ended = false): void {
        if (this.reconnectTimerId !== null || this.audioOnly) return;
        // 非表示の間は読み直さない (前面へ戻ったときに確かめる)
        if (document.visibilityState === 'hidden') return;
        const delay = this.liveReconnect.next();
        if (delay === null) {
            if (ended) {
                this.ended = true;
                this.setClockRunning(false);
                this.discardPlayback();
                this.$emit('loadeddata');
                this.syncControlsVisibility();
            } else {
                this.failWith(message);
            }

            return;
        }
        logApp('warn', 'native', `live reconnect attempt=${this.liveReconnect.attempts} delay=${delay} reason=${message}`);
        this.isBuffering = true;
        this.setClockRunning(false);
        this.syncControlsVisibility();
        this.reconnectTimerId = window.setTimeout(() => {
            this.reconnectTimerId = null;
            if (!this.destroyed && !this.audioOnly) void this.recoverStall();
        }, delay);
    }

    private clearReconnectTimer(): void {
        if (this.reconnectTimerId !== null) window.clearTimeout(this.reconnectTimerId);
        this.reconnectTimerId = null;
    }

    private clearResumeTimer(): void {
        if (this.resumeTimerId !== null) window.clearTimeout(this.resumeTimerId);
        this.resumeTimerId = null;
    }

    /** 映像は残し、配信と keep だけを止める */
    private releaseStream(): void {
        const streamId = this.streamId;
        this.streamId = null;
        this.hlsSession.stopKeep();
        if (streamId !== null) void this.streamApi.stop(streamId).catch(err => console.error(err));
    }

    /** プレイヤーと配信を解放する (全画面は保つ)。再試行は作り直す */
    private discardPlayback(): void {
        const streamId = this.streamId;
        this.streamId = null;
        this.hlsSession.stopKeep();
        void this.teardown(streamId, false);
    }

    private async restartForDecoder(): Promise<void> {
        await releaseNativePlayerForReload().catch(err => console.error(err));
        await this.startPlayback(resolveNativeAutoplay({ initial: false, wantsPlayback: this.wantsPlayback, reason: 'quality-switch' }));
    }

    private failWith(message: string, options: { keepPlayback?: boolean } = {}): void {
        logApp('error', 'native', `failWith: ${message}`);
        this.errorMessage = message;
        this.clearReconnectTimer();
        if (options.keepPlayback !== true) {
            // 進行中の読み込みを捨て、配信と keep を残さない
            this.generation++;
            this.discardPlayback();
        }
        this.ready = false;
        this.setClockRunning(false);
        this.$emit('loadeddata');
        this.syncControlsVisibility();
    }

    /** 統計の 1 行を更新する。取れない値は「取得不可」と出す */
    public async refreshStats(): Promise<void> {
        if (this.liveJikkyoErrorShown && this.commentClient?.getState() === 'live') this.clearLiveJikkyoError();
        if (this.destroyed === true || this.ready === false) return;
        try {
            const stats = await getNativeStats();
            this.lastNativeStats = stats;
            this.bufferedSec = Math.max(0, stats.bufferedSec ?? 0);
            // bufferedSec は「統計を取った時点の位置から先」の秒数。その時点の絶対位置を控えて終端へ直す
            this.bufferedAnchor = typeof stats.bufferedSec === 'number' && Number.isFinite(stats.bufferedSec) ? this.getPlaybackClock() : null;
            this.statsText = formatNativeStatsLine({
                decoderName: stats.decoderName,
                width: stats.videoFormat?.width ?? null,
                height: stats.videoFormat?.height ?? null,
            });
        } catch (err) {
            console.error(err);
            this.lastNativeStats = null;
            this.bufferedAnchor = null;
            this.statsText = formatNativeStatsLine({ decoderName: null, width: null, height: null });
        }
    }

    /**
     * 詳細統計パネル用に、直近のネイティブ統計を返す。取れていなければ stats は null。
     * @return { stats: NativePlayerStats | null; bufferedSec: number }
     */
    public getNativeStatsSnapshot(): { stats: NativePlayerStats | null; bufferedSec: number } {
        return { stats: this.lastNativeStats, bufferedSec: this.bufferedSec };
    }

    /** ライブ実況の現在の接続状態を返す。 */
    public getJikkyoConnectionState(): ReturnType<JikkyoCommentClient['getState']> | null {
        return this.commentClient?.getState() ?? null;
    }

    /** clock イベントの間は単調時計で再生位置を補間する。 */
    private getPlaybackClock(): number {
        return playbackClock(this.clockPosition, this.clockAt, this.clockRunning, performance.now(), this.isLive ? 1 : this.playbackRate);
    }

    private setClockRunning(running: boolean): void {
        this.clockPosition = this.getPlaybackClock();
        this.clockAt = performance.now();
        this.clockRunning = running;
        this.danmakuRenderer?.setPlaying(running);
        this.updateCommentTimer();
    }

    private onAudioOnlyStarted(): void {
        logApp('info', 'native', 'audioOnlyStarted');
        this.audioOnly = true;
        this.audioOnlyPlayerError = false;
        this.setClockRunning(false);
    }

    private onResumeVideo(event: { positionSec?: number; paused?: boolean }): void {
        logApp('info', 'native', `resumeVideo positionSec=${String(event.positionSec ?? '-')} playerErrorWhileAudioOnly=${this.audioOnlyPlayerError}`);
        this.audioOnly = false;
        this.awaitingResumeClock = true;
        this.hiddenSnapshot = null;
        this.clearResumeTimer();
        if (event.paused === true) {
            this.wantsPlayback = false;
            this.pausedByClockAt = null;
            void pauseNativePlayer().catch(error => console.error(error));
        }
        // 音声専用の間に映像の配信が切られ、プレイヤーがエラーになっていたら、前面に戻ったところで読み直す (Android)
        if (this.audioOnlyPlayerError === true) {
            this.audioOnlyPlayerError = false;
            void this.recoverStall(!this.isLive && typeof event.positionSec === 'number' ? event.positionSec : null);

            return;
        }
        if (!this.isLive && typeof event.positionSec === 'number') void this.seekRecorded(event.positionSec);
        // 復帰後の clock を受け取るまで、古い再生位置を使わない。
    }

    private refreshMuteSettings(): void {
        this.compiledMuteSettings = compileCommentMuteSettings(container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().jikkyoCommentMuteSettings);
    }

    private onMuteStorage(event: StorageEvent): void {
        if (event.key !== 'settings') return;
        this.refreshMuteSettings();
        this.refreshCmAutoSkip();
    }

    private startComments(): void {
        const settings = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue();
        if (settings.isEnableJikkyoComment !== true || this.jikkyoChannelId === null || this.commentClient !== null || this.kakologClient !== null) return;
        if (!this.isLive) {
            if (this.jikkyoStartAt === null || this.jikkyoEndAt === null) return;
            this.kakologClient = markRaw(new JikkyoKakologClient({ jikkyoChannelId: this.jikkyoChannelId, startAt: this.jikkyoStartAt, endAt: this.jikkyoEndAt, getCurrentTime: this.getRecordedCommentTime, onComment: this.showComment, onError: this.onKakologError }));
            window.addEventListener('online', this.retryKakolog);
            void this.kakologClient.start();
            return;
        }
        this.commentClient = markRaw(new JikkyoCommentClient({ serverUrl: settings.jikkyoServerUrl, jikkyoChannelId: this.jikkyoChannelId, onComment: this.onComment, onError: this.onLiveJikkyoError }));
        this.commentClient.start();
        void this.updateBroadcastTime();
        this.broadcastTimer = window.setInterval(this.updateBroadcastTime, 15000);
    }

    private getRecordedCommentTime(): number | null {
        return resolveRecordedJikkyoPlaybackTime(this.getPlaybackClock(), this.seekingRecorded);
    }

    private onKakologError(message: string): void {
        this.$emit('jikkyoError', message);
        this.snackbarState.open({ color: 'error', text: message });
    }

    private onLiveJikkyoError(message: string): void {
        this.liveJikkyoErrorShown = true;
        window.dispatchEvent(new CustomEvent('jikkyo-connection-error', { detail: message }));
        this.$emit('jikkyoError', message);
    }

    private clearLiveJikkyoError(): void {
        if (!this.liveJikkyoErrorShown) return;
        this.liveJikkyoErrorShown = false;
        window.dispatchEvent(new CustomEvent('jikkyo-connection-error', { detail: null }));
    }

    private retryKakolog(): void { this.kakologClient?.retry(); }

    private stopComments(): void {
        window.removeEventListener('online', this.retryKakolog);
        this.kakologClient?.destroy();
        this.kakologClient = null;
        this.commentClient?.destroy();
        this.commentClient = null;
        if (this.broadcastTimer !== null) window.clearInterval(this.broadcastTimer);
        this.broadcastTimer = null;
        if (this.commentTimer !== null) window.clearInterval(this.commentTimer);
        this.commentTimer = null;
        this.pendingComments = [];
        this.broadcastTime = null;
    }

    private async updateBroadcastTime(): Promise<void> {
        const channelId = this.channelId;
        try {
            const info = await this.streamApi.getStreamInfo(false);
            if (this.destroyed || channelId !== this.channelId || this.commentClient === null) return;
            this.broadcastTime = info.items.find(item => item.channelId === channelId && item.broadcastTime !== undefined)?.broadcastTime ?? null;
        } catch (err) { console.error(err); }
    }

    private onComment(comment: JikkyoComment): void {
        this.clearLiveJikkyoError();
        const settings = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue();
        const delay = getJikkyoLiveDelayMs(this.broadcastTime, this.bufferedSec * 1000, settings.jikkyoLiveOffsetSec);
        if (this.pendingComments.length >= 300) this.pendingComments.shift();
        this.pendingComments.push({ comment, due: this.getPlaybackClock() + delay / 1000 });
        this.flushPendingComments();
        this.updateCommentTimer();
    }

    private flushPendingComments(): void {
        const { ready, pending } = takeDueComments(this.pendingComments, this.getPlaybackClock(), this.clockRunning);
        this.pendingComments = pending;
        ready.forEach(comment => this.showComment(comment));
        this.updateCommentTimer();
    }

    private updateCommentTimer(): void {
        if ((!this.clockRunning || this.pendingComments.length === 0) && this.commentTimer !== null) {
            window.clearInterval(this.commentTimer);
            this.commentTimer = null;
        }
        if (this.clockRunning && this.pendingComments.length > 0 && this.commentTimer === null) {
            this.commentTimer = window.setInterval(this.flushPendingComments, 100);
        }
    }

    private showComment(comment: JikkyoComment): void {
        if (isJikkyoCommentMuted(comment, this.compiledMuteSettings)) return;
        this.$emit('jikkyoComment', comment);
        if (this.commentsVisible) this.danmakuRenderer?.enqueue(comment);
    }

    /** 停止の監視を始める。二重に呼んでも監視は 1 組だけ */
    private startStallWatch(): void {
        if (this.stallTimerId !== null) return;
        this.stallTimerId = window.setInterval(this.checkStall, NativeVideo.STALL_CHECK_INTERVAL_MS);
    }

    private stopStallWatch(): void {
        if (this.stallTimerId !== null) window.clearInterval(this.stallTimerId);
        this.stallTimerId = null;
    }

    /** 再生を求めている間だけ停止を見て、必要なら読み直す。回数を使い切ったらエラーにする */
    private checkStall(): void {
        if (this.destroyed === true) return;
        const now = performance.now();
        // 背景・PiP から戻った直後は、止まっていた間の空きを「再生が止まっていた」と数えず、計測を仕切り直す
        const suspended = isSuspendedGap(this.lastStallCheckAt, now);
        this.lastStallCheckAt = now;
        if (suspended === true) {
            logApp('info', 'native', 'stall check gap (JS 停止からの復帰): 計測を仕切り直す');
            this.stallWatchdog.arm(now);

            return;
        }
        const action = this.stallWatchdog.observe({
            now,
            position: this.lastClockPosition,
            buffering: this.isBuffering,
            watching: this.isStallWatchActive(),
        });
        if (action.kind === 'recover') {
            console.info('native stall recover', action.attempt);
            void this.recoverStall();
        } else if (action.kind === 'give-up') {
            logApp('error', 'native', 'stall give-up');
            this.failWith('再生が止まっています。画質を変えるか再読み込みしてください');
        }
    }

    /** 停止を監視してよい状態か。一時停止・背景音声・画面非表示・シーク中・終了・エラーでは監視しない */
    /**
     * 非表示になるときは再生の意図を保存する。見えるようになったら停止の計測を仕切り直し、
     * 止まっていた再生を戻す。
     */
    private onVisibilityChange(): void {
        logApp('info', 'native', `visibility=${document.visibilityState} wantsPlayback=${this.wantsPlayback} ready=${this.ready}`);
        this.clearResumeTimer();
        if (document.visibilityState === 'hidden') {
            this.hiddenSnapshot = { at: Date.now(), wantsPlayback: resolveIntentAtHidden(this.wantsPlayback, this.pausedByClockAt, performance.now()) };

            return;
        }
        this.stallWatchdog.arm(performance.now());
        this.lastStallCheckAt = null;
        if (this.hiddenSnapshot !== null) {
            this.resumeTimerId = window.setTimeout(() => {
                this.resumeTimerId = null;
                void this.resumeAfterHidden();
            }, NativeVideo.RESUME_CHECK_DELAY_MS);
        }
    }

    /** 背景音声を使わずに戻ったとき、OS が止めた映像と切れた配信を戻す */
    private async resumeAfterHidden(): Promise<void> {
        const snapshot = this.hiddenSnapshot;
        const pip = this.pipSinceVisible;
        this.hiddenSnapshot = null;
        this.pipSinceVisible = false;
        const blocked = (): boolean =>
            this.destroyed || this.audioOnly || this.recovering || this.seekingRecorded || this.ended || this.errorMessage !== '' || this.reconnectTimerId !== null || this.reloadingGeneration !== null;
        if (snapshot === null || pip || blocked() || !this.subscriptions?.ready) return;
        const generation = this.generation;
        const clock = await getNativeClock().catch(() => null);
        if (this.isStale(generation) || blocked() || clock?.playing === true) return;
        this.wantsPlayback = snapshot.wantsPlayback;
        this.pausedByClockAt = null;
        const longHidden = Date.now() - snapshot.at >= NativeVideo.RECORDED_RELOAD_AFTER_HIDDEN_MS;
        if (this.isLive || (this.recordedSourceKind === 'hls' && longHidden)) {
            await this.recoverStall();
        } else if (snapshot.wantsPlayback) {
            await playNativePlayer().catch(err => console.error(err));
        }
    }

    /** PiP の通知 (iOS)。購読に失敗しても再生は続ける */
    private listenPictureInPicture(group: NativeSubscriptions): void {
        void onNativePlayerPictureInPicture(data => {
            if (this.subscriptions !== group) return;
            // 前面で閉じた PiP は忘れる。非表示の間に PiP になったことは前面復帰まで覚える
            if ((data as { active?: boolean }).active === true) this.pipSinceVisible = true;
            else if (document.visibilityState !== 'hidden') this.pipSinceVisible = false;
        })
            .then(handle => {
                if (this.destroyed || this.subscriptions !== group) return handle.remove();
                this.pipListener = handle;
            })
            .catch(err => console.error(err));
    }

    private isStallWatchActive(): boolean {
        if (!this.subscriptions?.ready) return false;
        if (this.wantsPlayback === false || this.audioOnly === true || this.seekingRecorded === true || this.recovering === true) return false;
        if (this.ended === true || this.errorMessage !== '' || this.reconnectTimerId !== null) return false;

        return document.visibilityState !== 'hidden';
    }

    /**
     * 止まった再生を読み直す。ライブは配信を止めてから開始処理をもう一度行い、
     * 録画は現在位置から読み直す。回数の管理は NativeStallWatchdog が行う。
     */
    private async recoverStall(resumePosition: number | null = null): Promise<void> {
        logApp('warn', 'native', `recoverStall pos=${this.lastClockPosition ?? '-'} resumePosition=${String(resumePosition)} live=${this.isLive} stream=${String(this.streamId)}`);
        this.recovering = true;
        const generation = ++this.generation;
        try {
            // 一時停止していたなら復旧後も止めたままにする
            const autoplay = resolveNativeAutoplay({ initial: false, wantsPlayback: this.wantsPlayback, reason: 'live-stall' });
            const streamId = this.streamId;
            this.streamId = null;
            this.hlsSession.stopKeep();
            this.ready = false;
            this.lastClockPosition = null;
            this.setClockRunning(false);
            this.syncControlsVisibility();
            if (!this.isLive) this.pendingPosition = resumePosition ?? this.displayPosition;
            await this.teardown(streamId, false);
            if (this.isStale(generation)) return;
            await this.startPlayback(autoplay);
        } finally {
            this.recovering = false;
        }
    }

    /** ポインタ・タッチの操作で操作バーを出し、自動非表示のタイマーを張り直す (再生中だけ隠す) */
    public onPointerActivity(): void {
        if (this.destroyed === true) return;
        this.showControls();
    }

    /** 操作中 (押下・フォーカス・画質メニュー) になった。操作が続く間は隠さない */
    public onInteractionStart(): void {
        this.interactionActive = true;
        this.syncControlsVisibility();
    }

    /**
     * 画質メニューを開く (診断オーバーレイなどからの入口)。設定ボタンと同じ状態にし、開いている間は自動非表示を止める。
     * 画質の選択肢が無ければ何もしない。
     */
    public openQualityMenu(): void {
        if (this.destroyed === true || this.qualityOptions.length === 0) return;
        const controls = this.$refs.controls as { openQualityMenu?: () => void } | undefined;
        this.setControlsVisible(true);
        this.clearHideTimer();
        controls?.openQualityMenu?.();
    }

    /** 操作が終わった。再表示してから自動非表示のタイマーを張り直す */
    public onInteractionEnd(): void {
        this.interactionActive = false;
        if (this.destroyed === true) return;
        this.showControls();
    }

    /** 今の状態で操作バーを自動的に隠してよいか */
    private canAutoHideControls(): boolean {
        return canAutoHideNativeControls({
            ready: this.ready,
            ended: this.ended,
            hasError: this.errorMessage !== '',
            wantsPlayback: this.wantsPlayback,
            isBuffering: this.isBuffering,
            interacting: this.interactionActive,
        });
    }

    /** 操作バーを出し、隠してよい状態ならタイマーを張り直す */
    private showControls(): void {
        this.setControlsVisible(true);
        this.clearHideTimer();
        if (this.canAutoHideControls() === true) this.startHideTimer();
    }

    /**
     * 状態の変化に合わせて表示を揃える。隠せない状態なら表示してタイマーを止める。
     * 隠せる状態で表示中かつタイマーが無いときだけタイマーを張る (毎秒の clock で張り直さない)。
     */
    private syncControlsVisibility(): void {
        if (this.destroyed === true) return;
        if (this.canAutoHideControls() === false) {
            this.clearHideTimer();
            this.setControlsVisible(true);

            return;
        }
        if (this.controlsVisible === true && this.hideTimerId === null) this.startHideTimer();
    }

    private startHideTimer(): void {
        this.hideTimerId = window.setTimeout(this.onHideTimer, NATIVE_CONTROLS_AUTO_HIDE_MS);
    }

    private onHideTimer(): void {
        this.hideTimerId = null;
        if (this.destroyed === true) return;
        if (this.canAutoHideControls() === true) this.setControlsVisible(false);
    }

    private clearHideTimer(): void {
        if (this.hideTimerId !== null) window.clearTimeout(this.hideTimerId);
        this.hideTimerId = null;
    }

    /** 表示状態が変わったときだけ親へ知らせる (詳細統計ボタンの表示に使う) */
    private setControlsVisible(visible: boolean): void {
        if (this.controlsVisible === visible) return;
        this.controlsVisible = visible;
        this.$emit('controlsVisibleChange', visible);
    }

    private clearTimers(): void {
        this.hlsSession.stopKeep();
        if (this.statsTimerId !== null) {
            window.clearInterval(this.statsTimerId);
            this.statsTimerId = null;
        }
    }
}

export default toNative(NativeVideo);
</script>
