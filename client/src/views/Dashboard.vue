<template>
    <v-main>
        <TitleBar :title="versionState.getVersionString()"></TitleBar>
        <DashboardContinueWatching v-if="isShow" :refreshKey="historyRefreshKey"></DashboardContinueWatching>
        <div class="app-content d-flex flex-column mx-auto">
            <transition name="page">
                <div v-if="isShow" class="dashboard" v-bind:class="dashboardClass">
                    <DashboardItem ref="recordingItem" :title="recordingTitle" v-on:scroll="onRecordingScroll">
                        <template v-slot:items>
                            <div class="px-2">
                                <div v-for="r in recordingState.getRecorded()" v-bind:key="r.recordedItem.id">
                                    <RecordedsmallCard
                                        :item="r"
                                        :isEditMode="false"
                                        :isShowDropInfo="false"
                                        v-on:detail="gotoRecordedDetail"
                                        v-on:stopEncode="stopEncode"
                                        :noThumbnail="true"
                                    ></RecordedsmallCard>
                                </div>
                                <div v-if="recordingState.getTotal() > recordingState.getRecorded().length" class="my-2">
                                    <v-btn variant="text" block color="primary" class="mx-auto" v-on:click="gotoNextPage('/recording')">more</v-btn>
                                </div>
                            </div>
                        </template>
                    </DashboardItem>
                    <DashboardItem ref="recordedItem" :title="recordedTitle" v-on:scroll="onRecordedScroll">
                        <template v-slot:items>
                            <div class="px-2" v-if="settingValue !== null">
                                <div v-for="r in recordedState.getRecorded()" v-bind:key="r.recordedItem.id">
                                    <RecordedsmallCard
                                        :item="r"
                                        :isEditMode="false"
                                        :isShowDropInfo="settingValue.isShowDropInfoInsteadOfDescription"
                                        v-on:detail="gotoRecordedDetail"
                                        v-on:stopEncode="stopEncode"
                                    ></RecordedsmallCard>
                                </div>
                                <div v-if="recordedState.getTotal() > recordedState.getRecorded().length" class="my-2">
                                    <v-btn variant="text" block color="primary" class="mx-auto" v-on:click="gotoNextPage('/recorded')">more</v-btn>
                                </div>
                            </div>
                        </template>
                    </DashboardItem>
                    <DashboardItem ref="reserveItem" :title="reserveTitle" v-model:bage="reserveConflictCnt" v-on:scroll="onReserveScroll" v-on:bage="gotoConflicts">
                        <template v-slot:items>
                            <div>
                                <ReservesCard :reserves="reservesState.getReserves()" :flat="true" :isEditMode="false"></ReservesCard>
                                <div v-if="reservesState.getTotal() > reservesState.getReserves().length" class="px-2 pb-2">
                                    <v-btn variant="text" block color="primary" class="mx-auto" v-on:click="gotoNextPage('/reserves')">more</v-btn>
                                </div>
                            </div>
                        </template>
                    </DashboardItem>
                    <DashboardStorageCard v-if="isShowStorageCard"></DashboardStorageCard>
                    <DashboardMissingEpisodeCard v-if="isShowMissingEpisodeCard"></DashboardMissingEpisodeCard>
                </div>
            </transition>
        </div>
    </v-main>
</template>

