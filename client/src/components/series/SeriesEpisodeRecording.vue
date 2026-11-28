<template>
    <div class="recording-row">
        <div class="recording-row__details">
            <router-link :to="`/recorded/detail/${recording.recordedId}`">録画 #{{ recording.recordedId }}</router-link>
            <span class="text-caption text-medium-emphasis ml-2">{{ fileSummary }}</span>
            <span class="text-caption text-medium-emphasis ml-2">{{ qualityLabel }}</span>
        </div>
        <v-btn size="small" variant="tonal" prepend-icon="mdi-play" :to="playRoute">{{ hasEncoded ? '再生' : '再生方法を選ぶ' }}</v-btn>
    </div>
</template>
<script lang="ts">
import * as apid from '../../../../api';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

@Component
class SeriesEpisodeRecording extends Vue {
    @Prop({ required: true }) readonly recording!: apid.SeriesEpisodeRecording;

    get fileSummary(): string {
        return this.recording.videoFiles.map(file => file.name || (file.type === 'ts' ? 'TS' : 'エンコード')).join(' / ');
    }
    get qualityLabel(): string {
        return ({ 'verified-normal': '正常', 'assumed-normal': '正常相当', 'drop-detected': 'Drop 検出',
            'scramble-detected': '映像音声異常', incomplete: '欠落', unknown: '品質不明' } as Record<string, string>)[this.recording.qualityLevel] ?? '品質不明';
    }
    get hasEncoded(): boolean { return this.recording.videoFiles.some(file => file.type === 'encoded'); }
    get playRoute(): object | string {
        const video = this.recording.videoFiles.find(file => file.type === 'encoded');
        return video
            ? { path: '/recorded/watch', query: { videoId: String(video.id), recordedId: String(this.recording.recordedId) } }
            : `/recorded/detail/${this.recording.recordedId}`;
    }
}
export default toNative(SeriesEpisodeRecording);
</script>
<style scoped>
.recording-row { display: flex; align-items: center; gap: 8px; padding: 8px 0; }
.recording-row__details { flex: 1; min-width: 0; overflow-wrap: anywhere; }
</style>
