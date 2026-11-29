<template>
    <section class="episode-group" :data-episode-key="episodeKey" v-bind:class="{ 'episode-group--compact': compact, 'episode-group--current': containsCurrent }">
        <button class="episode-group__header" type="button" :aria-expanded="expanded" @click="$emit('toggle')">
            <img :src="episode.thumbnail || './img/noimg.png'" alt="" class="episode-group__image" />
            <span class="episode-group__body">
                <strong>{{ episode.number === null ? '話数不明' : `第${episode.number}話` }}</strong>
                <span v-if="episode.title" class="episode-group__title">{{ episode.title }}</span>
                <span class="text-caption text-medium-emphasis">録画 {{ recordingCount }} 件 · 放送 {{ episode.broadcasts.length }} 回<span v-if="watchLabel"> · {{ watchLabel }}</span></span>
            </span>
            <v-icon>{{ expanded ? 'mdi-chevron-up' : 'mdi-chevron-down' }}</v-icon>
        </button>
        <div v-if="expanded" class="episode-group__content">
            <div class="d-flex align-center ga-1" v-if="episode.comment || episode.episodeId !== null">
                <SyobocalComment v-if="episode.comment" :comment="episode.comment" class="episode-group__comment"></SyobocalComment>
                <v-btn v-if="episode.episodeId !== null" icon variant="text" size="small" title="話数共通コメントを編集" aria-label="話数共通コメントを編集" @click="$emit('edit-comment', episode.episodeId)"><v-icon size="small">mdi-comment-edit-outline</v-icon></v-btn>
            </div>
            <section v-for="broadcast in episode.broadcasts" :key="broadcast.broadcastGroupKey" class="episode-group__broadcast">
                <div class="d-flex align-center flex-wrap ga-2">
                    <strong>{{ broadcastChannelLabel(broadcast) }}</strong>
                    <span v-if="broadcast.startAt !== null" class="text-caption">{{ new Date(broadcast.startAt).toLocaleString() }}</span>
                    <span v-if="broadcast.metadataStatus === 'recording-only'" class="text-caption text-medium-emphasis">放送回の情報なし (録画の値)</span>
                    <v-chip v-if="broadcast.metadataStatus === 'confirmed'" size="x-small">{{ airTypeLabel(broadcast.airType) }}</v-chip>
                </div>
                <div v-if="visibleSubTitle(broadcast)" class="episode-group__subtitle">{{ visibleSubTitle(broadcast) }}</div>
                <SyobocalComment v-if="broadcast.broadcastComment" :comment="broadcast.broadcastComment" class="episode-group__comment"></SyobocalComment>
                <SeriesEpisodeRecording v-for="recording in broadcast.recordings" :key="recording.recordedId" :recording="recording" :emitPlay="emitPlay" :current="recording.recordedId === currentRecordedId" :next="recording.recordedId === nextRecordedId" :recommendationReason="recommendation?.recordedId === recording.recordedId ? recommendation.reason : null" @play="$emit('play', $event)"></SeriesEpisodeRecording>
            </section>
        </div>
    </section>
