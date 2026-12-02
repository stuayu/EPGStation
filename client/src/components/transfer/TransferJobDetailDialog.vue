<template>
    <v-dialog v-model="dialogModel" max-width="640" :fullscreen="isMobile === true" scrollable>
        <v-card class="job-detail-card">
            <v-card-item>
                <v-card-title class="job-detail-title">{{ job === null ? '転送ジョブ' : job.title }}</v-card-title>
                <v-card-subtitle v-if="job !== null">{{ statusLabel }} ・ {{ modeLabel }}</v-card-subtitle>
            </v-card-item>
            <v-card-text>
                <v-progress-linear v-if="loading" indeterminate class="mb-2"></v-progress-linear>
                <v-alert v-if="loadError !== null" type="error" density="compact" class="mb-2">{{ loadError }}</v-alert>

                <dl v-if="job !== null" class="detail-list text-body-2 mb-3">
                    <dt>転送元</dt>
                    <dd>{{ deviceName }}</dd>
                    <dt>進捗</dt>
                    <dd>{{ progressText }}</dd>
                    <dt>作成</dt>
                    <dd>{{ formatTime(job.createdAt) }}</dd>
                    <dt>完了</dt>
                    <dd>{{ job.finishedAt === null ? '—' : formatTime(job.finishedAt) }}</dd>
                    <dt>試行回数</dt>
                    <dd>{{ job.attempts }}</dd>
                    <dt>取り込み</dt>
                    <dd>{{ job.recordedId === null ? '未取り込み' : `録画 #${job.recordedId}` }}</dd>
                    <dt>最終化</dt>
                    <dd>{{ job.finalizeSent ? '送信済み (取り消し不可)' : '未送信' }}</dd>
                </dl>

                <v-alert v-if="job !== null && job.error !== null" type="error" variant="tonal" density="compact" class="mb-3">
                    {{ job.error }}
                </v-alert>
                <v-alert v-if="job !== null && job.state === 'RECOVERY_REQUIRED'" type="warning" variant="tonal" density="compact" class="mb-3">
                    最終化の結果を確認できませんでした。機器の録画が残っているかを確認し、確かめてから「取り込む」か「失敗として閉じる」を選んでください。確認前に再転送すると二重に移動するおそれがあります。
                </v-alert>

                <div class="text-subtitle-2 mb-1">操作</div>
                <div class="d-flex flex-wrap ga-2 mb-1">
                    <v-btn
                        variant="outlined"
                        size="small"
                        :disabled="cancelAvailability.available === false || acting"
                        :title="cancelAvailability.reason ?? ''"
                        v-on:click="onCancel"
                    >取り消す</v-btn>
                    <v-btn
                        variant="outlined"
                        size="small"
                        :disabled="retryAvailability.available === false || acting"
                        :title="retryAvailability.reason ?? ''"
                        v-on:click="onRetry"
                    >再試行</v-btn>
                    <v-btn
                        variant="outlined"
                        size="small"
                        color="primary"
                        :disabled="resumeAvailability.available === false || acting"
                        :title="resumeAvailability.reason ?? ''"
                        v-on:click="onResume"
                    >再開 (最終化をやり直す)</v-btn>
                    <v-btn
                        variant="outlined"
                        size="small"
                        color="warning"
                        :disabled="resolveAvailability.available === false || acting"
                        :title="resolveAvailability.reason ?? ''"
                        v-on:click="onResolve('complete')"
                    >取り込む (完了扱い)</v-btn>
                    <v-btn
                        variant="outlined"
                        size="small"
                        color="warning"
                        :disabled="resolveAvailability.available === false || acting"
                        :title="resolveAvailability.reason ?? ''"
                        v-on:click="onResolve('fail')"
                    >失敗として閉じる</v-btn>
                </div>
                <div v-if="job !== null" class="text-caption text-medium-emphasis mb-3">
                    <div v-if="cancelAvailability.reason !== null">取り消し: {{ cancelAvailability.reason }}</div>
                    <div v-if="retryAvailability.reason !== null">再試行: {{ retryAvailability.reason }}</div>
                    <div v-if="resumeAvailability.reason !== null">再開: {{ resumeAvailability.reason }}</div>
                    <div v-if="resolveAvailability.reason !== null">手動で解決: {{ resolveAvailability.reason }}</div>
                </div>

                <div class="text-subtitle-2 mb-1">イベント</div>
                <div v-if="events.length === 0" class="text-caption text-medium-emphasis">イベントはありません</div>
                <div v-for="event in events" :key="event.id" class="event-row text-body-2 mb-1">
                    <span class="text-caption text-medium-emphasis mr-2">{{ formatTime(event.at) }}</span>
                    <span class="font-weight-medium mr-2">{{ eventStateLabel(event.state) }}</span>
                    <span class="event-message">{{ event.message }}</span>
                </div>
            </v-card-text>
            <v-card-actions>
                <v-spacer></v-spacer>
                <v-btn variant="text" v-on:click="dialogModel = false">閉じる</v-btn>
            </v-card-actions>
        </v-card>
    </v-dialog>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import ITransferApiModel from '@/model/api/transfer/ITransferApiModel';
