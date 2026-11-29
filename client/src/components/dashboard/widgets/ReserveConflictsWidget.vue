<template>
    <div class="conflict-widget">
        <WidgetStatus v-if="status !== 'ready'" :state="status" :message="message"></WidgetStatus>
        <template v-else>
            <div class="px-4 pb-1 text-caption text-medium-emphasis">競合 {{ total }} 件</div>
            <ReservesCard :reserves="reserves" :flat="true" :isEditMode="false"></ReservesCard>
            <div v-if="total > reserves.length" class="px-2 pb-2">
                <v-btn variant="text" block color="primary" size="small" @click="gotoConflicts">もっと見る</v-btn>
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
import { ReserveConflictsSettings } from './widgetSettings';

/**
 * 予約競合ウィジェット: 競合中の予約を対象 (すべて / ルール / 手動) で絞って出す
 * 競合の解消は既存の予約メニュー (ReservesCard) から行う
 */
@Component({
    components: {
        ReservesCard,
        WidgetStatus,
    },
})
class ReserveConflictsWidget extends Vue {
    @Prop({ required: true })
    public settings!: ReserveConflictsSettings;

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

    public onUpdateState(): void {
        void this.fetchData();
    }

    /**
     * 競合予約を取得する。ルール予約 / 手動予約の絞り込みは ruleId の有無で行う
     */
    public async fetchData(): Promise<void> {
        this.status = 'loading';
        const isHalfWidth = this.setting.getSavedValue().isHalfWidthDisplayed;
        try {
            const result = await this.reservesApiModel.gets({
                type: 'conflict',
                isHalfWidth,
                offset: 0,
                limit: 50,
            });
            const filtered = result.reserves.filter(r => {
                if (this.settings.target === 'rule') {
                    return r.ruleId !== undefined;
                }
                if (this.settings.target === 'manual') {
                    return r.ruleId === undefined;
                }
                return true;
            });

            this.total = filtered.length;
            this.reserves = this.reserveStateUtil.convertReserveItemsToStateDatas(filtered.slice(0, this.settings.limit), isHalfWidth);
            this.status = this.reserves.length === 0 ? 'empty' : 'ready';
            this.message = this.reserves.length === 0 ? '競合している予約はありません' : '';
        } catch (err) {
            console.error(err);
            this.reserves = [];
            this.total = 0;
            this.status = 'error';
            this.message = '競合情報を取得できませんでした';
        }
    }

    public gotoConflicts(): void {
        Util.move(this.$router, { path: '/reserves', query: { type: 'conflict' } });
    }
}

export default toNative(ReserveConflictsWidget);
</script>
