<template>
    <div class="native-video-seek">
        <div v-if="!isLive" class="native-video-timeline">
            <div class="native-video-range">
                <input type="range" aria-label="再生位置" min="0" :max="totalDuration || 1" :value="displayPosition" :disabled="!ready || totalDuration <= 0" @change="onSeekInput" />
                <span v-for="chapter in chapters" :key="chapter.id" class="native-video-chapter" :style="{ left: `${chapter.startAt / totalDuration * 100}%` }" :title="chapter.title || 'チャプター'"></span>
            </div>
            <span>{{ formatTime(displayPosition) }} / {{ formatTime(totalDuration) }}</span>
        </div>
        <v-btn v-if="!isLive" icon="mdi-rewind-10" aria-label="10秒戻る" variant="text" color="white" size="small" :disabled="!ready" @click="$emit('seekBy', -10)"></v-btn>
        <v-btn v-if="!isLive" icon="mdi-fast-forward-10" aria-label="10秒進む" variant="text" color="white" size="small" :disabled="!ready" @click="$emit('seekBy', 10)"></v-btn>
    </div>
</template>

<script lang="ts">
import type { VideoChapter } from '../../../../../api';
import { formatNativeTime } from '@/util/NativeTimeFormat';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/**
 * ネイティブプレイヤーの録画シークバー。再生位置・時刻・チャプターマーカー・±10 秒を描く。
 * 親の操作バー (`.native-video-bar`) の flex に直接並ぶため、ルートは display: contents にしてある。
 * 位置の変更は emit だけで伝え、実際のシークは親が行う。
 */
@Component({})
class NativeSeekBar extends Vue {
    @Prop({ default: true })
    public isLive!: boolean;

    @Prop({ default: false })
    public ready!: boolean;

    @Prop({ default: 0 })
    public displayPosition!: number;

    @Prop({ default: 0 })
    public totalDuration!: number;

    @Prop({ default: () => [] })
    public chapters!: VideoChapter[];

    /** 時刻を `m:ss` / `h:mm:ss` で返す */
    public formatTime(seconds: number): string {
        return formatNativeTime(seconds);
    }

    /** つまみを動かして離したときの位置を親へ伝える */
    public onSeekInput(event: Event): void {
        this.$emit('seek', Number((event.target as HTMLInputElement).value));
    }
}

export default toNative(NativeSeekBar);
</script>
