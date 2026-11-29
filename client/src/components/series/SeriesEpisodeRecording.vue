<template>
    <div class="recording-row" v-bind:class="{ 'is-current': current, 'is-next': next }">
        <div class="recording-row__details">
            <v-chip v-if="current" size="x-small" color="primary" label class="mr-1">再生中</v-chip>
            <v-chip v-else-if="next" size="x-small" variant="outlined" label class="mr-1">次</v-chip>
            <v-chip v-if="recommendationReason !== null" size="x-small" color="primary" label class="mr-1">おすすめ · {{ recommendationReason }}</v-chip>
            <router-link :to="`/recorded/detail/${recording.recordedId}`">録画 #{{ recording.recordedId }}</router-link>
            <span class="text-caption text-medium-emphasis ml-2">{{ fileSummary }}</span>
            <span class="text-caption text-medium-emphasis ml-2" :title="qualityTooltip">{{ qualityLabel }}</span>
            <span v-if="unknownReasonText !== null" class="text-caption text-medium-emphasis ml-2">({{ unknownReasonText }})</span>
        </div>
        <v-btn v-if="current === false && emitPlay === true" class="recording-row__play" size="small" variant="tonal" prepend-icon="mdi-play" v-on:click="$emit('play', recording)">{{ hasEncoded ? '再生' : '再生方法を選ぶ' }}</v-btn>
        <v-btn v-else-if="current === false" class="recording-row__play" size="small" variant="tonal" prepend-icon="mdi-play" :to="playRoute">{{ hasEncoded ? '再生' : '再生方法を選ぶ' }}</v-btn>
    </div>
</template>
<script lang="ts">
import * as apid from '../../../../api';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import { describeUnknownQualityReasons } from '../../util/SeriesBestRecording';

// emitPlay: true のとき再生は router-link せず 'play' を親へ通知する (視聴画面の配信方式を親が決めるため)
// current / next: 視聴画面で「再生中」「次」を示す。current のときは再生ボタンを出さない
@Component({ emits: ['play'] })
class SeriesEpisodeRecording extends Vue {
    @Prop({ required: true }) readonly recording!: apid.SeriesEpisodeRecording;
    @Prop({ default: false }) readonly emitPlay!: boolean;
    @Prop({ default: false }) readonly current!: boolean;
    @Prop({ default: false }) readonly next!: boolean;
    @Prop({ default: null }) readonly recommendationReason!: string | null;

    get fileSummary(): string {
        return this.recording.videoFiles.map(file => file.name || (file.type === 'ts' ? 'TS' : 'エンコード')).join(' / ');
    }
    // 「検証済み正常」はドロップログで異常が無いと確認できたもの。「正常相当」は録画結果かファイル検査で異常が無いと確認できただけ
    get qualityLabel(): string {
        return ({ 'verified-normal': '検証済み正常', 'assumed-normal': '正常相当', 'drop-detected': 'Drop 検出',
            'scramble-detected': '映像音声異常', incomplete: '欠落', unknown: '品質不明' } as Record<string, string>)[this.recording.qualityLevel] ?? '品質不明';
    }
    get qualityTooltip(): string | undefined {
        switch (this.recording.qualityLevel) {
            case 'verified-normal': return 'ドロップログで異常が無いことを確認済み';
            case 'assumed-normal': return '正常相当: 録画結果かファイル検査に異常は無いが、ドロップログでは確認していない';
            case 'unknown': return `判定材料が不足: ${describeUnknownQualityReasons(this.recording.qualityReasonCodes)}`;
            default: return undefined;
        }
    }
    // 品質不明の理由。サーバが理由を付けていなければ判定材料不足として出す
    get unknownReasonText(): string | null {
        return this.recording.qualityLevel === 'unknown' ? describeUnknownQualityReasons(this.recording.qualityReasonCodes) : null;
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
.recording-row__play { flex: 0 0 auto; }
.recording-row.is-current { font-weight: 600; }
</style>
