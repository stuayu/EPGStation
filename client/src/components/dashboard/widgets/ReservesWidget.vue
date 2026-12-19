<template>
    <div class="reserves-widget">
        <WidgetStatus v-if="status === 'error' || (status !== 'ready' && rows.length === 0)" :state="status" :message="message"></WidgetStatus>
        <template v-if="rows.length > 0">
            <div v-for="row in rows" :key="row.kind + '-' + row.id">
                <template v-if="row.kind === 'local'">
                    <div v-if="row.edcb" class="px-3 pt-1"><v-chip size="x-small" color="primary" variant="tonal">EDCBにも予約</v-chip></div>
                    <ReservesCard :reserves="[row.local]" :flat="true" :isEditMode="false"></ReservesCard>
                </template>
                <div v-else class="px-3 py-2" data-testid="dashboard-edcb-reserve">
                    <v-chip size="x-small" color="primary" variant="tonal" class="me-1">EDCB</v-chip>
                    <span class="text-body-2 font-weight-medium">{{ row.edcb.title }}</span>
                    <div class="text-caption text-medium-emphasis">
                        {{ row.edcb.stationName ? row.edcb.stationName + ' · ' : '' }}{{ formatEdcbTime(row.startAt) }}
                    </div>
                </div>
            </div>
            <div v-if="total > rows.length" class="px-2 pb-2">
                <v-btn variant="text" block color="primary" size="small" @click="gotoReserves">もっと見る</v-btn>
            </div>
        </template>
    </div>
</template>

<script lang="ts">
import ReservesCard from '@/components/reserves/ReservesCard.vue';
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import type IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import { EDCB_DASHBOARD_REFRESH_MS, mergeEdcbDashboardReserves, readEdcbReserves, type DashboardEdcbReserve } from './dashboardEdcb';
import container from '@/model/ModelContainer';
import IReservesApiModel from '@/model/api/reserves/IReservesApiModel';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import IReserveStateUtil, { ReserveStateData } from '@/model/state/reserve/IReserveStateUtil';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import Util from '@/util/Util';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../../api';
import { ReservesSettings } from './widgetSettings';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 録画予約ウィジェット: 予約の状態 (録画予定・競合など) と期間で絞って出す
 * 予約の操作 (編集・取消など) は既存の ReservesCard / ReserveMenu をそのまま使う
 */
@Component({
    components: {
        ReservesCard,
        WidgetStatus,
    },
})
class ReservesWidget extends Vue {
    @Prop({ required: true })
    public settings!: ReservesSettings;

    @Prop({ default: null })
    public dashboardData!: apid.DashboardData | null;

    public status: 'loading' | 'ready' | 'empty' | 'error' = 'loading';
    public message: string = '';
    public reserves: ReserveStateData[] = [];
    private edcbReserves: DashboardEdcbReserve[] = [];
    private edcbApi = container.get<IEdcbApiModel>('IEdcbApiModel');
    private edcbReadGeneration = 0;
    private edcbTimer?: ReturnType<typeof setInterval>;

    private get merged() {
        const now = Date.now();
        return mergeEdcbDashboardReserves(
            this.reserves.map(local => ({ ...local.reserveItem, data: local })),
            this.settings.status === 'normal' ? this.edcbReserves : [],
            now,
            now + this.settings.rangeDays * DAY_MS,
        );
    }

    public get rows() {
        return this.merged.slice(0, this.settings.limit).map(row => row.kind === 'local' ? { ...row, local: row.local.data } : row);
    }

    public get total(): number { return this.merged.length; }

    public formatEdcbTime(at: number): string {
        return new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(at);
    }

    private async fetchEdcb(): Promise<void> {
        const generation = ++this.edcbReadGeneration;
        if (this.settings.status !== 'normal') {
            this.edcbReserves = [];
            return;
        }
        try {
            const rows = await readEdcbReserves(this.edcbApi);
            if (generation === this.edcbReadGeneration) this.edcbReserves = rows;
        } catch {
            if (generation === this.edcbReadGeneration) this.edcbReserves = [];
        }
    }

    private reservesApiModel: IReservesApiModel = container.get<IReservesApiModel>('IReservesApiModel');
    private reserveStateUtil: IReserveStateUtil = container.get<IReserveStateUtil>('IReserveStateUtil');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');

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
        void this.fetchEdcb();
    }

    /**
     * 予約の追加・変更・競合解消は socket.io の状態更新で伝わるため、そのたびに取り直す
     */
    public onUpdateState(): void {
        if (this.dashboardData === null) void this.fetchData();
        void this.fetchEdcb();
    }

    @Watch('dashboardData', { deep: true })
    public onDashboardDataChanged(): void {
        if (this.dashboardData !== null) this.applyDashboardData();
    }

    /**
     * 予約を取得し、期間 (今から rangeDays 日以内に始まる or 放送中) で絞って件数を揃える
     * 期間の絞り込みはサーバ側条件が無いため取得件数を上限まで読んでから行う
     */
    public async fetchData(): Promise<void> {
        this.status = 'loading';
        const isHalfWidth = this.setting.getSavedValue().isHalfWidthDisplayed;
        if (this.dashboardData !== null) {
            this.applyDashboardData();
            return;
        }
        try {
            const result = await this.reservesApiModel.gets({
                type: this.settings.status,
                isHalfWidth,
                offset: 0,
                limit: ReservesWidget.FETCH_LIMIT,
            });
            const now = Date.now();
            const until = now + this.settings.rangeDays * DAY_MS;
            const inRange = result.reserves.filter(r => r.endAt >= now && r.startAt <= until);

            this.reserves = this.reserveStateUtil.convertReserveItemsToStateDatas(inRange, isHalfWidth);
            this.status = this.reserves.length === 0 ? 'empty' : 'ready';
            this.message = this.reserves.length === 0 ? '対象の予約はありません' : '';
        } catch (err) {
            console.error(err);
            this.reserves = [];
            this.status = 'error';
            this.message = '予約情報を取得できませんでした';
        }
    }

    private applyDashboardData(): void {
        const isHalfWidth = this.setting.getSavedValue().isHalfWidthDisplayed;
        const now = Date.now();
        const until = now + this.settings.rangeDays * DAY_MS;
        const inRange = (this.dashboardData?.upcomingReserves.reserves ?? []).filter(r => r.endAt >= now && r.startAt <= until);
        this.reserves = this.reserveStateUtil.convertReserveItemsToStateDatas(inRange, isHalfWidth);
        this.status = this.reserves.length === 0 ? 'empty' : 'ready';
        this.message = this.reserves.length === 0 ? '対象の予約はありません' : '';
    }

    public gotoReserves(): void {
        Util.move(this.$router, { path: '/reserves' });
    }
}

namespace ReservesWidget {
    // 期間で絞る前に読む件数の上限 (既存の予約一覧 API の上限に合わせる)
    export const FETCH_LIMIT = 50;
}

export default toNative(ReservesWidget);
</script>
