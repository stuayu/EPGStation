<template>
    <v-chip
        :size="size"
        :variant="view.tone === 'unreserved' ? 'outlined' : 'tonal'"
        :color="chipColor"
        :class="['reserve-status-chip', `tone-${view.tone}`]"
        :aria-label="label"
        :title="label"
    >
        <v-icon start :size="size === 'x-small' ? 'small' : 'default'" aria-hidden="true">{{ icon }}</v-icon>
        <span>{{ label }}</span>
        <span v-if="view.reserveCount > 1" class="ml-1">+{{ view.reserveCount - 1 }}</span>
    </v-chip>
</template>

<script lang="ts">
import { ReservationSummary } from '@/model/api/toru/ToruTypes';
import { toReservationView } from '@/util/ToruDisplayUtil.mjs';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/**
 * 予約状態の表示。競合・スキップ・重複は正常予約と違う色・記号・文言で示す。
 * 状態が取れていない (unknown / null) ときは未予約と区別して「状態未確認」にする。
 */
@Component({})
class ReserveStatusChip extends Vue {
    @Prop({ type: [Object, String], default: 'unknown' }) public summary!: ReservationSummary | 'unknown' | null;
    @Prop({ type: String, default: 'small' }) public size!: string;

    get view(): ReturnType<typeof toReservationView> {
        return toReservationView(this.summary);
    }

    get label(): string {
        return this.view.label;
    }

    get chipColor(): string {
        switch (this.view.tone) {
            case 'reserved':
                return 'primary';
            case 'warning':
                return 'warning';
            case 'unreserved':
                return 'grey';
            default:
                return 'grey-darken-1';
        }
    }

    get icon(): string {
        switch (this.view.tone) {
            case 'reserved':
                return 'mdi-check-circle';
            case 'warning':
                return 'mdi-alert-circle-outline';
            case 'unreserved':
                return 'mdi-circle-outline';
            default:
                return 'mdi-help-circle-outline';
        }
    }
}

export default toNative(ReserveStatusChip);
</script>
