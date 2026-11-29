<template>
    <span v-if="quality.severity !== 'none'" class="quality-control" @click.stop>
        <v-btn icon size="small" class="quality-button" :aria-label="label" :title="label" @click.stop="isOpen = true">
            <v-icon :icon="icon" :color="color"></v-icon>
        </v-btn>
        <RecordedQualityDialog v-model:isOpen="isOpen" :recordedItem="recordedItem" :quality="quality" :gapSec="gapSec"></RecordedQualityDialog>
    </span>
</template>

<script lang="ts">
import RecordedQualityDialog from '@/components/recorded/RecordedQualityDialog.vue';
import { evaluateRecordedQuality } from '../../../../src/util/RecordedQualityUtil';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

@Component({ components: { RecordedQualityDialog } })
class RecordedQualityOverlay extends Vue {
    @Prop({ required: true })
    public recordedItem!: apid.RecordedItem;

    public isOpen: boolean = false;

    /**
     * 欠落秒数。サーバが録画セッションから求めた recordingResult を優先し、
     * 無い録画 (詳細の受信断区間だけがある場合など) は transportGaps から求める
     */
    get gapSec(): number | null {
        const result = this.recordedItem.recordingResult;
        if (result !== undefined) return result.gapSec;
        const gaps = this.recordedItem.transportGaps;
        if (gaps === undefined || gaps.some(gap => gap.endAt === undefined)) return null;
        return gaps.reduce((total, gap) => total + Math.max(0, (gap.endAt! - gap.startAt) / 1000), 0);
    }

    get quality(): ReturnType<typeof evaluateRecordedQuality> {
        const status = this.recordedItem.recordingResult?.status ?? this.recordedItem.recordingStatus ?? null;
        return evaluateRecordedQuality({
            dropLog: this.recordedItem.dropLogFile ?? null,
            recordingResult: { status, gapSec: this.gapSec },
            source: null,
        });
    }

    get icon(): string {
        if (this.quality.level === 'scramble-detected') return 'mdi-lock-alert';
        if (this.quality.level === 'incomplete') return 'mdi-alert-octagon';
        return 'mdi-alert';
    }

    get color(): string {
        return this.quality.level === 'drop-detected' ? 'warning' : 'error';
    }

    get label(): string {
        if (this.quality.level === 'scramble-detected') return '録画のスクランブルを検出';
        if (this.quality.level === 'incomplete') return '録画に欠落があります';
        return '録画のドロップを検出';
    }
}
export default toNative(RecordedQualityOverlay);
</script>

<style scoped>
.quality-control { display: inline-flex; }
.quality-button { min-width: 44px; width: 44px; height: 44px; background: rgba(0, 0, 0, 0.78); }
</style>
