<template>
    <div class="native-video-bar" :class="{ 'is-hidden': isBarHidden }" @pointerdown="onBarPointerDown" @focusin="onBarFocusIn" @focusout="onBarFocusOut">
        <NativeSeekBar
            :is-live="isLive"
            :is-external="isExternal"
            :ready="ready"
            :display-position="displayPosition"
            :total-duration="totalDuration"
            :chapters="chapters"
            :scene-search="sceneSearch"
            :buffered-end="bufferedEnd"
            :cm-ranges="cmRanges"
            @seek="$emit('seek', $event)"
            @preview="seekPreview = $event"
        />
        <div class="native-video-controls-row">
            <div class="native-video-group">
                <v-btn
                    class="native-video-btn native-video-play"
                    :icon="isPlaying === true ? 'mdi-pause' : 'mdi-play'"
                    :aria-label="isPlaying === true ? '一時停止' : '再生'"
                    :title="isPlaying === true ? '一時停止' : '再生'"
                    variant="text"
                    color="white"
                    :disabled="ready === false || ended === true"
                    @click="$emit('togglePlay')"
                ></v-btn>
                <div class="native-video-volume">
                    <v-btn class="native-video-btn" :icon="volume === 0 ? 'mdi-volume-off' : 'mdi-volume-high'"
                        :aria-label="volume === 0 ? 'ミュート解除' : 'ミュート'" variant="text" color="white"
                        @click="$emit('toggleMute')"></v-btn>
                    <input class="native-video-volume-slider" type="range" min="0" max="1" step="0.01" :value="volume"
                        aria-label="音量" @input="onVolumeInput" />
                </div>
                <span v-if="isLive === false && isExternal === false" class="native-video-time">{{ timeText }}</span>
                <button v-else-if="isLive" type="button" class="native-video-live" aria-label="ライブの最新位置へ移動" :disabled="!ready" @click="$emit('syncLive')">LIVE</button>
            </div>
            <div class="native-video-group native-video-group-right">
                <v-btn v-if="hasSubtitles" class="native-video-btn native-video-subtitle-toggle" :icon="subtitlesVisible ? 'mdi-subtitles' : 'mdi-subtitles-outline'"
                    :aria-label="subtitlesVisible ? '字幕を隠す' : '字幕を表示'" :title="subtitlesVisible ? '字幕を隠す' : '字幕を表示'" :aria-pressed="subtitlesVisible"
                    variant="text" color="white" @click="$emit('toggleSubtitles')"></v-btn>
                <v-btn class="native-video-btn" :class="{ 'is-spinning': reloading }" icon="mdi-reload"
                    aria-label="再読み込み" title="再読み込み" variant="text" color="white"
                    :disabled="reloading" @click="$emit('reload')"></v-btn>
                <v-btn v-if="!isExternal" class="native-video-btn" icon="mdi-camera" aria-label="キャプチャ" title="キャプチャ"
                    variant="text" color="white" :disabled="capturing || !ready" @click="$emit('capture')"></v-btn>
                <v-menu :model-value="menuActive" location="top end" :close-on-content-click="false" @update:model-value="onMenuUpdate">
                    <template #activator="{ props: activatorProps }">
                        <v-btn v-bind="activatorProps" class="native-video-btn" icon="mdi-cog"
                            aria-label="設定" title="設定" variant="text" color="white"></v-btn>
                    </template>
                    <v-card class="menu-card native-video-quality-card" theme="dark">
                        <div class="menu-card-body">
                            <v-list density="compact" aria-label="プレイヤー設定">
                                <template v-if="settingsPage === 'main'">
                                    <v-list-item v-if="showQualityButton" title="画質" :subtitle="qualityLabel"
                                        append-icon="mdi-chevron-right" @click="settingsPage = 'quality'"></v-list-item>
                                    <v-list-item v-if="audioTracks > 1" title="音声" :subtitle="audioTrack === null ? '' : audioLabel(audioTrack)"
                                        append-icon="mdi-chevron-right" @click="settingsPage = 'audio'"></v-list-item>
                                    <v-list-item v-if="!isLive && !isExternal" title="再生速度" :subtitle="formatRate(playbackRate)"
                                        append-icon="mdi-chevron-right" @click="settingsPage = 'speed'"></v-list-item>
                                    <v-list-item v-if="!isLive && !isExternal" :title="loop ? 'ループ再生：オン' : 'ループ再生：オフ'"
                                        @click="$emit('toggleLoop')"></v-list-item>
                                    <v-list-item v-if="hasComments" :title="commentsVisible ? '実況表示：オン' : '実況表示：オフ'"
                                        @click="$emit('toggleComments')"></v-list-item>
                                    <v-list-item v-if="hasSubtitles" :title="subtitlesVisible ? '字幕表示：オン' : '字幕表示：オフ'"
                                        @click="$emit('toggleSubtitles')"></v-list-item>
                                    <v-list-item v-if="!isLive && !isExternal" :title="cmAutoSkip ? 'CM 自動スキップ：オン' : 'CM 自動スキップ：オフ'"
                                        @click="$emit('toggleCmSkip')"></v-list-item>
                                    <v-list-item v-if="!isExternal" title="詳細統計" @click="onOpenStatistics"></v-list-item>
                                </template>
                                <template v-else>
                                    <v-list-item title="設定へ戻る" prepend-icon="mdi-chevron-left" @click="settingsPage = 'main'"></v-list-item>
                                    <template v-if="settingsPage === 'quality'">
                                        <v-list-item v-for="option in qualityOptions" :key="option.mode"
                                            :title="option.label" :subtitle="option.description" :active="option.mode === currentQualityMode"
                                            @click="onSelectQuality(option.mode)"></v-list-item>
                                    </template>
                                    <template v-else-if="settingsPage === 'audio'">
                                        <v-list-item v-for="index in audioTracks" :key="index" :title="audioLabel(index - 1)"
                                            :active="index - 1 === audioTrack" @click="onSelectAudio(index - 1)"></v-list-item>
                                    </template>
                                    <template v-else>
                                        <v-list-item v-for="rate in speeds" :key="rate" :title="formatRate(rate)"
                                            :active="rate === playbackRate" @click="onSelectRate(rate)"></v-list-item>
                                    </template>
                                </template>
                            </v-list>
                        </div>
                    </v-card>
                </v-menu>
                <v-btn v-if="pipAvailable" class="native-video-btn" icon="mdi-picture-in-picture-bottom-right"
                    aria-label="ピクチャーインピクチャー" variant="text" color="white" @click="$emit('enterPip')"></v-btn>
                <v-btn v-if="dataBroadcastingAvailable" class="native-video-btn" icon="mdi-television-guide"
                    :aria-label="dataBroadcastingEnabled ? 'データ放送を閉じる' : 'データ放送を表示'" :aria-pressed="dataBroadcastingEnabled"
                    :color="dataBroadcastingEnabled ? 'primary' : 'white'" variant="text" @click="$emit('toggleDataBroadcasting')"></v-btn>
                <v-btn class="native-video-btn" :icon="fullscreen ? 'mdi-fullscreen-exit' : 'mdi-fullscreen'"
                    :aria-label="fullscreen ? '全画面解除' : '全画面'" variant="text" color="white"
                    @click="$emit('toggleFullscreen')"></v-btn>
            </div>
        </div>
        <v-menu v-if="sceneSearch !== null" location="top start">
            <template #activator="{ props: sceneMenuProps }">
                <v-btn v-bind="sceneMenuProps" class="native-video-scene-list" size="small" variant="tonal" aria-label="シーン一覧">シーン一覧</v-btn>
            </template>
            <v-list class="native-video-scene-menu" density="compact" aria-label="シーン一覧">
                <v-list-item v-for="(timestamp, index) in sceneSearch.timestamps" :key="index"
                    :title="formatSceneTime(timestamp) + ' から'" @click="$emit('seek', timestamp)"></v-list-item>
            </v-list>
        </v-menu>
        <span v-if="showStatus" class="native-video-status" role="status">{{ statusText }}</span>
    </div>
