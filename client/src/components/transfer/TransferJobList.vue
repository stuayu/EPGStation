<template>
    <div class="transfer-job-list">
        <v-card v-for="job in jobs" :key="job.id" variant="outlined" class="mb-2 job-card" v-on:click="onSelect(job)">
            <div class="d-flex pa-3">
                <div class="job-body">
                    <div class="d-flex align-center ga-2">
                        <div class="job-title text-subtitle-2 font-weight-bold">{{ job.title }}</div>
                    </div>
                    <div class="text-caption text-medium-emphasis job-meta">
                        {{ modeLabel(job) }} ・ {{ deviceNameOf(job.deviceId) }}
                    </div>
                    <div class="d-flex align-center ga-2 mt-1">
                        <v-chip size="x-small" :color="statusColor(job)" variant="flat">{{ statusLabel(job) }}</v-chip>
                        <span class="text-caption">{{ progressText(job) }}</span>
                    </div>
                    <v-progress-linear
                        v-if="percentOf(job) !== null"
                        :model-value="percentOf(job) ?? 0"
                        color="primary"
                        height="6"
                        rounded
                        class="mt-1"
                    ></v-progress-linear>
                    <div v-if="isActive(job) && job.bytesPerSec !== null" class="text-caption text-medium-emphasis mt-1">
                        {{ speedText(job) }} ・ {{ remainingText(job) }}
                    </div>
                    <div v-if="job.state === 'FAILED' && job.error !== null" class="text-caption text-error job-error mt-1">
                        {{ job.error }}
                    </div>
                    <div v-if="job.state === 'RECOVERY_REQUIRED'" class="text-caption text-warning job-error mt-1">
                        最終化の結果が確認できません。機器のコピー回数を確認してから手動で解決してください。
                    </div>
                    <div class="text-caption text-medium-emphasis mt-1">更新: {{ formatTime(job.updatedAt) }}</div>
                </div>
            </div>
        </v-card>
    </div>
</template>

<script lang="ts">
import { TransferJobView } from '@/model/api/transfer/TransferTypes';
import { formatDlnaTimestamp } from '@/util/DlnaItemUtil';
import {
    calcRemainingSeconds,
    calcTransferPercent,
    formatBytesPerSec,
    formatRemainingTime,
    formatTransferBytes,
    isActiveTransferStatus,
    TRANSFER_MODE_LABELS,
    TRANSFER_STATUS_LABELS,
} from '@/util/TransferUtil';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

@Component({})
class TransferJobList extends Vue {
    @Prop({ required: true })
    public jobs!: TransferJobView[];

    @Prop({ required: true })
    public devices!: apid.DlnaDevice[];

    public deviceNameOf(deviceId: number | null): string {
        if (deviceId === null) {
            return '—';
        }
        const device = this.devices.find(candidate => candidate.id === deviceId);

        return device?.friendlyName ?? `機器 #${deviceId}`;
    }

    public modeLabel(job: TransferJobView): string {
        return TRANSFER_MODE_LABELS[job.mode];
    }

    public statusLabel(job: TransferJobView): string {
        return TRANSFER_STATUS_LABELS[job.state];
    }

    public statusColor(job: TransferJobView): string | undefined {
        switch (job.state) {
            case 'COMPLETED':
                return 'success';
            case 'FAILED':
                return 'error';
            case 'RECOVERY_REQUIRED':
                return 'warning';
            default:
                return isActiveTransferStatus(job.state) === true ? 'primary' : undefined;
        }
    }

    public isActive(job: TransferJobView): boolean {
        return isActiveTransferStatus(job.state);
    }

    public percentOf(job: TransferJobView): number | null {
        return calcTransferPercent(job.transferredBytes, job.totalBytes);
    }

    public progressText(job: TransferJobView): string {
        const percent = this.percentOf(job);
        const percentText = percent === null ? '' : `${Math.floor(percent)}% ・ `;

        return `${percentText}${formatTransferBytes(job.transferredBytes)} / ${formatTransferBytes(job.totalBytes)}`;
    }

    public speedText(job: TransferJobView): string {
        return formatBytesPerSec(job.bytesPerSec);
    }

    public remainingText(job: TransferJobView): string {
        return formatRemainingTime(calcRemainingSeconds(job.transferredBytes, job.totalBytes, job.bytesPerSec));
    }

    public formatTime(at: number): string {
        return formatDlnaTimestamp(at);
    }

    public onSelect(job: TransferJobView): void {
        this.$emit('select', job.id);
    }
}

export default toNative(TransferJobList);
</script>

<style lang="sass" scoped>
.job-card
    cursor: pointer

.job-body
    flex: 1 1 auto
    min-width: 0

.job-title, .job-meta, .job-error
    white-space: normal
    overflow-wrap: anywhere
</style>
