<template>
    <div class="native-video">
        <div ref="placeholder" class="native-video-placeholder"></div>
        <div class="native-video-bar">
            <v-btn :icon="isPlaying === true ? 'mdi-pause' : 'mdi-play'" variant="text" color="white" size="small" :disabled="ready === false || ended === true" @click="togglePlay"></v-btn>
            <div class="native-video-status">{{ statusText }}</div>
            <div v-if="ready === true" class="native-video-stats">{{ statsText }}</div>
            <div class="native-video-note">ネイティブプレイヤーでは実況・字幕は未対応です</div>
        </div>
    </div>
</template>

<script lang="ts">
import './NativeVideo.css';
import container from '@/model/ModelContainer';
import IStreamApiModel from '@/model/api/streams/IStreamApiModel';
import { loadVideoDecoders } from '@/platform/EpgsCodecs';
import {
    getNativeOs,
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
    @Prop({ required: true })
    public channelId!: number;

    @Prop({ required: true })
    public mode!: number;

    public ready = false;
    public isPlaying = false;
    public isBuffering = false;
    public ended = false;
    public errorMessage = '';
    public statsText = '';
    public noDecoderSeen = false;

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

    private static readonly KEEP_INTERVAL_MS = 5000;
    private static readonly STATS_INTERVAL_MS = 5000;
    private static readonly HLS_READY_TIMEOUT_MS = 30000;
    private static readonly HLS_READY_POLL_INTERVAL_MS = 300;

    private streamApi: IStreamApiModel = markRaw(container.get<IStreamApiModel>('IStreamApiModel'));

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
        void this.initialize();
    }

    public beforeUnmount(): void {
        this.destroyed = true;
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

    /** 再生・一時停止を切り替える */
    public togglePlay(): void {
        const action = this.isPlaying === true ? pauseNativePlayer() : playNativePlayer();
        action.catch(err => console.error(err));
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
        const streamId = this.streamId;
        this.streamId = null;
        this.clearKeepTimer();
        this.ready = false;
        this.ended = false;
        this.isPlaying = false;
        this.isBuffering = false;
        this.errorMessage = '';
        this.statsText = '';
        this.noDecoderSeen = false;
        this.scheduleRectUpdate();
        await this.teardown(streamId, false);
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

            return;
        }
        if (state === 'ready') {
            this.isBuffering = false;
            this.ready = true;
            this.$emit('loadeddata');
            this.refreshStats().catch(err => console.error(err));

            return;
        }
        if (state === 'ended') {
            this.ended = true;
            this.$emit('loadeddata');
        }
    }

    private onNativeClock(clock: NativePlayerClock): void {
        if (this.destroyed === true) return;
        this.isPlaying = clock.playing === true;
        this.isBuffering = clock.buffering === true;
    }

    private onNativeError(error: NativePlayerError): void {
        if (this.destroyed === true) return;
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
        this.$emit('loadeddata');
    }

    /** 統計の 1 行を更新する。取れない値は「取得不可」と出す */
    private async refreshStats(): Promise<void> {
        if (this.destroyed === true || this.ready === false) return;
        try {
            const stats = await getNativeStats();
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