</template>

<script lang="ts">
import type { VideoChapter, VideoSceneSearch } from '../../../../../api';
import { PLAYER_PLAYBACK_SPEEDS } from '@/util/PlayerPlaybackSpeeds';
import NativeSeekBar from './NativeSeekBar.vue';
import { formatNativeTime } from '@/util/NativeTimeFormat';
import type { NativeSeekRange } from '@/util/NativeSeekBarUtil';
import { resolveDisplayPosition } from '@/util/NativeSeekBarUtil';
import type { NativeQualityOption } from '@/util/NativePlaybackOperationUtil';
import { shouldEmitQualityChange } from '@/util/NativePlaybackOperationUtil';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/**
 * ネイティブプレイヤーの操作バー。DPlayer と同様に録画シークバーの下へ再生・音量・時刻と右側の操作群を並べる。状態は親から props で受け取り、操作は emit で親へ返す (再生そのものは持たない)。
 *
 * 表示制御: `visible` が false のときは隠すが、ポインタ操作中・フォーカス中・画質メニュー表示中は隠さない。
 * 自動非表示のタイマーはこのコンポーネントに持たず、親 (NativeVideo) が `visible` と `interaction-start` / `interaction-end` で管理する。
 */
@Component({ components: { NativeSeekBar } })
class NativeVideoControls extends Vue {
    @Prop({ default: true })
    public isLive!: boolean;

