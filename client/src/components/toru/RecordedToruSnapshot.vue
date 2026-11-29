<template>
    <div v-if="snapshot !== null" class="recorded-toru-snapshot d-inline-flex align-center flex-wrap" :class="{ 'is-compact': compact }">
        <v-chip size="x-small" variant="outlined" class="toru-snapshot-chip" :title="tooltip" :aria-label="tooltip">
            <v-icon start size="small" aria-hidden="true">mdi-camera-timer</v-icon>
            <span>録画時 トル {{ formatToruCount(snapshot.count) }}</span>
        </v-chip>
        <span v-if="!compact && baseText !== ''" class="text-caption text-medium-emphasis ml-1">{{ baseText }}</span>
    </div>
</template>

<script lang="ts">
import { formatToruCount, getRecordedToruSnapshot } from '@/util/ToruDisplayUtil.mjs';
import DateUtil from '@/util/DateUtil';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/**
 * 録画済み番組の「録画開始時点のトル数」。現在値ではないことを文言で示す。
 * 未取得の録画は何も出さない (0 や推測値は描かない)。
 */
@Component({})
class RecordedToruSnapshot extends Vue {
    @Prop({ type: Object, required: true }) public recorded!: object;
    @Prop({ type: Boolean, default: false }) public compact!: boolean;

    public formatToruCount = formatToruCount;

    get snapshot(): ReturnType<typeof getRecordedToruSnapshot> {
        return getRecordedToruSnapshot(this.recorded);
    }

    get baseText(): string {
        const snap = this.snapshot;
        if (snap === null || snap.highlightBase === null) return '';
        return `基準 ${formatToruCount(snap.highlightBase)}`;
    }

    get tooltip(): string {
        const snap = this.snapshot;
        if (snap === null) return '';
        const parts = ['録画開始時点のトル数 (現在値ではありません)'];
        if (snap.highlightBase !== null) parts.push(`基準値 ${formatToruCount(snap.highlightBase)}`);
        if (snap.capturedAt !== null) {
            parts.push(`取得 ${DateUtil.format(DateUtil.getJaDate(new Date(snap.capturedAt)), 'MM/dd hh:mm')}`);
        }
        return parts.join(' / ');
    }
}

export default toNative(RecordedToruSnapshot);
</script>
