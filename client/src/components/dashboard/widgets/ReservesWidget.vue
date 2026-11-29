<template>
    <div class="reserves-widget">
        <WidgetStatus v-if="status !== 'ready'" :state="status" :message="message"></WidgetStatus>
        <template v-else>
            <ReservesCard :reserves="reserves" :flat="true" :isEditMode="false"></ReservesCard>
            <div v-if="total > reserves.length" class="px-2 pb-2">
                <v-btn variant="text" block color="primary" size="small" @click="gotoReserves">もっと見る</v-btn>
            </div>
        </template>
    </div>
</template>

<script lang="ts">
import ReservesCard from '@/components/reserves/ReservesCard.vue';
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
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
    public total: number = 0;

    private reservesApiModel: IReservesApiModel = container.get<IReservesApiModel>('IReservesApiModel');
    private reserveStateUtil: IReserveStateUtil = container.get<IReserveStateUtil>('IReserveStateUtil');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');

    public created(): void {
        this.socketIoModel.onUpdateState(this.onUpdateState);
        void this.fetchData();
    }

    public beforeUnmount(): void {
        this.socketIoModel.offUpdateState(this.onUpdateState);
    }

    @Watch('settings', { deep: true })
    public onSettingsChanged(): void {
        void this.fetchData();
    }

    /**
     * 予約の追加・変更・競合解消は socket.io の状態更新で伝わるため、そのたびに取り直す
     */
    public onUpdateState(): void {
        if (this.dashboardData === null) void this.fetchData();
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

            this.total = inRange.length;
            this.reserves = this.reserveStateUtil.convertReserveItemsToStateDatas(inRange.slice(0, this.settings.limit), isHalfWidth);
            this.status = this.reserves.length === 0 ? 'empty' : 'ready';
            this.message = this.reserves.length === 0 ? '対象の予約はありません' : '';
        } catch (err) {
            console.error(err);
            this.reserves = [];
            this.total = 0;
            this.status = 'error';
            this.message = '予約情報を取得できませんでした';
        }
    }

    private applyDashboardData(): void {
        const isHalfWidth = this.setting.getSavedValue().isHalfWidthDisplayed;
        const now = Date.now();
        const until = now + this.settings.rangeDays * DAY_MS;
        const inRange = (this.dashboardData?.upcomingReserves.reserves ?? []).filter(r => r.endAt >= now && r.startAt <= until);
        this.total = inRange.length;
        this.reserves = this.reserveStateUtil.convertReserveItemsToStateDatas(inRange.slice(0, this.settings.limit), isHalfWidth);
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