    @Prop({ default: false })
    public isExternal!: boolean;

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

    @Prop({ default: null })
    public sceneSearch!: VideoSceneSearch | null;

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

    @Prop({ default: 1 })
    public volume!: number;

    @Prop({ default: 1 })
    public playbackRate!: number;

    @Prop({ default: false })
    public fullscreen!: boolean;

    @Prop({ default: false })
    public loop!: boolean;

    @Prop({ default: true })
    public commentsVisible!: boolean;

    @Prop({ default: false })
    public hasComments!: boolean;

    @Prop({ default: false })
    public hasSubtitles!: boolean;

    @Prop({ default: false })
    public dataBroadcastingAvailable!: boolean;

    @Prop({ default: false })
    public dataBroadcastingEnabled!: boolean;

    @Prop({ default: false })
    public subtitlesVisible!: boolean;

    /** CM 自動スキップの設定値 (設定メニューの表示に使う) */
    @Prop({ default: false })
    public cmAutoSkip!: boolean;

    @Prop({ default: 0 })
    public audioTracks!: number;

    @Prop({ default: null })
    public audioTrack!: number | null;

    @Prop({ default: false })
    public pipAvailable!: boolean;

    public readonly speeds = PLAYER_PLAYBACK_SPEEDS;
    public settingsPage: 'main' | 'quality' | 'audio' | 'speed' = 'main';

    public get qualityLabel(): string {
        return this.qualityOptions.find(option => option.mode === this.currentQualityMode)?.label ?? '';
    }

    public formatRate(rate: number): string {
        return rate === 1 ? '標準' : `${rate}倍`;
    }

    public onVolumeInput(event: Event): void {
        this.$emit('volume-change', (event.target as HTMLInputElement).valueAsNumber);
    }

    public audioLabel(index: number): string {
        return index === 0 ? '主音声' : index === 1 ? '副音声' : `音声 ${index + 1}`;
    }

    public onSelectAudio(index: number): void {
        this.$emit('audio-change', index);
        this.onMenuUpdate(false);
    }

    public onSelectRate(rate: number): void {
        this.$emit('rate-change', rate);
        this.onMenuUpdate(false);
    }

    public onOpenStatistics(): void {
        this.onMenuUpdate(false);
        this.$emit('statistics');
    }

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

    public formatSceneTime(seconds: number): string {
        return formatNativeTime(seconds);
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
        this.settingsPage = 'main';
        this.setInteraction('menu', open === true);
    }

    /**
     * 画質メニューを開く (設定ボタンを押したのと同じ状態にする)。画質の選択肢が無ければ何もしない
     */
    public openQualityMenu(): void {
        if (this.showQualityButton === false) return;
        this.settingsPage = 'quality';
        this.setInteraction('menu', true);
    }

    /**
     * 画質を選んだ。メニューを閉じ、今の画質と違うときだけ親へ伝える (配信の切替は親と VideoContainer が行う)
     * @param mode 選んだ画質の mode
     */
    public onSelectQuality(mode: number): void {
        this.onMenuUpdate(false);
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
