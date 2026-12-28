<template>
    <div>
        <v-img
            v-if="entry.hasImage"
            :src="`./api/series/${entry.seriesId}/image`"
            :alt="entry.title"
            :aspect-ratio="16 / 9"
            cover
            class="bg-grey-lighten-3"
        >
            <template v-slot:error>
                <div class="d-flex align-center justify-center fill-height">
                    <v-icon size="40" color="grey">mdi-image-off-outline</v-icon>
                </div>
            </template>
        </v-img>
        <div v-else class="d-flex align-center justify-center bg-grey-lighten-3" :style="{ aspectRatio: '16 / 9' }">
            <v-icon size="40" color="grey">mdi-television-classic</v-icon>
        </div>
        <v-card-title class="text-body-2 season-card-title">{{ entry.title }}</v-card-title>
        <v-card-subtitle class="pb-1">
            {{ entry.timeLabel ?? '時刻不明' }}
            <span class="text-no-wrap">{{ entry.channelName ?? '局不明' }}</span>
        </v-card-subtitle>
        <v-card-text class="pt-0 d-flex flex-wrap ga-1">
            <v-chip size="x-small" variant="flat" color="grey-lighten-2">録画 {{ entry.recordedCount }} 話</v-chip>
            <v-chip v-if="entry.missingEpisodeCount > 0" size="x-small" variant="flat" color="warning">
                欠番 {{ entry.missingEpisodeCount }}
            </v-chip>
        </v-card-text>
    </div>
</template>

<script lang="ts">
import type { SeasonCalendarEntry } from '@/model/api/series/ISeriesApiModel';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/**
 * 今期番組のカレンダーの 1 件の中身 (画像・タイトル・時刻と局・録画と欠番の数)。
 * 外側の v-card は呼び出し側が持つ (既定の外観のまま、variant は指定しない)
 */
@Component
class SeasonCalendarCard extends Vue {
    @Prop({ required: true }) public entry!: SeasonCalendarEntry;
}

export default toNative(SeasonCalendarCard);
</script>

<style scoped>
.season-card-title {
    white-space: normal;
    line-height: 1.3;
}
</style>
