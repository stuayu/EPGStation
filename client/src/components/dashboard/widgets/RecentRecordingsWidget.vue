<template>
    <div class="recorded-widget px-4 pb-2">
        <WidgetStatus v-if="status !== 'ready'" :state="status" :message="message"></WidgetStatus>
        <template v-else>
            <div v-for="r in items" :key="r.recordedItem.id" class="mb-2">
                <RecordedsmallCard
                    :item="r"
                    :isEditMode="false"
                    :isShowDropInfo="false"
                    :noThumbnail="settings.displayStyle === 'compact'"
                    v-on:detail="gotoRecordedDetail"
                    v-on:stopEncode="stopEncode"
                ></RecordedsmallCard>
            </div>
            <div v-if="total > items.length" class="text-center">
                <v-btn variant="text" color="primary" size="small" @click="gotoRecordedList">もっと見る</v-btn>
            </div>
        </template>
    </div>
</template>

<script lang="ts">
import RecordedsmallCard from '@/components/recorded/RecordedSmallCard.vue';
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import container from '@/model/ModelContainer';
import IRecordedApiModel from '@/model/api/recorded/IRecordedApiModel';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import IRecordedUtil, { RecordedDisplayData } from '@/model/state/recorded/IRecordedUtil';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import Util from '@/util/Util';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../../api';
import { RecentRecordingsSettings } from './widgetSettings';
import { filterRecentRecordings, limitRecentRecordings } from './recentRecordingsUtil';

/**
 * 最近の録画ウィジェット: 録画済み番組を新しい順に、ジャンル・放送局の絞り込みで出す
 */
@Component({
    components: {
        RecordedsmallCard,
        WidgetStatus,
    },
})
class RecentRecordingsWidget extends Vue {
    @Prop({ required: true })
    public settings!: RecentRecordingsSettings;

    @Prop({ default: null })
    public dashboardData!: apid.DashboardData | null;

    public status: 'loading' | 'ready' | 'empty' | 'error' = 'loading';
    public message: string = '';
    public items: RecordedDisplayData[] = [];
    public total: number = 0;

    private requestId = 0;
    private recordedApiModel: IRecordedApiModel = container.get<IRecordedApiModel>('IRecordedApiModel');
    private recordedUtil: IRecordedUtil = container.get<IRecordedUtil>('IRecordedUtil');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public created(): void {
        this.socketIoModel.onUpdateState(this.onUpdateState);
        void this.fetchData();
    }

    public beforeUnmount(): void {
        this.requestId++;
        this.socketIoModel.offUpdateState(this.onUpdateState);
    }

    @Watch('settings', { deep: true })
    public onSettingsChanged(): void {
        void this.fetchData();
    }

    /**
     * 録画の追加・削除は socket.io の状態更新で伝わるため、そのたびに取り直す
     */
    public onUpdateState(): void {
        if (this.dashboardData === null) void this.fetchData();
    }

    @Watch('dashboardData', { deep: true })
    public onDashboardDataChanged(): void {
        void this.fetchData();
    }

    /**
     * 設定に従って録画済みを取得する (絞り込みは API の条件に渡す)
     */
    public async fetchData(): Promise<void> {
        const requestId = ++this.requestId;
        this.status = 'loading';
        const isHalfWidth = this.setting.getSavedValue().isHalfWidthDisplayed;
        if (this.dashboardData !== null && !this.hasFilters()) {
            this.applyDashboardData();
            return;
        }
        const option: apid.GetRecordedOption = {
            isHalfWidth,
            offset: 0,
            limit: this.settings.limit,
            isReverse: false,
        };
        if (this.settings.genre >= 0) {
            option.genre = this.settings.genre;
        }
        if (this.settings.channelId > 0) {
            option.channelId = this.settings.channelId;
        }

        try {
            const records = await this.recordedApiModel.gets(option);
            if (requestId !== this.requestId) return;
            this.total = records.total;
            this.items = records.records.map(r => this.recordedUtil.convertRecordedItemToDisplayData(r, isHalfWidth));
            this.status = this.items.length === 0 ? 'empty' : 'ready';
            this.message = this.items.length === 0 ? '録画済みの番組はありません' : '';
        } catch (err) {
            if (requestId !== this.requestId) return;
            console.error(err);
            this.items = [];
            this.total = 0;
            this.status = 'error';
            this.message = '録画済みの番組を取得できませんでした';
        }
    }

    private applyDashboardData(): void {
        const isHalfWidth = this.setting.getSavedValue().isHalfWidthDisplayed;
        const all = this.dashboardData?.recentlyRecorded.records ?? [];
        const filtered = filterRecentRecordings(all, this.settings);
        this.total = this.dashboardData?.recentlyRecorded.total ?? filtered.length;
        this.items = limitRecentRecordings(filtered, this.settings.limit).map(r => this.recordedUtil.convertRecordedItemToDisplayData(r, isHalfWidth));
        this.status = this.items.length === 0 ? 'empty' : 'ready';
        this.message = this.items.length === 0 ? '録画済みの番組はありません' : '';
    }

    private hasFilters(): boolean {
        return this.settings.genre >= 0 || this.settings.channelId > 0;
    }

    public gotoRecordedDetail(recordedId: apid.RecordedId): void {
        Util.move(this.$router, { path: `/recorded/detail/${recordedId.toString(10)}` });
    }

    public gotoRecordedList(): void {
        const query: Record<string, string> = {};
        if (this.settings.genre >= 0) query.genre = String(this.settings.genre);
        if (this.settings.channelId > 0) query.channelId = String(this.settings.channelId);
        Util.move(this.$router, { path: '/recorded', query });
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

export default toNative(RecentRecordingsWidget);
</script>
