<template>
    <v-dialog :model-value="isOpen" @update:model-value="$emit('update:isOpen', $event)" max-width="500" scrollable>
        <v-card>
            <v-card-title>録画品質</v-card-title>
            <v-card-text>
                <div>{{ recordedItem.name }}</div>
                <dl class="quality-counts mt-3">
                    <dt>Drop 数</dt><dd>{{ quality.counts?.drop ?? '不明' }}</dd>
                    <dt>Error 数</dt><dd>{{ quality.counts?.error ?? '不明' }}</dd>
                    <dt>Scramble 数</dt><dd>{{ quality.counts?.scrambling ?? '不明' }}</dd>
                    <dt>欠落</dt><dd>{{ gapSec === null ? '不明' : `${gapSec} 秒` }}</dd>
                </dl>
                <div class="mt-3">判定根拠</div>
                <ul><li v-for="reason in quality.reasons" :key="reason.code">{{ reason.message }}</li></ul>
            </v-card-text>
            <v-card-actions><v-spacer></v-spacer><v-btn @click="$emit('update:isOpen', false)">閉じる</v-btn></v-card-actions>
        </v-card>
    </v-dialog>
</template>

<script lang="ts">
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import { evaluateRecordedQuality } from '../../../../src/util/RecordedQualityUtil';
import * as apid from '../../../../api';

@Component({})
class RecordedQualityDialog extends Vue {
    @Prop({ required: true }) public isOpen!: boolean;
    @Prop({ required: true }) public recordedItem!: apid.RecordedItem;
    @Prop({ required: true }) public quality!: ReturnType<typeof evaluateRecordedQuality>;
    @Prop({ required: false }) public gapSec!: number | null;
}
export default toNative(RecordedQualityDialog);
</script>

<style scoped>
.quality-counts { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; }
.quality-counts dd { margin: 0; }
</style>
