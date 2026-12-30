<template>
    <div v-if="enabled">
        <v-btn class="ma-1" variant="outlined" color="primary" :disabled="recordedItem.isRecording || !recordedItem.videoFiles?.length" @click="open = true">
            <v-icon start>mdi-link-variant</v-icon>共有リンク
        </v-btn>
        <v-dialog v-model="open" :fullscreen="$vuetify.display.smAndDown" max-width="760" scrollable>
            <v-card v-if="open">
                <v-card-title>録画ダウンロード共有</v-card-title>
                <v-card-text>
                    <DownloadSharePanel :key="recordedItem.id" :video-files="recordedItem.videoFiles ?? []" :recorded-id="recordedItem.id"></DownloadSharePanel>
                </v-card-text>
                <v-card-actions><v-spacer></v-spacer><v-btn @click="open = false">閉じる</v-btn></v-card-actions>
            </v-card>
        </v-dialog>
    </div>
</template>
<script lang="ts">
import type * as apid from '../../../../../api';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import container from '@/model/ModelContainer';
import IAuthApiModel from '@/model/api/auth/IAuthApiModel';
import DownloadSharePanel from '@/components/settings/DownloadSharePanel.vue';

@Component({ components: { DownloadSharePanel } })
class RecordedDownloadShareDialog extends Vue {
    @Prop({ required: true }) public recordedItem!: apid.RecordedItem;
    public enabled = false;
    public open = false;
    private disposed = false;
    public async mounted(): Promise<void> {
        try {
            const auth = await container.get<IAuthApiModel>('IAuthApiModel').getStatus();
            if (!this.disposed) this.enabled = auth.downloadShareEnabled === true;
        } catch { this.enabled = false; }
    }
    public beforeUnmount(): void { this.disposed = true; }
}
export default toNative(RecordedDownloadShareDialog);
</script>
