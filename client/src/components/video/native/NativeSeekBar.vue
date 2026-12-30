<template>
    <div v-if="!isLive && !isExternal" class="native-video-seek">
        <div class="native-video-range">
            <div class="native-video-track" aria-hidden="true">
                <span v-for="(segment, index) in cmSegments" :key="`cm-${index}`" class="native-video-cm" :style="{ left: `${segment.left}%`, width: `${segment.width}%` }"></span>
                <span class="native-video-buffered" :style="{ width: `${bufferedPercent}%` }"></span>
                <span class="native-video-played" :style="{ width: `${progressPercent}%` }"></span>
            </div>
            <span v-for="mark in chapterMarks" :key="mark.key" class="native-video-chapter" :style="{ left: `${mark.left}%` }" :title="mark.title || 'チャプター'"></span>
            <span class="native-video-thumb" aria-hidden="true" :style="{ left: `${progressPercent}%` }"></span>
            <span v-if="sceneSearch !== null && dragValue !== null" class="native-video-scene-preview" aria-hidden="true" :style="scenePreviewStyle"></span>
            <input
                class="native-video-input"
                type="range"
                aria-label="再生位置"
                min="0"
                :max="seekMax"
                :value="shownPosition"
                :disabled="!ready || !seekable"
                @input="onInput"
                @change="onChange"
            />
        </div>
    </div>
</template>

<script lang="ts">
import type { VideoChapter, VideoSceneSearch } from '../../../../../api';
import type { NativeSeekRange } from '@/util/NativeSeekBarUtil';
import Util from '@/util/Util';
import { getSceneFrameIndex } from '@/util/SceneSearchControls';
import {
    computeBufferedRatio,
    computeChapterPositions,
    computeProgressRatio,
    computeRangeSegments,
    isSeekable,
    resolveDisplayPosition,
    resolveSeekInputMax,
    resolveSeekTarget,
} from '@/util/NativeSeekBarUtil';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';

/**
 * ネイティブプレイヤーの録画シークバー。バッファ位置・再生位置・チャプター・CM 区間とつまみを描く。
 * 操作バー (NativeVideoControls) の上段に置く。位置の変更は emit だけで伝え、実際のシークは親が行う
 * (ネイティブプラグインは直接呼ばない)。
 *
 * - `input` (ドラッグ中) ではつまみの位置をローカルに保持し、ネイティブ時計の更新で戻らないようにする
 * - `change` (離した時) に確定位置を 1 回だけ `seek` で送る。離した直後は親の再生位置が追いつくまで確定値を見せる
 * - `preview` は親の時刻表示を合わせるため、ドラッグ中・確定直後の値 (無くなったら null) を送る
 */
@Component({})
class NativeSeekBar extends Vue {
    @Prop({ default: true })
    public isLive!: boolean;

    @Prop({ default: false })
    public isExternal!: boolean;

    @Prop({ default: false })
    public ready!: boolean;

    @Prop({ default: 0 })
    public displayPosition!: number;

    @Prop({ default: 0 })
    public totalDuration!: number;

    @Prop({ default: () => [] })
    public chapters!: VideoChapter[];

    @Prop({ default: null })
    public sceneSearch!: VideoSceneSearch | null;

    /** バッファ済みの終端位置 (秒) */
    @Prop({ default: 0 })
    public bufferedEnd!: number;

    /** CM 区間 (秒)。親が録画のチャプターから求めて渡す */
    @Prop({ default: () => [] })
    public cmRanges!: NativeSeekRange[];

    /** ドラッグ中の位置 (離すまで)。無ければ null */
    public dragValue: number | null = null;

    /** 離した直後の確定位置。親の再生位置が変わるまで保持する */
    public settleValue: number | null = null;

    public get seekable(): boolean {
        return isSeekable(this.totalDuration);
    }

    public get seekMax(): number {
        return resolveSeekInputMax(this.totalDuration);
    }

    /** つまみと再生済み帯に出す位置 (秒) */
    public get shownPosition(): number {
        return resolveDisplayPosition(this.dragValue ?? this.settleValue, this.displayPosition, this.totalDuration);
    }

    public get progressPercent(): number {
        return computeProgressRatio(this.shownPosition, this.totalDuration) * 100;
    }

    public get scenePreviewStyle(): Record<string, string> {
        const search = this.sceneSearch;
        if (search === null || this.dragValue === null) return {};
        const index = getSceneFrameIndex(this.dragValue, search);
        const column = index % search.columns;
        const row = Math.floor(index / search.columns);
        const tileUrl = `${window.location.origin}${Util.getSubDirectory()}${search.tileUrl}`;
        return {
            left: `max(4px, min(calc(${computeProgressRatio(this.dragValue, this.totalDuration) * 100}% - 80px), calc(100% - 164px)))`,
            backgroundImage: `url("${tileUrl}")`,
            backgroundSize: `${search.columns * 160}px ${search.rows * 90}px`,
            backgroundPosition: `-${column * 160}px -${row * 90}px`,
        };
    }

    public get bufferedPercent(): number {
        return computeBufferedRatio(this.bufferedEnd, this.totalDuration) * 100;
    }

    public get chapterMarks() {
        return computeChapterPositions(this.chapters, this.totalDuration);
    }

    public get cmSegments() {
        return computeRangeSegments(this.cmRanges, this.totalDuration);
    }

    /** 親の再生位置が更新されたら、離した直後の確定値を外して親の値へ戻す */
    @Watch('displayPosition')
    public onDisplayPositionChange(): void {
        if (this.settleValue === null) return;
        this.settleValue = null;
        if (this.dragValue === null) this.$emit('preview', null);
    }

    /** ドラッグ中。つまみの位置だけを保持し、seek は送らない */
    public onInput(event: Event): void {
        const target = resolveSeekTarget(Number((event.target as HTMLInputElement).value), this.totalDuration);
        if (target === null) return;
        this.dragValue = target;
        this.$emit('preview', target);
    }

    /** 離した (確定した)。確定位置を 1 回だけ親へ送る */
    public onChange(event: Event): void {
        const target = resolveSeekTarget(Number((event.target as HTMLInputElement).value), this.totalDuration);
        this.dragValue = null;
        if (target === null) return;
        this.settleValue = target;
        this.$emit('preview', target);
        this.$emit('seek', target);
    }
}

export default toNative(NativeSeekBar);
</script>
