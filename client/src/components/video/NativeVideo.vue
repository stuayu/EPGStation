<template>
    <div class="native-video">
        <div ref="placeholder" class="native-video-placeholder"></div>
        <canvas ref="danmakuCanvas" style="position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none"></canvas>
        <div class="native-video-bar">
            <div v-if="!isLive" class="native-video-timeline">
                <div class="native-video-range">
                    <input type="range" aria-label="再生位置" min="0" :max="totalDuration || 1" :value="displayPosition" :disabled="!ready || totalDuration <= 0" @change="onSeekInput" />
                    <span v-for="chapter in chapters" :key="chapter.id" class="native-video-chapter" :style="{ left: `${chapter.startAt / totalDuration * 100}%` }" :title="chapter.title || 'チャプター'"></span>
                </div>
                <span>{{ formatTime(displayPosition) }} / {{ formatTime(totalDuration) }}</span>
            </div>
            <v-btn v-if="!isLive" icon="mdi-rewind-10" aria-label="10秒戻る" variant="text" color="white" size="small" :disabled="!ready" @click="seekBy(-10)"></v-btn>
            <v-btn v-if="!isLive" icon="mdi-fast-forward-10" aria-label="10秒進む" variant="text" color="white" size="small" :disabled="!ready" @click="seekBy(10)"></v-btn>
            <v-btn :icon="isPlaying === true ? 'mdi-pause' : 'mdi-play'" variant="text" color="white" size="small" :disabled="ready === false || ended === true" @click="togglePlay"></v-btn>
            <v-btn icon="mdi-camera" aria-label="キャプチャ" variant="text" color="white" size="small" :disabled="capturing" @click="captureFrame"></v-btn>
            <div class="native-video-status">{{ statusText }}</div>
            <div v-if="ready === true" class="native-video-stats">{{ statsText }}</div>
            <div class="native-video-note">ネイティブプレイヤーでは字幕は未対応です</div>
        </div>
    </div>
</template>

<script lang="ts">
import './NativeVideo.css';
import type { VideoChapter } from '../../../../api';
import container from '@/model/ModelContainer';
import IStreamApiModel from '@/model/api/streams/IStreamApiModel';
import IVideoApiModel from '@/model/api/video/IVideoApiModel';
import JikkyoKakologClient from '@/util/JikkyoKakologClient';
import { resolveRecordedJikkyoPlaybackTime } from '../../../../src/util/RecordedJikkyoSync';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { BackgroundAudio } from '@/platform/BackgroundAudio';
import JikkyoCommentClient, { JikkyoComment } from '@/util/JikkyoCommentClient';
import { compileCommentMuteSettings, CompiledCommentMuteSettings } from '@/util/CommentMuteUtil';
import { getJikkyoLiveDelayMs, isJikkyoCommentMuted } from '@/util/JikkyoLiveCommentUtil';
import NativeDanmakuRenderer, { getNativeCaptureSourceRect } from '@/util/NativeDanmakuRenderer';
import { createCaptureFilename } from '../../../../src/util/CaptureUtil';
import { EpgsShare } from '@/platform/EpgsShare';
import { playbackClock, takeDueComments } from '@/util/NativeCommentClock';
import { loadVideoDecoders } from '@/platform/EpgsCodecs';
import {
    getNativeOs,
    captureNativeFrame,
    getNativeStats,
    loadNativePlayer,
    NativePlayerClock,
    NativePlayerError,
    NativePlayerState,
    onNativeClock,
    onNativeError,
    onNativeState,
    pauseNativePlayer,
    playNativePlayer,
    releaseNativePlayer,
    seekNativePlayer,
    setNativeRect,
} from '@/platform/NativePlayer';
import {
    countHlsSegments,
    decideNativeSource,
    formatNativeStatsLine,
    hasMpeg2HardwareDecoder,
    NativeSourceDecision,
} from '@/platform/nativePlayerSourceUtils';
import { markRaw } from 'vue';
import type { PluginListenerHandle } from '@capacitor/core';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';

/** 現在読み込んでいる配信の種別。original の NO_DECODER だけ m2tsll へ切り替える判定に使う */
type NativeContainer = 'hls' | 'original' | 'm2tsll';

/**
 * ネイティブ映像プレイヤーのライブ表示。映像は WebView の背面に描かれ、この要素は透明な placeholder と操作バーを持つ。
 * BaseVideo は継承しない (DPlayer 経路と独立させるため)。
 */
