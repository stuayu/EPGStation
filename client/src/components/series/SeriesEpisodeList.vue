<template>
    <div>
        <div class="d-flex ga-2 flex-wrap mb-2">
            <v-btn size="small" variant="text" @click="$emit('expand-all')">全展開</v-btn>
            <v-btn size="small" variant="text" @click="$emit('collapse-all')">全折りたたみ</v-btn>
        </div>
        <SeriesEpisodeGroup v-for="episode in episodes" :key="keyOf(episode)" :episode="episode" :expanded="expanded.includes(keyOf(episode))" @toggle="$emit('toggle', keyOf(episode))" @edit-comment="$emit('edit-comment', $event)"></SeriesEpisodeGroup>
        <v-alert v-if="episodes.length === 0" type="info">この放送局の録画はありません</v-alert>
    </div>
</template>
<script lang="ts">
import * as apid from '../../../../api';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import SeriesEpisodeGroup from './SeriesEpisodeGroup.vue';
import { seriesEpisodeGroupKey } from '../../util/SeriesEpisodeGroupKey';
@Component({ components: { SeriesEpisodeGroup }, emits: ['toggle', 'expand-all', 'collapse-all', 'edit-comment'] })
class SeriesEpisodeList extends Vue {
    @Prop({ required: true }) readonly episodes!: apid.SeriesEpisodeGroup[];
    @Prop({ required: true }) readonly expanded!: string[];
    // 展開キー = API の episodeGroupKey (話数不明同士を区別する)。親の展開状態と同じキーを使う
    keyOf(episode: apid.SeriesEpisodeGroup): string { return seriesEpisodeGroupKey(episode); }
}
export default toNative(SeriesEpisodeList);
</script>