<script lang="ts">
import DashboardItem from '@/components/dashboard/DashboardItem.vue';
import DashboardContinueWatching from '@/components/dashboard/DashboardContinueWatching.vue';
import DashboardMissingEpisodeCard from '@/components/dashboard/DashboardMissingEpisodeCard.vue';
import DashboardStorageCard from '@/components/dashboard/DashboardStorageCard.vue';
import RecordedsmallCard from '@/components/recorded/RecordedSmallCard.vue';
import ReservesCard from '@/components/reserves/ReservesCard.vue';
import TitleBar from '@/components/titleBar/TitleBar.vue';
import container from '@/model/ModelContainer';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import IDashboardState from '@/model/state/dashboard/IDashboardState';
import IDashboardContinueWatchingState from '@/model/state/dashboard/IDashboardContinueWatchingState';
import IScrollPositionState from '@/model/state/IScrollPositionState';
import IRecordedState from '@/model/state/recorded/IRecordedState';
import IRecordingState from '@/model/state/recording/IRecordingState';
import IReservesState from '@/model/state/reserve/IReservesState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import IVersionState from '@/model/state/version/IVersionState';
import { ISettingStorageModel, ISettingValue } from '@/model/storage/setting/ISettingStorageModel';
import { isFeatureEnabled } from '@/util/FeatureFlags';
import UaUtil from '@/util/UaUtil';
import Util from '@/util/Util';
import ResizeObserver from 'resize-observer-polyfill';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';
import type { RouteLocationNormalized as Route } from 'vue-router';
import * as apid from '../../../api';

interface ScrollData {
    recordingScroll: number;
    recordedScroll: number;
    reserveScroll: number;
}