@Component({})
class NativeVideo extends Vue {
    @Prop({ default: 0 })
    public channelId!: number;

    @Prop({ default: true })
    public isLive!: boolean;

    @Prop({ default: 0 })
    public videoFileId!: number;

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

    public ready = false;
    public isPlaying = false;
    public isBuffering = false;
    public ended = false;
    public errorMessage = '';
    public statsText = '';
    public noDecoderSeen = false;
    public capturing = false;
    public displayPosition = 0;
    public totalDuration = 0;
    public chapters: VideoChapter[] = [];
    private hlsOffset = 0;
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
    private resizeObserver: ResizeObserver | null = null;
    private rectFrameId: number | null = null;
    private keepTimerId: number | null = null;
    private statsTimerId: number | null = null;
    private listenerHandles: PluginListenerHandle[] = [];
    private danmakuRenderer: NativeDanmakuRenderer | null = null;
    private commentClient: JikkyoCommentClient | null = null;
    private compiledMuteSettings: CompiledCommentMuteSettings | null = null;
    private pendingComments: Array<{ comment: JikkyoComment; due: number }> = [];
    private commentTimer: number | null = null;
    private broadcastTimer: number | null = null;
    private broadcastTime: { time: number; receivedAt: number } | null = null;
    private bufferedSec = 0;
    private clockPosition = 0;
    private clockAt = 0;
    private clockRunning = false;
    private audioOnly = false;
    private awaitingResumeClock = false;

    private static readonly KEEP_INTERVAL_MS = 5000;
    private static readonly STATS_INTERVAL_MS = 5000;
    private static readonly HLS_READY_TIMEOUT_MS = 30000;
    private static readonly HLS_READY_POLL_INTERVAL_MS = 300;

