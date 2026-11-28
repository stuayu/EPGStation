<template>
    <v-dialog v-model="dialogModel" :fullscreen="isMobile === true" max-width="640" scrollable>
        <v-card>
            <v-card-title class="app-diagnostics-title">アプリ診断</v-card-title>
            <v-card-text class="app-diagnostics-body" data-testid="app-diagnostics">
                <div class="text-subtitle-1 mb-1">通信量</div>
                <div class="diag-row" data-testid="diag-traffic-video">映像: {{ formatMegabytes(trafficStats?.videoBytes) }}</div>
                <div class="diag-row" data-testid="diag-traffic-audio">音声: {{ formatMegabytes(trafficStats?.audioBytes) }}</div>
                <div class="diag-row" data-testid="diag-traffic-other">その他: {{ formatMegabytes(trafficStats?.otherBytes) }}</div>
                <div class="diag-row" data-testid="diag-traffic-rate">直近の通信量: {{ formatMbps(mbps) }}</div>
                <div class="diag-row" data-testid="diag-audio-only">再生状態: {{ audioOnlyLabel }}</div>

                <v-divider class="my-4"></v-divider>

                <div class="text-subtitle-1 mb-1">MPEG-2 デコーダ</div>
                <v-alert
                    density="compact"
                    variant="tonal"
                    :type="mpeg2Summary.tone"
                    class="mb-3"
                    data-testid="diag-mpeg2-summary"
                    :data-status="mpeg2Summary.status"
                >
                    {{ mpeg2Summary.label }}
                </v-alert>

                <div class="text-subtitle-1 mb-1">ビデオデコーダ一覧</div>
                <div v-if="decodersLoading === true" class="diag-row">取得中…</div>
                <div v-else-if="decoders === null" class="diag-row" data-testid="diag-decoders-unavailable">取得できません</div>
                <div v-else-if="decoders.length === 0" class="diag-row">デコーダ情報はありません</div>
                <template v-else>
                    <div v-for="group in decoderGroups" :key="group.mime" class="diag-group" :data-mime="group.mime">
                        <div class="text-body-1 font-weight-medium">{{ group.mime }}</div>
                        <div v-for="(decoder, index) in group.items" :key="index" class="diag-decoder">
                            <div class="diag-row text-body-2">{{ decoder.name }}</div>
                            <div class="diag-row">区分: {{ formatHardwareFlag(decoder) }}</div>
                            <div class="diag-row">最大解像度: {{ formatResolution(decoder.maxWidth, decoder.maxHeight) }}</div>
                            <div class="diag-row">最大フレームレート: {{ formatMaxFps(decoder.maxFps) }}</div>
                        </div>
                    </div>
                </template>
            </v-card-text>
            <v-card-actions>
                <v-spacer></v-spacer>
                <v-btn @click="dialogModel = false">閉じる</v-btn>
            </v-card-actions>
        </v-card>
    </v-dialog>
</template>

<script lang="ts">
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import { BackgroundAudio } from '@/platform/BackgroundAudio';
import type { BackgroundAudioStats } from '@/platform/BackgroundAudio';
import { loadVideoDecoders } from '@/platform/EpgsCodecs';
import {
    calcMbps,
    formatHardwareFlag,
    formatMaxFps,
    formatMbps,
    formatMegabytes,
    formatResolution,
    groupDecodersByMime,
    summarizeMpeg2Decoder,
    totalTrafficBytes,
    UNAVAILABLE_LABEL,
    type Mpeg2DecoderSummary,
    type TrafficSample,
    type VideoDecoderInfo,
} from '@/platform/appDiagnosticsUtils';

/** 通信量を読み直す間隔 (ミリ秒) */
const REFRESH_INTERVAL_MS = 2000;