import type * as apid from '../../../../api';
import { TransferJobView } from '@/model/api/transfer/TransferTypes';
import IDlnaBrowseState from '@/model/state/dlna/IDlnaBrowseState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import ITransferJobState from '@/model/state/transfer/ITransferJobState';
import { formatDlnaTimestamp } from '@/util/DlnaItemUtil';
import {
    calcTransferPercent,
    formatTransferBytes,
    describeResumeFailure,
    getCancelAvailability,
    getResolveAvailability,
    getResumeAvailability,
    getRetryAvailability,
    JobActionAvailability,
    TRANSFER_MODE_LABELS,
    TRANSFER_STATUS_LABELS,
} from '@/util/TransferUtil';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';

@Component({})
class TransferJobDetailDialog extends Vue {
    @Prop({ required: true })
    public isOpen!: boolean;

    @Prop({ default: null })
    public jobId!: number | null;

    public transferJobState: ITransferJobState = container.get<ITransferJobState>('ITransferJobState');
    public dlnaBrowseState: IDlnaBrowseState = container.get<IDlnaBrowseState>('IDlnaBrowseState');
    private transferApi: ITransferApiModel = container.get<ITransferApiModel>('ITransferApiModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public detailJob: apid.TransferJob | null = null;
    public events: apid.TransferEvent[] = [];
    public loading: boolean = false;
    public acting: boolean = false;
    public loadError: string | null = null;
    // 古い詳細の応答で別ジョブの表示が上書きされないための世代
    private loadGeneration: number = 0;

    get dialogModel(): boolean {
        return this.isOpen;
    }
    set dialogModel(value: boolean) {
        this.$emit('update:isOpen', value);
    }

    get isMobile(): boolean {
        return this.$vuetify.display.smAndDown;
    }

    /**
     * 表示するジョブ。一覧の進捗 (Socket.IO で更新される) を優先し、無ければ詳細の値
     */
    get job(): TransferJobView | apid.TransferJob | null {
        if (this.jobId === null) {
            return null;
        }
        const live = this.transferJobState.getJobs().find(candidate => candidate.id === this.jobId);

        return live ?? this.detailJob;
    }

    get deviceName(): string {
        const job = this.job;
        if (job === null) {
            return '—';
        }
        if (job.deviceId === null) {
            return '—';
        }

        return this.dlnaBrowseState.getDevice(job.deviceId)?.friendlyName ?? `機器 #${job.deviceId}`;
    }

    get statusLabel(): string {
        return this.job === null ? '' : TRANSFER_STATUS_LABELS[this.job.state];
    }

    get modeLabel(): string {
        return this.job === null ? '' : TRANSFER_MODE_LABELS[this.job.mode];
    }

    get progressText(): string {
        const job = this.job;
        if (job === null) {
            return '—';
        }
        const percent = calcTransferPercent(job.transferredBytes, job.totalBytes);
        const percentText = percent === null ? '' : `${Math.floor(percent)}% ・ `;

        return `${percentText}${formatTransferBytes(job.transferredBytes)} / ${formatTransferBytes(job.totalBytes)}`;
    }

    get cancelAvailability(): JobActionAvailability {
        return this.job === null ? { available: false, reason: null } : getCancelAvailability(this.job);
    }

    get retryAvailability(): JobActionAvailability {
        return this.job === null ? { available: false, reason: null } : getRetryAvailability(this.job);
    }

    get resumeAvailability(): JobActionAvailability {
        return this.job === null ? { available: false, reason: null } : getResumeAvailability(this.job);
    }

    get resolveAvailability(): JobActionAvailability {
        return this.job === null ? { available: false, reason: null } : getResolveAvailability(this.job);
    }

    @Watch('jobId', { immediate: true })
    public onJobIdChange(): void {
        void this.load();
    }

    @Watch('isOpen')
    public onOpenChange(): void {
        void this.load();
    }

    public formatTime(at: number): string {
        return formatDlnaTimestamp(at);
    }

    public eventStateLabel(state: apid.TransferState): string {
        return TRANSFER_STATUS_LABELS[state];
    }

    /**
     * 詳細 (ジョブとイベント) を取り直す。ダイアログが閉じているか ID が無ければ何もしない
     */
    public async load(): Promise<void> {
        if (this.isOpen === false || this.jobId === null) {
            return;
        }

        const generation = ++this.loadGeneration;
        const jobId = this.jobId;
        this.loading = true;
        this.loadError = null;
        try {
            const detail = await this.transferJobState.fetchJobDetail(jobId);
            if (generation !== this.loadGeneration) {
                return;
            }
            this.detailJob = detail.job;
            this.events = detail.events;
        } catch (err) {
            console.error(err);
            if (generation === this.loadGeneration) {
                this.loadError = 'ジョブの詳細を取得できませんでした';
            }
        } finally {
            if (generation === this.loadGeneration) {
                this.loading = false;
            }
        }
    }

    public async onCancel(): Promise<void> {
        if (this.jobId === null || this.cancelAvailability.available === false) {
            return;
        }
        if (window.confirm('この転送を取り消しますか？ 最終化の前に限り取り消せます。') === false) {
            return;
        }
        await this.act(() => this.transferApi.cancel(this.jobId as number), '取り消しを要求しました');
    }

    public async onRetry(): Promise<void> {
        if (this.jobId === null || this.retryAvailability.available === false) {
            return;
        }
        await this.act(() => this.transferApi.retry(this.jobId as number), '再試行を開始しました');
    }

    /**
     * 要確認の Move を再開する。受信済みのデータは再取得せず、最終化だけを機器へやり直す。
     * 機器が受け付けなければ要確認のままなので、続けて手動で解決できる
     */
    public async onResume(): Promise<void> {
        if (this.jobId === null || this.resumeAvailability.available === false) {
            return;
        }
        const confirmed = window.confirm(
            '受信済みのデータの最終化を機器へやり直します (データは再取得しません)。機器が受け付けない場合は要確認のまま残ります。再開しますか？',
        );
        if (confirmed === false) {
            return;
        }
        await this.act(
            () => this.transferApi.resume(this.jobId as number),
            '再開を開始しました。結果は状態の変化で表示されます',
            err => {
                const response = (err as { response?: { status?: number; data?: { message?: string } } } | null)?.response;

                return describeResumeFailure(response?.status ?? null, response?.data?.message ?? null);
            },
        );
    }

    /**
     * 要確認のジョブを手動で解決する。complete は保存済みファイルを取り込み、fail は失敗として閉じる
     * @param action: 'complete' | 'fail'
     */
    public async onResolve(action: apid.TransferResolveOption['action']): Promise<void> {
        if (this.jobId === null || this.resolveAvailability.available === false) {
            return;
        }
        const confirmed = window.confirm(
            action === 'complete'
                ? '機器の録画が残っているかを確認しましたか？ 保存済みのファイルを録画として取り込み、このジョブを完了扱いにします。'
                : '機器の録画が残っているかを確認しましたか？ このジョブを失敗として閉じます (ファイルは取り込みません)。',
        );
        if (confirmed === false) {
            return;
        }
        const successText = action === 'complete' ? '保存済みのファイルを取り込みました' : '要確認のジョブを失敗として閉じました';
        await this.act(() => this.transferApi.resolve(this.jobId as number, action), successText);
    }

    /**
     * 操作を実行し、結果を通知して詳細を取り直す
     * @param action: () => Promise<unknown>
     * @param successText: string
     * @param describeFailure: (err: unknown) => string 失敗の通知の文言 (既定は一般的な文言)
     */
    private async act(
        action: () => Promise<unknown>,
        successText: string,
        describeFailure: (err: unknown) => string = () => '操作に失敗しました',
    ): Promise<void> {
        this.acting = true;
        try {
            await action();
            this.snackbarState.open({ color: 'success', text: successText });
            this.$emit('changed');
            await this.load();
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: describeFailure(err) });
        } finally {
            this.acting = false;
        }
    }
}

export default toNative(TransferJobDetailDialog);
</script>

<style lang="sass" scoped>
.job-detail-title
    white-space: normal
    overflow-wrap: anywhere

.detail-list
    display: grid
    grid-template-columns: minmax(84px, auto) 1fr
    row-gap: 6px
    column-gap: 12px

    dt
        color: rgba(var(--v-theme-on-surface), 0.7)
    dd
        margin: 0
        overflow-wrap: anywhere

.event-message
    overflow-wrap: anywhere
</style>
