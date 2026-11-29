<template>
    <div class="native-video-bar" :class="{ 'is-hidden': isBarHidden }" @pointerdown="onBarPointerDown" @focusin="onBarFocusIn" @focusout="onBarFocusOut">
        <NativeSeekBar
            :is-live="isLive"
            :ready="ready"
            :display-position="displayPosition"
            :total-duration="totalDuration"
            :chapters="chapters"
            :buffered-end="bufferedEnd"
            :cm-ranges="cmRanges"
            @seek="$emit('seek', $event)"
            @preview="seekPreview = $event"
        />
        <div class="native-video-controls-row">
            <div class="native-video-group">
                <v-btn
                    class="native-video-btn"
                    :icon="isPlaying === true ? 'mdi-pause' : 'mdi-play'"
                    :aria-label="isPlaying === true ? '一時停止' : '再生'"
                    :title="isPlaying === true ? '一時停止' : '再生'"
                    variant="text"
                    color="white"
                    :disabled="ready === false || ended === true"
                    @click="$emit('togglePlay')"
                ></v-btn>
                <template v-if="isLive === false">
                    <v-btn
                        class="native-video-btn"
                        icon="mdi-rewind-10"
                        aria-label="10秒戻る"
                        title="10秒戻る"
                        variant="text"
                        color="white"
                        :disabled="ready === false"
                        @click="$emit('seekBy', -10)"
                    ></v-btn>
                    <v-btn
                        class="native-video-btn"
                        icon="mdi-fast-forward-10"
                        aria-label="10秒進む"
                        title="10秒進む"
                        variant="text"
                        color="white"
                        :disabled="ready === false"
                        @click="$emit('seekBy', 10)"
                    ></v-btn>
                    <span class="native-video-time">{{ timeText }}</span>
                </template>
                <span v-else class="native-video-live">LIVE</span>
                <span v-if="showStatus" class="native-video-status" role="status" :title="statusText">{{ statusText }}</span>
            </div>
            <div class="native-video-group native-video-group-right">
                <v-menu
                    v-if="showQualityButton"
                    :model-value="menuActive"
                    location="top end"
                    @update:model-value="onMenuUpdate"
                >
                    <template #activator="{ props: activatorProps }">
                        <v-btn
                            v-bind="activatorProps"
                            class="native-video-btn"
                            icon="mdi-cog"
                            aria-label="画質"
                            title="画質"
                            variant="text"
                            color="white"
                        ></v-btn>
                    </template>
                    <v-card class="menu-card native-video-quality-card">
                        <div class="menu-card-body">
                            <v-list density="compact" aria-label="画質">
                                <v-list-item
                                    v-for="option in qualityOptions"
                                    :key="option.mode"
                                    :title="option.label"
                                    :subtitle="option.description"
                                    :active="option.mode === currentQualityMode"
                                    @click="onSelectQuality(option.mode)"
                                ></v-list-item>
                            </v-list>
                        </div>
                    </v-card>
                </v-menu>
                <v-btn
                    class="native-video-btn"
                    :class="{ 'is-spinning': reloading === true }"
                    icon="mdi-reload"
                    aria-label="プレイヤーを再読み込み"
                    title="プレイヤーを再読み込み"
                    variant="text"
                    color="white"
                    :disabled="reloading === true"
                    @click="$emit('reload')"
                ></v-btn>
                <v-btn
                    class="native-video-btn"
                    icon="mdi-camera"
                    aria-label="キャプチャ"
                    title="キャプチャ"
                    variant="text"
                    color="white"
                    :disabled="capturing"
                    @click="$emit('capture')"
                ></v-btn>
            </div>
        </div>
    </div>
</template>

<script lang="ts">
import type { VideoChapter } from '../../../../../api';
import NativeSeekBar from './NativeSeekBar.vue';
import { formatNativeTime } from '@/util/NativeTimeFormat';
import type { NativeSeekRange } from '@/util/NativeSeekBarUtil';
import { resolveDisplayPosition } from '@/util/NativeSeekBarUtil';
import type { NativeQualityOption } from '@/util/NativePlaybackOperationUtil';
import { shouldEmitQualityChange } from '@/util/NativePlaybackOperationUtil';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/**
 * ネイティブプレイヤーの操作バー。上段に録画のシークバー、下段に再生・±10 秒・時刻 (またはライブ表示) と
 * 画質・再読み込み・キャプチャを並べる。状態は親から props で受け取り、操作は emit で親へ返す (再生そのものは持たない)。
 *
 * 表示制御: `visible` が false のときは隠すが、ポインタ操作中・フォーカス中・画質メニュー表示中は隠さない。
 * 自動非表示のタイマーはこのコンポーネントに持たず、親 (NativeVideo) が `visible` と `interaction-start` / `interaction-end` で管理する。
 */
@Component({ components: { NativeSeekBar } })
class NativeVideoControls extends Vue {
    @Prop({ default: true })
    public isLive!: boolean;

    @Prop({ default: false })
    public ready!: boolean;

    /** 再生ボタンを一時停止のアイコンにするか (親が再生意図から決める) */
    @Prop({ default: false })
    public isPlaying!: boolean;

    @Prop({ default: false })
    public ended!: boolean;

    @Prop({ default: false })
    public capturing!: boolean;

    @Prop({ default: 0 })
    public displayPosition!: number;

    @Prop({ default: 0 })
    public totalDuration!: number;

    @Prop({ default: () => [] })
    public chapters!: VideoChapter[];