@Component({
    components: {
        TitleBar,
        DashboardItem,
        DashboardContinueWatching,
        ReservesCard,
        RecordedsmallCard,
        DashboardStorageCard,
        DashboardMissingEpisodeCard,
    },
})
class Dashboard extends Vue {
    public isShow: boolean = false;
    public dashboardState: IDashboardState = container.get<IDashboardState>('IDashboardState');
    public continueWatchingState: IDashboardContinueWatchingState = container.get<IDashboardContinueWatchingState>('IDashboardContinueWatchingState');
    public historyRefreshKey = 0;
    public recordedState: IRecordedState = container.get<IRecordedState>('IRecordedState');
    public recordingState: IRecordingState = container.get<IRecordingState>('IRecordingState');
    public reservesState: IReservesState = container.get<IReservesState>('IReservesState');

    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    public settingValue: ISettingValue | null = null;
    private scrollState: IScrollPositionState = container.get<IScrollPositionState>('IScrollPositionState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    private serverConfigModel: IServerConfigModel = container.get<IServerConfigModel>('IServerConfigModel');
    public versionState: IVersionState = container.get<IVersionState>('IVersionState');
    // socket.io の通知はメソッドで受ける (クラスフィールドのコールバックだと this が Vue インスタンスにならず、画面へ反映されない)
    public async onUpdateStatus(): Promise<void> {
        try {
            await this.fetchAllData();
            void this.continueWatchingState.fetchData();
        } catch (err) {
            console.error(err);
        }
    }

    /**
     * 視聴履歴の状態が更新されたら続きの一覧を描き直す (続きの取得と次話の解決は待たない)
     */
    public onHistoryUpdated(): void {
        this.historyRefreshKey++;
    }

    /**
     * 画面に復帰したとき視聴履歴を取り直す
     */
    public onVisibilityChange(): void {
        if (document.visibilityState === 'visible') {
            void this.continueWatchingState.fetchData();
        }
    }
    private recordingScroll: number = 0;
    private recordedScroll: number = 0;
    private reserveScroll: number = 0;

    private resizeObserver: ResizeObserver | null = null;

    get recordingTitle(): string {
        return `録画中 ${this.recordingState.getRecorded().length}/${this.recordingState.getTotal()}`;
    }

    get recordedTitle(): string {
        return `録画済み ${this.recordedState.getRecorded().length}/${this.recordedState.getTotal()}`;
    }

    get reserveTitle(): string {
        return `予約 ${this.reservesState.getReserves().length}/${this.reservesState.getTotal()}`;
    }

    get reserveConflictCnt(): number {
        return this.dashboardState.getConflictCnt();
    }

    /**
     * ストレージ使用状況カードを表示するか (featureFlags.dashboard 連動)
     */
    get isShowStorageCard(): boolean {
        return this.dashboardState.isEnabled();
    }

    /**
     * 録り逃しアラートカードを表示するか (featureFlags.dashboard かつ featureFlags.seriesLibrary が必要)
     */
    get isShowMissingEpisodeCard(): boolean {
        return this.dashboardState.isEnabled() === true && isFeatureEnabled(this.serverConfigModel.getConfig(), 'seriesLibrary') === true;
    }

    get dashboardClass(): any {
        return {
            'pb-4': UaUtil.isiOS(),
        };
    }

    public created(): void {
        this.settingValue = this.setting.getSavedValue();

        // socket.io イベント
        this.socketIoModel.onUpdateState(this.onUpdateStatus);
        document.addEventListener('visibilitychange', this.onVisibilityChange);
        this.continueWatchingState.subscribe(this.onHistoryUpdated);
    }

    public mounted(): void {
        if (UaUtil.isiOS() === false) {
            return;
        }

        /**
         * iOS, iPadOS 使用時に横示時にアドレスバーの位置を修正させる
         */
        if (this.needFixAddressBar() === true) {
            this.addFixAddressBarClass();
        }

        // set resize observer
        this.resizeObserver = new ResizeObserver(() => {
            if (this.needFixAddressBar() === true) {
                this.addFixAddressBarClass();
            } else {
                this.removeFixAddressBarClass();
            }
        });
        if (this.resizeObserver !== null) {
            this.resizeObserver.observe(this.$el);
        }
    }

    /**
     * アドレスバー修正が必要か
     * @return boolean 必要なら true を返す
     */
    private needFixAddressBar(): boolean {
        return this.$el.clientWidth >= Dashboard.MIN_MIDTH_OF_SIDE_BY_SIDE;
    }

    /**
     * アドレスバーの修正
     */
    private addFixAddressBarClass(): void {
        // html の class に guide を追加
        const element = document.getElementsByTagName('html')[0];
        element.classList.add('fix-address-bar2');
        element.style.overflow = 'auto';
    }

    /**
     * アドレスバーの修正を消去
     */
    private removeFixAddressBarClass(): void {
        // html の class から guide を削除
        const element = document.getElementsByTagName('html')[0];
        element.classList.remove('fix-address-bar2');
        element.style.overflow = '';
    }

    public beforeUnmount(): void {
        // socket.io イベント
        this.socketIoModel.offUpdateState(this.onUpdateStatus);
        document.removeEventListener('visibilitychange', this.onVisibilityChange);
        this.continueWatchingState.unsubscribe(this.onHistoryUpdated);
        this.continueWatchingState.invalidate();

        this.isShow = false;

        if (UaUtil.isiOS() === true) {
            this.removeFixAddressBarClass();
        }

        if (this.resizeObserver !== null) {
            this.resizeObserver.disconnect();
        }
    }

    /**
     * 録画中スクロール
     * @param e: Event
     */
    public onRecordingScroll(e: Event): void {
        this.recordingScroll = (e.target as HTMLElement).scrollTop;
    }

    /**
     * 録画済みスクロール
     * @param e: Event
     */
    public onRecordedScroll(e: Event): void {
        this.recordedScroll = (e.target as HTMLElement).scrollTop;
    }

    /**
     * 予約スクロール
     * @param e: Event
     */
    public onReserveScroll(e: Event): void {
        this.reserveScroll = (e.target as HTMLElement).scrollTop;
    }

    /**
     * 録画詳細へ飛ぶ
     */
    public gotoRecordedDetail(recordedId: apid.RecordedId): void {
        Util.move(this.$router, { path: `/recorded/detail/${recordedId.toString(10)}` });
    }

    /**
     * 指定したパスの次ページへ飛ぶ
     */
    public gotoNextPage(path: string): void {
        Util.move(this.$router, {
            path: path,
            query: {
                page: '2',
            },
        });
    }

    /**
     * 予約競合ページへ飛ぶ
     */
    public gotoConflicts(): void {
        console.log('goto conflict');
        Util.move(this.$router, {
            path: '/reserves',
            query: {
                type: 'conflict',
            },
        });
    }

    /**
     * エンコード停止
     * @param recordedId: apid.RecordedId
     */
    public async stopEncode(recordedId: apid.RecordedId): Promise<void> {
        try {
            await this.recordedState.stopEncode(recordedId);
            this.snackbarState.open({
                color: 'success',
                text: 'エンコード停止',
            });
        } catch (err) {
            console.error(err);
            this.snackbarState.open({
                color: 'error',
                text: 'エンコード停止に失敗',
            });
        }
    }

    /**
     * ページ更新時に呼ばれる
     */
    public handleBeforeRouteUpdate(to: Route, from: Route, next: () => void): void {
        this.saveScrollPosition();
        next();
    }

    /**
     * ページ離脱時に呼ばれる
     */
    public handleBeforeRouteLeave(to: Route, from: Route, next: () => void): void {
        this.saveScrollPosition();
        next();
    }

    /**
     * スクロール位置を記録する
     */
    private saveScrollPosition(): void {
        try {
            this.scrollState.saveScrollData({
                recordingScroll: this.recordingScroll,
                recordedScroll: this.recordedScroll,
                reserveScroll: this.reserveScroll,
            });
        } catch (err) {
            console.error(err);
        }
    }

    @Watch('$route', { immediate: true, deep: true })
    public onUrlChange(): void {
        this.$nextTick(() => {
            this.dashboardState.clearDate();
            this.recordingState.clearData();
            this.recordedState.clearData();
            this.reservesState.clearDate();

            this.$nextTick(async () => {
                await this.fetchAllData();

                this.isShow = true;
                void this.continueWatchingState.fetchData();

                this.$nextTick(async () => {
                    // スクロール位置復元を許可
                    await this.scrollState.emitDoneGetData();

                    if (this.scrollState.isNeedRestoreHistory === true) {
                        // スクロール位置復元
                        const position = this.scrollState.getScrollData<ScrollData>();
                        if (position !== null) {
                            if (typeof this.$refs.recordingItem !== 'undefined') {
                                (this.$refs.recordingItem as InstanceType<typeof DashboardItem>).setScrollTop(position.recordingScroll);
                            }
                            if (typeof this.$refs.recordedItem !== 'undefined') {
                                (this.$refs.recordedItem as InstanceType<typeof DashboardItem>).setScrollTop(position.recordedScroll);
                            }
                            if (typeof this.$refs.reserveItem !== 'undefined') {
                                (this.$refs.reserveItem as InstanceType<typeof DashboardItem>).setScrollTop(position.reserveScroll);
                            }
                        }

                        this.scrollState.isNeedRestoreHistory = false;
                    }
                });
            });
        });
    }

    /**
     * 録画中・録画済み・予約情報をまとめて取得する
     * featureFlags.dashboard が有効な場合は集約 API (`GET /api/dashboard`) から 1 リクエストで取得し、
     * その結果を各 State (recordingState/recordedState/reservesState) にそのまま反映する (個別 API は呼ばない)
     * 無効時、もしくは集約 API 取得に失敗した場合は従来通り個別 API から取得する (フォールバック)
     */
    private async fetchAllData(): Promise<void> {
        if (this.settingValue === null) {
            throw new Error('SettingValueIsNull');
        }

        const isHalfWidth = this.settingValue.isHalfWidthDisplayed;
        const limit = Math.min(50, Math.max(1, this.settingValue.recordingLength, this.settingValue.recordedLength, this.settingValue.reservesLength));

        await this.dashboardState.fetchData(isHalfWidth, limit).catch(err => {
            this.snackbarState.open({
                color: 'error',
                text: '予約情報取得に失敗',
            });
            console.error(err);
        });

        const data = this.dashboardState.getData();
        if (data !== null) {
            this.recordingState.setData(data.recording, isHalfWidth);
            this.recordedState.setData(data.recentlyRecorded, isHalfWidth);
            this.reservesState.setData(data.upcomingReserves, isHalfWidth);

            return;
        }

        // フォールバック: 機能フラグ無効時 (または集約 API 失敗時) は個別 API から取得する
        await this.recordingState.fetchData(this.createFetchRecordingDataOption()).catch(err => {
            this.snackbarState.open({
                color: 'error',
                text: '録画中データ取得に失敗',
            });
            console.error(err);
        });
        await this.recordedState.fetchData(this.createFetchRecordedDataOption()).catch(err => {
            this.snackbarState.open({
                color: 'error',
                text: '録画済みデータ取得に失敗',
            });
            console.error(err);
        });
        await this.reservesState.fetchData(this.createFetchReserveDataOption()).catch(err => {
            this.snackbarState.open({
                color: 'error',
                text: '予約データ取得に失敗',
            });
            console.error(err);
        });
    }

    /**
     * 録画中番組データ取得時のオプションを生成する
     * @return GetReserveOption
     */
    private createFetchRecordingDataOption(): apid.GetRecordedOption {
        if (this.settingValue === null) {
            throw new Error('SettingValueIsNull');
        }

        return {
            isHalfWidth: this.settingValue.isHalfWidthDisplayed,
            offset: (Util.getPageNum(this.$route) - 1) * this.settingValue.recordingLength,
            limit: this.settingValue.recordingLength,
        };
    }

    /**
     * 録画データ取得時のオプションを生成する
     * @return GetReserveOption
     */
    private createFetchRecordedDataOption(): apid.GetRecordedOption {
        if (this.settingValue === null) {
            throw new Error('SettingValueIsNull');
        }

        const option: apid.GetRecordedOption = {
            isHalfWidth: this.settingValue.isHalfWidthDisplayed,
            offset: (Util.getPageNum(this.$route) - 1) * this.settingValue.recordedLength,
            limit: this.settingValue.recordedLength,
        };

        // query から読み取り
        if (typeof this.$route.query.keyword === 'string') {
            option.keyword = this.$route.query.keyword;
        }
        if (typeof this.$route.query.ruleId !== 'undefined') {
            option.ruleId = parseInt(this.$route.query.ruleId as string, 10);
        }
        if (typeof this.$route.query.channelId !== 'undefined') {
            option.channelId = parseInt(this.$route.query.channelId as string, 10);
        }
        if (typeof this.$route.query.genre !== 'undefined') {
            option.genre = parseInt(this.$route.query.genre as string, 10);
        }
        if (typeof this.$route.query.hasOriginalFile !== 'undefined') {
            option.hasOriginalFile = (this.$route.query.hasOriginalFile as any) === true || this.$route.query.hasOriginalFile === 'true';
        }

        return option;
    }

    /**
     * 予約データ取得時のオプションを生成する
     * @return GetReserveOption
     */
    private createFetchReserveDataOption(): apid.GetReserveOption {
        if (this.settingValue === null) {
            throw new Error('SettingValueIsNull');
        }

        return {
            type: 'normal',
            isHalfWidth: this.settingValue.isHalfWidthDisplayed,
            offset: (Util.getPageNum(this.$route) - 1) * this.settingValue.reservesLength,
            limit: this.settingValue.reservesLength,
        };
    }
}

namespace Dashboard {
    export const MIN_MIDTH_OF_SIDE_BY_SIDE = 1023;
}

export default Object.assign(toNative(Dashboard), {
    beforeRouteUpdate(this: Dashboard, to: Route, from: Route, next: () => void): void {
            this.handleBeforeRouteUpdate(to, from, next);
        },
    beforeRouteLeave(this: Dashboard, to: Route, from: Route, next: () => void): void {
            this.handleBeforeRouteLeave(to, from, next);
        },
});
</script>

<style lang="sass" scoped>
.app-content
    max-width: 600px

// 横並び用設定
@media screen and (min-width: 1023px)
    .app-content
        position: relative
        height: 100%
        max-width: 1800px

    // 「視聴を続ける」の行があるときは、その高さを引いてページの二重スクロールを防ぐ
    .dashboard-history + .app-content
        height: calc(100% - 88px)

    .app-content
        .dashboard
            display: flex
            flex-wrap: wrap
            position: absolute
            top: 0
            height: 100%
            width: 100%
            overflow-y: auto

            .dash-board-item
                width: 33.3%
</style>
