<template>
    <div class="native-video-bar">
        <NativeSeekBar
            :is-live="isLive"
            :ready="ready"
            :display-position="displayPosition"
            :total-duration="totalDuration"
            :chapters="chapters"
            @seek="$emit('seek', $event)"
            @seek-by="$emit('seekBy', $event)"
        />
        <v-btn :icon="isPlaying === true ? 'mdi-pause' : 'mdi-play'" variant="text" color="white" size="small" :disabled="ready === false || ended === true" @click="$emit('togglePlay')"></v-btn>
        <v-btn icon="mdi-camera" aria-label="キャプチャ" variant="text" color="white" size="small" :disabled="capturing" @click="$emit('capture')"></v-btn>
        <div class="native-video-status">{{ statusText }}</div>
        <div v-if="ready === true" class="native-video-stats">{{ statsText }}</div>
        <div class="native-video-note">ネイティブプレイヤーでは字幕は未対応です</div>
    </div>
</template>

<script lang="ts">
import type { VideoChapter } from '../../../../../api';
import NativeSeekBar from './NativeSeekBar.vue';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/**
 * ネイティブプレイヤーの操作バー。再生・一時停止・キャプチャ・状態・統計を描く。
 * 状態は親から props で受け取り、操作は emit で親へ返す (再生そのものは持たない)。
 */
@Component({ components: { NativeSeekBar } })
class NativeVideoControls extends Vue {
    @Prop({ default: true })
    public isLive!: boolean;

    @Prop({ default: false })
    public ready!: boolean;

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

    @Prop({ default: '' })
    public statusText!: string;

    @Prop({ default: '' })
    public statsText!: string;
}

export default toNative(NativeVideoControls);
</script>