@Component({})
class AppDiagnosticsDialog extends Vue {
    @Prop({ required: true }) public modelValue!: boolean;
    public trafficStats: BackgroundAudioStats | null = null;
    public mbps: number | null = null;
    public decoders: VideoDecoderInfo[] | null = null;
    public decodersLoading = false;
    private lastSample: TrafficSample | null = null;
    private trafficBusy = false;
    private timer: ReturnType<typeof setInterval> | null = null;
    private sessionId = 0;
    /**
     * バイト数を MB 表示にする
     * @param bytes: number | undefined 通信量
     * @return string 表示文字列
     */
    public formatMegabytes(bytes: number | undefined): string {
        return formatMegabytes(bytes);
    }
    /**
     * Mbps を表示にする
     * @param mbps: number | null 直近の速度
     * @return string 表示文字列
     */
    public formatMbps(mbps: number | null): string {
        return formatMbps(mbps);
    }
    /**
     * ハードウェア区分を表示にする
     * @param decoder: VideoDecoderInfo デコーダ
     * @return string 表示文字列
     */
    public formatHardwareFlag(decoder: VideoDecoderInfo): string {
        return formatHardwareFlag(decoder);
    }
    /**
     * 最大解像度を表示にする
     * @param width: number | null 最大幅
     * @param height: number | null 最大高さ
     * @return string 表示文字列
     */
    public formatResolution(width: number | null, height: number | null): string {
        return formatResolution(width, height);
    }
    /**
     * 最大フレームレートを表示にする
     * @param fps: number | null 最大 fps
     * @return string 表示文字列
     */
    public formatMaxFps(fps: number | null): string {
        return formatMaxFps(fps);
    }

    get dialogModel(): boolean {
        return this.modelValue;
    }
    set dialogModel(value: boolean) {
        this.$emit('update:modelValue', value);
    }
    get isMobile(): boolean {
        return this.$vuetify.display.smAndDown;
    }
    get audioOnlyLabel(): string {
        if (this.trafficStats === null) return UNAVAILABLE_LABEL;

        return this.trafficStats.audioOnly ? 'バックグラウンドで音声のみ再生中' : '音声のみ再生中ではありません';
    }
    get mpeg2Summary(): Mpeg2DecoderSummary {
        return summarizeMpeg2Decoder(this.decoders);
    }
    get decoderGroups(): { mime: string; items: VideoDecoderInfo[] }[] {
        return groupDecodersByMime(this.decoders ?? []);
    }

    @Watch('modelValue') public onVisibilityChanged(value: boolean): void {
        if (value === true) {
            this.startDiagnostics();
        } else {
            this.stopDiagnostics();
        }
    }
    public beforeUnmount(): void {
        this.stopDiagnostics();
    }

    /**
     * 診断を開始する。デコーダ一覧は 1 回だけ読み、通信量は一定間隔で読み直す。
     */
    private startDiagnostics(): void {
        this.stopDiagnostics();
        this.sessionId += 1;
        this.lastSample = null;
        this.mbps = null;
        this.trafficStats = null;
        this.decoders = null;
        this.decodersLoading = true;
        void this.loadDecoders();
        void this.refreshTraffic();
        this.timer = setInterval(() => {
            void this.refreshTraffic();
        }, REFRESH_INTERVAL_MS);
    }

    /**
     * 更新を止める。ダイアログを閉じたときと破棄時に呼ぶ。
     */
    private stopDiagnostics(): void {
        if (this.timer !== null) {
            clearInterval(this.timer);
            this.timer = null;
        }
        this.sessionId += 1;
    }

    /**
     * デコーダ一覧を読む。取得できなければ null のまま「取得できません」を出す。
     */
    private async loadDecoders(): Promise<void> {
        const session = this.sessionId;
        const decoders = await loadVideoDecoders();
        if (session !== this.sessionId) return;
        this.decoders = decoders;
        this.decodersLoading = false;
    }

    /**
     * 通信量を読み、前回との差から直近の Mbps を求める。読めなければ表示を「取得不可」に戻す。
     */
    private async refreshTraffic(): Promise<void> {
        if (this.trafficBusy) return;
        this.trafficBusy = true;
        const session = this.sessionId;
        try {
            const stats = await BackgroundAudio.getStats();
            if (session !== this.sessionId) return;
            const total = totalTrafficBytes(stats);
            const sample: TrafficSample | null = total === null ? null : { totalBytes: total, atMs: Date.now() };
            this.mbps = sample === null ? null : calcMbps(this.lastSample, sample);
            this.lastSample = sample;
            this.trafficStats = stats;
        } catch (err) {
            if (session !== this.sessionId) return;
            console.error(err);
            this.trafficStats = null;
            this.lastSample = null;
            this.mbps = null;
        } finally {
            this.trafficBusy = false;
        }
    }
}
export default toNative(AppDiagnosticsDialog);
</script>

<style scoped>
.app-diagnostics-body {
    overflow-wrap: anywhere;
}
.diag-row {
    margin-bottom: 2px;
}
.diag-group {
    margin-bottom: 12px;
}
.diag-decoder {
    margin: 4px 0 8px 8px;
    padding-left: 8px;
    border-left: 2px solid rgba(127, 127, 127, 0.35);
}
</style>
