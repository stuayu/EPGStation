<template>
    <v-row dense>
        <v-col v-for="album in albums" :key="albumKey(album)" cols="6" sm="4" md="3" lg="2">
            <v-card class="album-card" variant="outlined" @click="$emit('open', album)">
                <v-img
                    :src="capturesState.getThumbnailUrl(album.coverCaptureId)"
                    aspect-ratio="16/9"
                    cover
                    class="bg-grey-darken-3"
                ></v-img>
                <v-card-item>
                    <v-card-title class="album-title text-body-2">{{ album.label }}</v-card-title>
                    <v-card-subtitle class="text-caption">
                        {{ album.count }} 枚 ・ {{ formatDate(album.latestCapturedAt) }}
                    </v-card-subtitle>
                </v-card-item>
            </v-card>
        </v-col>
    </v-row>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import ICapturesState from '@/model/state/captures/ICapturesState';
import { formatCaptureDateTime } from '@/model/state/captures/CaptureLibraryQuery';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

/**
 * アルバム (シリーズ別・番組別・話数別) の一覧。表紙は最新の撮影
 */
@Component({})
class CaptureAlbumList extends Vue {
    @Prop({ default: () => [] }) public albums!: apid.CaptureAlbumItem[];

    public capturesState: ICapturesState = container.get<ICapturesState>('ICapturesState');

    public albumKey(album: apid.CaptureAlbumItem): string {
        return `${album.by}-${album.seriesTitle ?? ''}-${album.title ?? ''}-${album.episodeNumber ?? ''}`;
    }

    public formatDate(ms: number): string {
        return formatCaptureDateTime(ms);
    }
}

export default toNative(CaptureAlbumList);
</script>

<style scoped>
.album-card {
    cursor: pointer;
}
.album-title {
    white-space: normal;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
}
</style>