</template>
<script lang="ts">
import * as apid from '../../../../api';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import SeriesEpisodeRecording from './SeriesEpisodeRecording.vue';
import SyobocalComment from './SyobocalComment.vue';
import { recommendEpisodeRecording } from '../../util/SeriesBestRecording';
@Component({ components: { SeriesEpisodeRecording, SyobocalComment }, emits: ['toggle', 'edit-comment', 'play'] })
class SeriesEpisodeGroup extends Vue {
    @Prop({ required: true }) readonly episode!: apid.SeriesEpisodeGroup;
    @Prop({ default: false }) readonly expanded!: boolean;
    // 以下は視聴画面の NextUp パネル用の任意項目。省略時はシリーズ詳細と同じ表示になる
    // compact: サムネイルを小さくする
    @Prop({ default: false }) readonly compact!: boolean;
    // emitPlay: 再生を router-link でなく 'play' の通知にする (配信方式を親が決める)
    @Prop({ default: false }) readonly emitPlay!: boolean;
    // 視聴中の録画 ID / 次に再生する録画 ID (該当の録画行へ「再生中」「次」を付ける)
    @Prop({ default: null }) readonly currentRecordedId!: number | null;
    @Prop({ default: null }) readonly nextRecordedId!: number | null;
    // 話数の位置へ移動するための DOM 属性の値 (SeriesCollectionHeatmap から話数一覧の該当話を探す)
    get episodeKey(): string {
        return this.episode.episodeId === null ? 'unknown' : String(this.episode.episodeId);
    }
    get containsCurrent(): boolean {
        return this.currentRecordedId !== null && this.episode.broadcasts.some(broadcast => broadcast.recordings.some(recording => recording.recordedId === this.currentRecordedId));
    }
    get recommendation(): { recordedId: number; reason: string } | null {
        return recommendEpisodeRecording(this.episode);
    }
    get recordingCount(): number { return this.episode.broadcasts.reduce((sum, broadcast) => sum + broadcast.recordings.length, 0); }
    get watchLabel(): string | null {
        return this.episode.watchStatus === 'watched' ? '視聴済み' : this.episode.watchStatus === 'watching' ? '視聴中' : this.episode.watchStatus === 'unwatched' ? '未視聴' : null;
    }
    /**
     * 放送回の見出しに出す局名。局名が無ければ局 ID、どちらも無ければ「放送局不明」(文字列の補完はしない)
     * @param broadcast 放送回グループ
     * @return 表示文字列
     */
    broadcastChannelLabel(broadcast: apid.SeriesEpisodeBroadcast): string {
        if (broadcast.channelName) return broadcast.channelName;
        return broadcast.channelId === null ? '放送局不明' : String(broadcast.channelId);
    }
    /**
     * 放送回のサブタイトルを表示用に整える。空白だけのものは無く、エピソード見出しと同じ文言なら重複表示しない
     * @param broadcast 放送回グループ
     * @return 表示するサブタイトル、表示しないときは null
     */
    visibleSubTitle(broadcast: apid.SeriesEpisodeBroadcast): string | null {
        const subTitle = typeof broadcast.subTitle === 'string' ? broadcast.subTitle.trim() : '';
        if (subTitle === '' || subTitle === this.episode.title) return null;
        return subTitle;
    }
    airTypeLabel(value: string): string {
        return ({ first: '初回', rerun: '再放送', delayed: '遅れ放送', unknown: '不明' } as Record<string, string>)[value] ?? '不明';
    }
}
export default toNative(SeriesEpisodeGroup);
</script>
<style scoped>
.episode-group { border-bottom: 1px solid rgba(var(--v-border-color), var(--v-border-opacity)); }
.episode-group__header { display: flex; width: 100%; align-items: center; gap: 12px; padding: 12px 4px; text-align: left; }
.episode-group__header:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
.episode-group__image { width: 112px; aspect-ratio: 16 / 9; object-fit: cover; flex: none; }
.episode-group__body { display: flex; flex: 1; min-width: 0; flex-direction: column; }
.episode-group__title, .episode-group__comment, .episode-group__subtitle { overflow-wrap: anywhere; }
.episode-group__subtitle { margin-top: 4px; }
.episode-group__content { padding: 0 8px 12px 16px; }
.episode-group--current { box-shadow: inset 3px 0 0 0 rgb(var(--v-theme-primary)); }
.episode-group--compact .episode-group__image { width: 64px; }
.episode-group--compact .episode-group__content { padding: 0 0 8px 0; }
.episode-group__broadcast { padding: 12px 0; border-top: 1px solid rgba(var(--v-border-color), var(--v-border-opacity)); }
@media (max-width: 599px) { .episode-group__image { width: 80px; } .episode-group__header { gap: 8px; } }
</style>
