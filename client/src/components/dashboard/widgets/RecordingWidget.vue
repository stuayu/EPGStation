<template>
    <div class="recording-widget px-2 pb-2">
        <WidgetStatus v-if="status === 'error' || (status !== 'ready' && edcbRecordings.length === 0)" :state="status" :message="message"></WidgetStatus>
        <template v-if="status === 'ready'">
            <div v-for="r in items" :key="r.recordedItem.id" class="recording-row mb-2">
                <RecordedsmallCard
                    :item="r"
                    :isEditMode="false"
                    :isShowDropInfo="false"
                    :noThumbnail="true"
                    v-on:detail="gotoRecordedDetail"
                    v-on:stopEncode="stopEncode"
                ></RecordedsmallCard>
                <div v-if="settings.showProgress === true" class="px-2">
                    <v-progress-linear :model-value="progressOf(r)" color="primary" height="4" rounded></v-progress-linear>
                    <div class="text-caption text-medium-emphasis text-right">{{ progressOf(r) }}%</div>
                </div>
            </div>
        </template>
        <div v-for="row in edcbRecordings.slice(0, Math.max(0, settings.limit - items.length))" :key="'edcb-' + row.tunerId" class="px-2 py-2" data-testid="dashboard-edcb-recording">
            <v-chip size="x-small" color="primary" variant="tonal" class="me-1">EDCB</v-chip>
            <span class="text-body-2 font-weight-medium">録画中</span>
            <div v-if="row.tunerName" class="text-caption text-medium-emphasis">{{ row.tunerName }}</div>
            <div v-if="row.assignedTitle" class="text-caption text-medium-emphasis">割当番組（参考）: {{ row.assignedTitle }}</div>
        </div>
    </div>
</template>

<script lang="ts">
import RecordedsmallCard from '@/components/recorded/RecordedSmallCard.vue';
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import type IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import { EDCB_DASHBOARD_REFRESH_MS, readEdcbRecordings, type DashboardEdcbRecording } from './dashboardEdcb';
import container from '@/model/ModelContainer';
import IRecordedApiModel from '@/model/api/recorded/IRecordedApiModel';
import IRecordingApiModel from '@/model/api/recording/IRecordingApiModel';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import IRecordedUtil, { RecordedDisplayData } from '@/model/state/recorded/IRecordedUtil';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import Util from '@/util/Util';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../../api';
import { RecordingSettings } from './widgetSettings';

/**
 * 録画中ウィジェット: 録画中の番組を件数・進捗表示の設定どおりに出す
 * 録画中の一覧は録画状態の更新 (socket.io) で取り直す
 */
@Component({
    components: {
        RecordedsmallCard,
        WidgetStatus,
    },
})
class RecordingWidget extends Vue {
    @Prop({ required: true })
    public settings!: RecordingSettings;

    @Prop({ default: null })
    public dashboardData!: apid.DashboardData | null;

    public status: 'loading' | 'ready' | 'empty' | 'error' = 'loading';
    public message: string = '';
    public items: RecordedDisplayData[] = [];
    public now: number = Date.now();

    private recordingApiModel: IRecordingApiModel = container.get<IRecordingApiModel>('IRecordingApiModel');
    private recordedApiModel: IRecordedApiModel = container.get<IRecordedApiModel>('IRecordedApiModel');
    private recordedUtil: IRecordedUtil = container.get<IRecordedUtil>('IRecordedUtil');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public edcbRecordings: DashboardEdcbRecording[] = [];
    private edcbApi = container.get<IEdcbApiModel>('IEdcbApiModel');
    private edcbReadGeneration = 0;
    private edcbTimer?: ReturnType<typeof setInterval>;

    private async fetchEdcb(): Promise<void> {
        const generation = ++this.edcbReadGeneration;
        try {
            const rows = await readEdcbRecordings(this.edcbApi);
            if (generation === this.edcbReadGeneration) this.edcbRecordings = rows;
        } catch {
            if (generation === this.edcbReadGeneration) this.edcbRecordings = [];
        }
    }

    public created(): void {
        this.socketIoModel.onUpdateState(this.onUpdateState);
        void this.fetchData();
        void this.fetchEdcb();
        this.edcbTimer = setInterval(() => { if (!document.hidden) void this.fetchEdcb(); }, EDCB_DASHBOARD_REFRESH_MS);
    }

    public beforeUnmount(): void {
        this.socketIoModel.offUpdateState(this.onUpdateState);
        clearInterval(this.edcbTimer);
        this.edcbReadGeneration++;
    }

    @Watch('settings', { deep: true })
    public onSettingsChanged(): void {
        void this.fetchData();
    }

    public onUpdateState(): void {
        // ホーム側で一度だけ集約 API を取り直し、その応答を props で受け取る
        if (this.dashboardData === null) void this.fetchData();
        void this.fetchEdcb();
    }

    @Watch('dashboardData', { deep: true })
    public onDashboardDataChanged(): void {
        if (this.dashboardData !== null) this.applyDashboardData();
    }

    /**
     * 録画中の番組を取得する (件数は設定の件数)
     */
    public async fetchData(): Promise<void> {
        this.status = 'loading';
        const isHalfWidth = this.setting.getSavedValue().isHalfWidthDisplayed;
        if (this.dashboardData !== null) {
            this.applyDashboardData();
            return;
        }
        try {
            const records = await this.recordingApiModel.gets({
                isHalfWidth,
                offset: 0,
                limit: this.settings.limit,
            });
            this.now = Date.now();
            this.items = records.records.map(r => this.recordedUtil.convertRecordedItemToDisplayData(r, isHalfWidth));
            this.status = this.items.length === 0 ? 'empty' : 'ready';
            this.message = this.items.length === 0 ? '録画中の番組はありません' : '';
        } catch (err) {
            console.error(err);
            this.items = [];
            this.status = 'error';
            this.message = '録画中の番組を取得できませんでした';
        }
    }

    private applyDashboardData(): void {
        const isHalfWidth = this.setting.getSavedValue().isHalfWidthDisplayed;
        const records = this.dashboardData?.recording.records ?? [];
        this.now = Date.now();
        this.items = records.slice(0, this.settings.limit).map(r => this.recordedUtil.convertRecordedItemToDisplayData(r, isHalfWidth));
        this.status = this.items.length === 0 ? 'empty' : 'ready';
        this.message = this.items.length === 0 ? '録画中の番組はありません' : '';
    }

    /**
     * 録画の経過割合 (0〜100)。開始・終了時刻が無いときは 0
     */
    public progressOf(record: RecordedDisplayData): number {
        const item = record.recordedItem as apid.RecordedItem & { startAt?: number; endAt?: number };
        if (typeof item.startAt !== 'number' || typeof item.endAt !== 'number' || item.endAt <= item.startAt) {
            return 0;
        }

        return Math.max(0, Math.min(100, Math.round(((this.now - item.startAt) / (item.endAt - item.startAt)) * 100)));
    }

    public gotoRecordedDetail(recordedId: apid.RecordedId): void {
        Util.move(this.$router, { path: `/recorded/detail/${recordedId.toString(10)}` });
    }

    public async stopEncode(recordedId: apid.RecordedId): Promise<void> {
        try {
            await this.recordedApiModel.stopEncode(recordedId);
            this.snackbarState.open({ color: 'success', text: 'エンコード停止' });
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: 'エンコード停止に失敗' });
        }
    }
}

export default toNative(RecordingWidget);
</script>