    /** 状態・エラー文言。操作バーを埋めないよう、読み込み中・停止・エラーのときだけ小さく出す */
    @Prop({ default: '' })
    public statusText!: string;

    /**
     * 統計文言。互換のため受け取るだけで描画しない (統計は詳細統計パネルへ集約済み)。
     */
    @Prop({ default: '' })
    public statsText!: string;

    /** バッファ済みの終端位置 (絶対位置・秒)。0 は未確認 */
    @Prop({ default: 0 })
    public bufferedEnd!: number;

    /** 操作バーを出すか。false でも、ポインタ操作中・フォーカス中・画質メニュー表示中は隠さない */
    @Prop({ default: true })
    public visible!: boolean;

    /** 再読み込み中。再読み込みボタンを無効にする */
    @Prop({ default: false })
    public reloading!: boolean;

    /** CM 区間 (秒)。シークバー上に帯で出す */
    @Prop({ default: () => [] })
    public cmRanges!: NativeSeekRange[];

    /** 画質メニューの項目。空なら設定ボタンを出さない */
    @Prop({ default: () => [] })
    public qualityOptions!: NativeQualityOption[];

    /** 選択中の画質 (mode)。無ければ null */
    @Prop({ default: null })
    public currentQualityMode!: number | null;

    /** ドラッグ中・確定直後のシーク位置 (シークバーから届く)。時刻表示に使う */
    public seekPreview: number | null = null;

    /** ポインタを押している間 */
    public pointerActive = false;

    /** 操作バー内にフォーカスがある間 */
    public focusActive = false;

    /** 画質メニューを開いている間 */
    public menuActive = false;

    private static readonly WINDOW_POINTER_END_EVENTS = ['pointerup', 'pointercancel'];

    /** 操作中 (押下中・フォーカス中・メニュー表示中) か。親の自動非表示を止める根拠 */
    public get isInteracting(): boolean {
        return this.pointerActive || this.focusActive || this.menuActive;
    }

    /** 隠してよいか。操作中は隠さない */
    public get isBarHidden(): boolean {
        return this.visible === false && this.isInteracting === false;
    }

    /** 設定ボタン (画質メニュー) を出すか */
    public get showQualityButton(): boolean {
        return this.qualityOptions.length > 0;
    }

    /** 時刻表示 (ドラッグ中・確定直後の位置を優先) */
    public get timeText(): string {
        const position = resolveDisplayPosition(this.seekPreview, this.displayPosition, this.totalDuration);

        return `${formatNativeTime(position)} / ${formatNativeTime(this.totalDuration)}`;
    }

    /** 状態文言は、読み込み中・停止・エラーのときだけ出す (再生中・一時停止中はアイコンで足りる) */
    public get showStatus(): boolean {
        return this.statusText !== '' && (this.ready === false || this.ended === true);
    }

    public mounted(): void {
        for (const name of NativeVideoControls.WINDOW_POINTER_END_EVENTS) {
            window.addEventListener(name, this.onWindowPointerEnd);
        }
    }

    public beforeUnmount(): void {
        for (const name of NativeVideoControls.WINDOW_POINTER_END_EVENTS) {
            window.removeEventListener(name, this.onWindowPointerEnd);
        }
        if (this.isInteracting === true) this.$emit('interaction-end');
    }

    public onBarPointerDown(): void {
        this.setInteraction('pointer', true);
    }

    /** 指を離したのは操作バーの外でもよいので window で受ける */
    public onWindowPointerEnd(): void {
        this.setInteraction('pointer', false);
    }

    public onBarFocusIn(): void {
        this.setInteraction('focus', true);
    }

    /** バー内の別の要素へ移っただけなら操作中のまま保つ */
    public onBarFocusOut(event: FocusEvent): void {
        const next = event.relatedTarget;
        const bar = this.$el as HTMLElement | null;
        if (next instanceof Node && bar !== null && bar.contains(next) === true) return;
        this.setInteraction('focus', false);
    }

    /**
     * 画質メニューの開閉 (v-menu から届く)。開いている間は操作中扱いにして自動非表示を止める
     * @param open 開いたか
     */
    public onMenuUpdate(open: boolean): void {
        this.setInteraction('menu', open === true);
    }

    /**
     * 画質メニューを開く (設定ボタンを押したのと同じ状態にする)。画質の選択肢が無ければ何もしない
     */
    public openQualityMenu(): void {
        if (this.showQualityButton === false) return;
        this.setInteraction('menu', true);
    }

    /**
     * 画質を選んだ。メニューを閉じ、今の画質と違うときだけ親へ伝える (配信の切替は親と VideoContainer が行う)
     * @param mode 選んだ画質の mode
     */
    public onSelectQuality(mode: number): void {
        this.setInteraction('menu', false);
        if (shouldEmitQualityChange(mode, this.currentQualityMode) === false) return;
        this.$emit('qualityChange', mode);
    }

    /** 操作中かどうかが変わったときだけ interaction-start / interaction-end を出す */
    private setInteraction(kind: 'pointer' | 'focus' | 'menu', active: boolean): void {
        const before = this.isInteracting;
        if (kind === 'pointer') this.pointerActive = active;
        else if (kind === 'focus') this.focusActive = active;
        else this.menuActive = active;
        const after = this.isInteracting;
        if (before === after) return;
        this.$emit(after === true ? 'interaction-start' : 'interaction-end');
    }
}

export default toNative(NativeVideoControls);
</script>