    private streamApi: IStreamApiModel = markRaw(container.get<IStreamApiModel>('IStreamApiModel'));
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
        this.resizeObserver = markRaw(new ResizeObserver(this.scheduleRectUpdate));
        const placeholder = this.getPlaceholder();
        if (placeholder !== null) this.resizeObserver.observe(placeholder);
        window.addEventListener('scroll', this.scheduleRectUpdate, true);
        window.addEventListener('resize', this.scheduleRectUpdate);
        window.addEventListener('orientationchange', this.scheduleRectUpdate);
        this.statsTimerId = window.setInterval(this.refreshStats, NativeVideo.STATS_INTERVAL_MS);
        const canvas = this.$refs.danmakuCanvas as HTMLCanvasElement | undefined;
        if (canvas !== undefined) this.danmakuRenderer = markRaw(new NativeDanmakuRenderer(canvas, this.getPlaybackClock));
        this.refreshMuteSettings();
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
        this.stopComments();
        this.danmakuRenderer?.dispose();
        this.danmakuRenderer = null;
        window.removeEventListener('storage', this.onMuteStorage);
        window.removeEventListener('jikkyo-comment-mute-settings-updated', this.refreshMuteSettings);
        document.documentElement.classList.remove('native-video-active');
        this.resizeObserver?.disconnect();
        this.resizeObserver = null;
        window.removeEventListener('scroll', this.scheduleRectUpdate, true);
        window.removeEventListener('resize', this.scheduleRectUpdate);
        window.removeEventListener('orientationchange', this.scheduleRectUpdate);
        this.clearTimers();
        const handles = this.listenerHandles;
        this.listenerHandles = [];
        handles.forEach(handle => {
            handle.remove().catch(err => console.error(err));
        });
        const streamId = this.streamId;
        this.streamId = null;
        void this.teardown(streamId);
    }

    /** 配信先が切り替わったら (チャンネル・画質) 読み直す */
    @Watch('channelId')
    @Watch('mode')
    public onSourceChange(): void {
        void this.reloadSource();
    }

    @Watch('jikkyoChannelId')
    public onJikkyoChannelChange(): void {
        this.stopComments();
        this.danmakuRenderer?.clear();
        this.startComments();
    }

    public formatTime(seconds: number): string {
        const value = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
        const hours = Math.floor(value / 3600);
        const minutes = Math.floor(value / 60) % 60;
        return `${hours > 0 ? `${hours}:` : ''}${hours > 0 ? String(minutes).padStart(2, '0') : minutes}:${String(value % 60).padStart(2, '0')}`;
    }

    public onSeekInput(event: Event): void {
        void this.seekRecorded(Number((event.target as HTMLInputElement).value));
    }

    public seekBy(seconds: number): void {
        void this.seekRecorded(this.displayPosition + seconds);
    }

    private async seekRecorded(position: number): Promise<void> {
        if (this.isLive || !Number.isFinite(position)) return;
        const target = Math.max(0, this.totalDuration > 0 ? Math.min(position, this.totalDuration) : position);
        this.$emit('playbackTransition');
        this.danmakuRenderer?.clear();
        this.displayPosition = target;
        this.pendingPosition = target;
        this.seekingRecorded = true;
        const sequence = ++this.seekSequence;
        try {
            if (getNativeOs() === 'ios') {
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
            this.failWith(err instanceof Error ? err.message : 'シークできません');
        } finally {
            if (sequence === this.seekSequence) this.seekingRecorded = false;
        }
    }

    /** 再生・一時停止を切り替える */
    public togglePlay(): void {
        const action = this.isPlaying === true ? pauseNativePlayer() : playNativePlayer();
        action.catch(err => console.error(err));
    }

    /** 映像の再生位置に対応する弾幕を重ねて添付または保存する。 */
    public async captureFrame(): Promise<void> {
        if (this.capturing) return;
        this.capturing = true;
        try {
            const generation = this.generation;
            const captured = await captureNativeFrame({ format: 'jpeg' });
            if (this.isStale(generation)) throw new Error('映像の切替中です');
            if (Math.abs(this.getPlaybackClock() - (captured.positionSec + (!this.isLive && getNativeOs() === 'ios' ? this.hlsOffset : 0))) > 5) throw new Error('映像と弾幕の時刻を合わせられません');
            const overlay = this.danmakuRenderer?.captureAt(captured.positionSec + (!this.isLive && getNativeOs() === 'ios' ? this.hlsOffset : 0)) ?? null;
            const image = new Image();
            image.src = captured.dataUrl;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = captured.width;
            canvas.height = captured.height;
            const context = canvas.getContext('2d');
            if (!context) throw new Error('映像を合成できません');
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            if (overlay && overlay.width > 0 && overlay.height > 0) {
                const rect = getNativeCaptureSourceRect(overlay.width, overlay.height, canvas.width, canvas.height);
                context.drawImage(overlay, rect.x, rect.y, rect.width, rect.height, 0, 0, canvas.width, canvas.height);
            }
            const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
            const now = this.broadcastTime === null ? new Date() : new Date(this.broadcastTime.time + Date.now() - this.broadcastTime.receivedAt);
            const filename = createCaptureFilename(this.programName || 'capture', now);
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

    private showCaptureError(error: unknown): void {
        const details = error !== null && typeof error === 'object'
            ? `${'code' in error ? String(error.code) + ': ' : ''}${'message' in error ? String(error.message) : String(error)}`
            : String(error);
        const reason = /NOT_READY/i.test(details) ? '映像の準備ができていません' :
            /permission|denied|権限/i.test(details) ? '写真へのアクセスが許可されていません' :
                /pixelcopy/i.test(details) ? '映像フレームの取得に失敗しました' : details;
        this.snackbarState.open({ color: 'error', text: `キャプチャに失敗しました: ${reason}` });
    }

    /** 映像の矩形を次のフレームで通知する (スクロール・リサイズを間引く) */
    public scheduleRectUpdate(): void {
        if (this.rectFrameId !== null || this.destroyed === true) return;
        this.rectFrameId = window.requestAnimationFrame(this.flushRectUpdate);
    }

    private flushRectUpdate(): void {
        this.rectFrameId = null;
        const placeholder = this.getPlaceholder();
        if (placeholder === null || this.destroyed === true) return;
        const rect = placeholder.getBoundingClientRect();
        setNativeRect({ x: rect.left, y: rect.top, width: rect.width, height: rect.height }).catch(err => console.error(err));
    }

    private getPlaceholder(): HTMLElement | null {
        return (this.$refs.placeholder as HTMLElement | undefined) ?? null;
    }

    /** 購読を張ってから再生を始める (初期イベントを取りこぼさないため) */
    private async initialize(): Promise<void> {
        try {
            const handles = await Promise.all([
                onNativeState(this.onNativeState),
                onNativeClock(this.onNativeClock),
                onNativeError(this.onNativeError),
                BackgroundAudio.addListener('audioOnlyStarted', this.onAudioOnlyStarted),
                BackgroundAudio.addListener('resumeVideo', this.onResumeVideo),
            ]);
            if (this.destroyed === true) {
                await Promise.all(handles.map(handle => handle.remove()));

                return;
            }
            this.listenerHandles = handles.map(handle => markRaw(handle));
        } catch (err) {
            console.error(err);
        }
        this.scheduleRectUpdate();
        await this.startPlayback();
    }

    private isStale(generation: number): boolean {
        return this.destroyed === true || generation !== this.generation;
    }

    /** 端末能力と配信対象から再生方式を決めて読み込む */
    private async startPlayback(): Promise<void> {
        const generation = ++this.generation;
        try {
            const os = getNativeOs();
            const decoders = os === 'android' ? await loadVideoDecoders() : null;
            if (this.isStale(generation) === true) return;

            if (!this.isLive) {
                if (os === 'ios' && this.hlsMode === null) { this.$emit('nativeFallback'); return; }
                let videoCodec: string | null = null;
                const videoApi = container.get<IVideoApiModel>('IVideoApiModel');
                try {
                    const metadata = await videoApi.getMetadata(this.videoFileId);
                    videoCodec = metadata.videoCodec;
                    if (metadata.duration !== null && metadata.duration > 0) this.totalDuration = metadata.duration;
                } catch (err) { console.error(err); }
                void videoApi.getChapters(this.videoFileId).then(chapters => {
                    if (!this.isStale(generation)) this.chapters = chapters;
                }).catch(err => console.error(err));
                if (this.isStale(generation)) return;
                const recordedDecision = decideNativeSource({ kind: 'recorded', os, videoFileId: this.videoFileId, mode: this.hlsMode ?? this.mode, videoCodec, decoders, noDecoderSeen: this.noDecoderSeen });
                if (recordedDecision.kind === 'unsupported') { this.$emit('nativeFallback'); return; }
                if (recordedDecision.kind === 'recorded-file') {
                    this.currentContainer = 'original';
                    await loadNativePlayer({ path: recordedDecision.path, positionSec: this.pendingPosition, autoplay: true });
                } else if (recordedDecision.kind === 'recorded-hls') {
                    await this.startRecordedHls(this.pendingPosition, generation, true);
                }
                return;
            }
            const decision = decideNativeSource({
                os,
                hasMpeg2Hw: hasMpeg2HardwareDecoder(decoders),
                channelId: this.channelId,
                mode: this.mode,
                noDecoderSeen: this.noDecoderSeen,
            });
            await this.loadDecision(decision, generation);
        } catch (err) {
            if (this.isStale(generation) === true) return;
            console.error(err);
            this.failWith(err instanceof Error ? err.message : '再生を開始できません');
        }
    }

    private async loadDecision(decision: NativeSourceDecision, generation: number): Promise<void> {
        if (decision.kind === 'unsupported') {
            this.failWith(decision.reason);

            return;
        }
        if (decision.kind === 'ts') {
            this.currentContainer = decision.container;
            await loadNativePlayer({ path: decision.path, autoplay: true });

            return;
        }

        if (decision.kind !== 'hls') return;
        this.currentContainer = 'hls';
        const streamId = await this.streamApi.startLiveHLS(decision.channelId, decision.mode);
        if (this.isStale(generation) === true) {
            await this.streamApi.stop(streamId).catch(err => console.error(err));

            return;
        }
        this.streamId = streamId;
        this.keepTimerId = window.setInterval(this.keepStream, NativeVideo.KEEP_INTERVAL_MS);
        await this.waitForVariantPlaylist(streamId, generation);
        if (this.isStale(generation) === true) return;
        await loadNativePlayer({ path: `/streamfiles/stream${streamId}.m3u8`, autoplay: true });
    }

    private async startRecordedHls(position: number, generation: number, autoplay: boolean): Promise<void> {
        this.hlsOffset = position;
        this.clockPosition = position;
        this.clockAt = performance.now();
        const streamId = await this.streamApi.startRecordedHLS(this.videoFileId, position, this.hlsMode ?? this.mode);
        if (this.isStale(generation)) { await this.streamApi.stop(streamId).catch(err => console.error(err)); return; }
        this.streamId = streamId;
        this.keepTimerId = window.setInterval(this.keepStream, NativeVideo.KEEP_INTERVAL_MS);
        await this.waitForVariantPlaylist(streamId, generation);
        if (!this.isStale(generation)) await loadNativePlayer({ path: `/streamfiles/stream${streamId}.m3u8`, autoplay });
    }

    private async reloadRecordedHls(position: number): Promise<void> {
        const autoplay = this.isPlaying;
        const generation = ++this.generation;
        const oldStream = this.streamId;
        this.streamId = null;
        this.clearKeepTimer();
        this.ready = false;
        this.setClockRunning(false);
        await this.teardown(oldStream, false);
        if (!this.isStale(generation)) await this.startRecordedHls(position, generation, autoplay);
    }

    /** iOS の AVPlayer は変種プレイリストに 2 本以上のセグメントが揃うまで読み込めないため待つ */
    private async waitForVariantPlaylist(streamId: number, generation: number): Promise<void> {
        const deadline = Date.now() + NativeVideo.HLS_READY_TIMEOUT_MS;
        for (;;) {
            if (this.isStale(generation) === true) return;
            const count = await this.fetchSegmentCount(streamId);
            if (count >= 2) return;
            if (Date.now() >= deadline) throw new Error('HLS の準備がタイムアウトしました');
            await new Promise<void>(resolve => window.setTimeout(resolve, NativeVideo.HLS_READY_POLL_INTERVAL_MS));
        }
    }

    private async fetchSegmentCount(streamId: number): Promise<number> {
        try {
            const response = await fetch(`./streamfiles/stream${streamId}v.m3u8`, { cache: 'no-store' });
            if (response.ok === false) return 0;

            return countHlsSegments(await response.text());
        } catch (_err) {
            return 0;
        }
    }

    /** 配信中は 5 秒ごとに停止タイマーを延ばす */
    private keepStream(): void {
        if (this.streamId === null) return;
        this.streamApi.keep(this.streamId).catch(err => console.error(err));
    }

    /** 配信先の変更: 今の再生を止めてから読み直す */
    private async reloadSource(): Promise<void> {
        const generation = ++this.generation;
        const streamId = this.streamId;
        this.streamId = null;
        this.clearKeepTimer();
        this.stopComments();
        this.danmakuRenderer?.clear();
        this.setClockRunning(false);
        this.ready = false;
        this.ended = false;
        this.isPlaying = false;
        this.isBuffering = false;
        this.errorMessage = '';
        this.statsText = '';
        this.noDecoderSeen = false;
        this.scheduleRectUpdate();
        await this.teardown(streamId, false);
        if (this.isStale(generation)) return;
        this.startComments();
        await this.startPlayback();
    }

    /** 映像を解放し、iOS の HLS を止める。release を先に行う */
    private async teardown(streamId: number | null, clearAll = true): Promise<void> {
        await releaseNativePlayer().catch(err => console.error(err));
        if (streamId !== null) {
            await this.streamApi.stop(streamId).catch(err => console.error(err));
        }
        if (clearAll === true) this.clearTimers();
    }

    private onNativeState(state: NativePlayerState): void {
        if (this.destroyed === true) return;
        if (state === 'buffering') {
            this.isBuffering = true;
            this.setClockRunning(false);

            return;
        }
        if (state === 'ready') {
            this.isBuffering = false;
            this.ready = true;
            this.setClockRunning(this.isPlaying && !this.audioOnly && !this.awaitingResumeClock);
            this.$emit('loadeddata');
            this.refreshStats().catch(err => console.error(err));

            return;
        }
        if (state === 'ended') {
            this.ended = true;
            this.setClockRunning(false);
            this.$emit('loadeddata');
            if (!this.isLive) {
                if (this.totalDuration > 0) this.$emit('playbackPosition', { position: this.displayPosition, duration: this.totalDuration });
                this.$emit('ended');
            }
        }
    }

    private onNativeClock(clock: NativePlayerClock): void {
        if (this.destroyed === true) return;
        if (!this.audioOnly) this.awaitingResumeClock = false;
        this.clockPosition = clock.positionSec + (!this.isLive && getNativeOs() === 'ios' ? this.hlsOffset : 0);
        if (!this.isLive && !this.seekingRecorded) {
            this.displayPosition = this.clockPosition;
            if (getNativeOs() !== 'ios' && clock.durationSec !== null && clock.durationSec > 0) this.totalDuration = clock.durationSec;
            if (this.totalDuration > 0) this.$emit('playbackPosition', { position: this.displayPosition, duration: this.totalDuration });
            if (clock.playing && !clock.buffering && !this.audioOnly) this.kakologClient?.tick();
        }
        this.clockAt = performance.now();
        const wasPlaying = this.isPlaying;
        this.isPlaying = clock.playing === true;
        if (!this.isLive && wasPlaying && !this.isPlaying && !clock.buffering && !this.seekingRecorded && !this.audioOnly) this.$emit('pause');
        this.isBuffering = clock.buffering === true;
        this.clockRunning = this.isPlaying && !this.isBuffering && !this.audioOnly;
        this.danmakuRenderer?.setPlaying(this.clockRunning);
        this.updateCommentTimer();
    }

    private onNativeError(error: NativePlayerError): void {
        if (this.destroyed === true) return;
        if (!this.isLive && error.code === 'NO_DECODER') { this.$emit('nativeFallback'); return; }
        // 映像デコーダが無い端末では original を諦めて m2tsll へ 1 回だけ切り替える
        if (error.code === 'NO_DECODER' && this.currentContainer === 'original' && this.noDecoderSeen === false) {
            this.noDecoderSeen = true;
            void this.restartForDecoder();

            return;
        }
        this.failWith(`再生できません (${error.code}): ${error.message}`);
    }

    private async restartForDecoder(): Promise<void> {
        await releaseNativePlayer().catch(err => console.error(err));
        await this.startPlayback();
    }

    private failWith(message: string): void {
        this.errorMessage = message;
        this.ready = false;
        this.setClockRunning(false);
        this.$emit('loadeddata');
    }

    /** 統計の 1 行を更新する。取れない値は「取得不可」と出す */
    private async refreshStats(): Promise<void> {
        if (this.destroyed === true || this.ready === false) return;
        try {
            const stats = await getNativeStats();
            this.bufferedSec = Math.max(0, stats.bufferedSec ?? 0);
            this.statsText = formatNativeStatsLine({
                decoderName: stats.decoderName,
                width: stats.videoFormat?.width ?? null,
                height: stats.videoFormat?.height ?? null,
            });
        } catch (err) {
            console.error(err);
            this.statsText = formatNativeStatsLine({ decoderName: null, width: null, height: null });
        }
    }

    /** clock イベントの間は単調時計で再生位置を補間する。 */
    private getPlaybackClock(): number {
        return playbackClock(this.clockPosition, this.clockAt, this.clockRunning, performance.now());
    }

    private setClockRunning(running: boolean): void {
        this.clockPosition = this.getPlaybackClock();
        this.clockAt = performance.now();
        this.clockRunning = running;
        this.danmakuRenderer?.setPlaying(running);
        this.updateCommentTimer();
    }

    private onAudioOnlyStarted(): void {
        this.audioOnly = true;
        this.setClockRunning(false);
    }

    private onResumeVideo(event: { positionSec?: number }): void {
        this.audioOnly = false;
        this.awaitingResumeClock = true;
        if (!this.isLive && typeof event.positionSec === 'number') void this.seekRecorded(event.positionSec);
        // 復帰後の clock を受け取るまで、古い再生位置を使わない。
    }

    private refreshMuteSettings(): void {
        this.compiledMuteSettings = compileCommentMuteSettings(container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue().jikkyoCommentMuteSettings);
    }

    private onMuteStorage(event: StorageEvent): void {
        if (event.key === 'settings') this.refreshMuteSettings();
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
        this.commentClient = markRaw(new JikkyoCommentClient({ serverUrl: settings.jikkyoServerUrl, jikkyoChannelId: this.jikkyoChannelId, onComment: this.onComment }));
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
        this.danmakuRenderer?.enqueue(comment);
    }

    private clearKeepTimer(): void {
        if (this.keepTimerId !== null) {
            window.clearInterval(this.keepTimerId);
            this.keepTimerId = null;
        }
    }

    private clearTimers(): void {
        this.clearKeepTimer();
        if (this.statsTimerId !== null) {
            window.clearInterval(this.statsTimerId);
            this.statsTimerId = null;
        }
        if (this.rectFrameId !== null) {
            window.cancelAnimationFrame(this.rectFrameId);
            this.rectFrameId = null;
        }
    }
}

export default toNative(NativeVideo);
</script>
