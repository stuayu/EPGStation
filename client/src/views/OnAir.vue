<template>
    <v-main>
        <TitleBar title="放映中">
            <template v-slot:menu>
                <v-btn icon variant="text" size="small" title="ピン留めを編集" v-on:click="isOpenPinnedChannelsDialog = true">
                    <v-icon>mdi-pin-outline</v-icon>
                </v-btn>
                <v-btn
                    icon
                    variant="text"
                    size="small"
                    :title="isCompactView === true ? 'カード表示にする' : 'コンパクト表示にする'"
                    :aria-label="isCompactView === true ? 'カード表示にする' : 'コンパクト表示にする'"
                    v-on:click="toggleCompactView"
                >
                    <v-icon>{{ isCompactView === true ? 'mdi-view-grid-outline' : 'mdi-view-list-outline' }}</v-icon>
                </v-btn>
                <!-- 系列でまとめた表示は系列局の一覧から選ぶ -->
                <v-btn icon variant="text" size="small" title="系列局から選ぶ" v-on:click="gotoAffiliations">
                    <v-icon>mdi-television-classic</v-icon>
                </v-btn>
            </template>
            <template v-slot:extension>
                <v-tabs v-if="isTabView === true && onAirState.getSchedules().length > 0" v-model="onAirState.selectedTab" centered>
                    <v-tab v-for="item in onAirState.getTabs()" :key="item.id" :value="item.id">{{ item.name }}</v-tab>
                </v-tabs>
            </template>
        </TitleBar>
        <transition name="page">
            <div v-if="onAirState.getSchedules().length > 0">
                <v-window v-if="isTabView === true" v-model="onAirState.selectedTab">
                    <v-window-item v-for="item in onAirState.getTabs()" :key="item.id" :value="item.id">
                        <OnAirCard
                            :items="onAirState.getSchedules(item.id)"
                            :reserveIndex="onAirState.getReserveIndex()"
                            :compact="isCompactView"
                            :showToru="isToruEnabled"
                        ></OnAirCard>
                    </v-window-item>
                </v-window>
                <div v-else>
                    <OnAirCard :items="onAirState.getSchedules()" :reserveIndex="onAirState.getReserveIndex()" :compact="isCompactView" :showToru="isToruEnabled"></OnAirCard>
                </div>
            </div>
        </transition>
        <v-alert v-if="showOfflineNoData" type="info" variant="tonal" class="ma-4">オフラインのため表示できません (保存データなし)</v-alert>
        <div style="visibility: hidden">dummy</div>
        <OnAirSelectStream></OnAirSelectStream>
        <ProgramDialog></ProgramDialog>
        <PinnedChannelsDialog v-model:isOpen="isOpenPinnedChannelsDialog"></PinnedChannelsDialog>
    </v-main>
</template>

<script lang="ts">
import PinnedChannelsDialog from '@/components/channel/PinnedChannelsDialog.vue';
import ProgramDialog from '@/components/guide/ProgramDialog.vue';
import OnAirCard from '@/components/onair/OnAirCard.vue';
import OnAirSelectStream from '@/components/onair/OnAirSelectStream.vue';
import TitleBar from '@/components/titleBar/TitleBar.vue';
import container from '@/model/ModelContainer';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import IScrollPositionState from '@/model/state/IScrollPositionState';
import IOnAirState from '@/model/state/onair/IOnAirState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import IToruState from '@/model/state/toru/IToruState';
import { ISettingStorageModel, ISettingValue } from '@/model/storage/setting/ISettingStorageModel';
import Util from '@/util/Util';
import { isOfflineStartup, isOfflineApiCacheUnavailable } from '@/util/OfflineStartup';
import * as apid from '../../../api';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';
import { shouldShowOfflineNoData } from '../../../src/util/OfflineUxUtil';
import type { RouteLocationNormalized as Route } from 'vue-router';

@Component({
    components: {
        TitleBar,
        OnAirCard,
        OnAirSelectStream,
        ProgramDialog,
        PinnedChannelsDialog,
    },
})
class OnAir extends Vue {
    public onAirState: IOnAirState = container.get<IOnAirState>('IOnAirState');
    public isLoading: boolean = true;
    get showOfflineNoData(): boolean {
        return shouldShowOfflineNoData(isOfflineStartup(), this.isLoading, isOfflineApiCacheUnavailable() === true && this.onAirState.getSchedules().length === 0);
    }
    public isOpenPinnedChannelsDialog: boolean = false;
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private settingValue: ISettingValue = container.get<ISettingStorageModel>('ISettingStorageModel').getSavedValue();
    private toruState: IToruState = container.get<IToruState>('IToruState');
    // トル数機能が有効か (状態取得後に決まる。無効なら各カードでトル数を出さない)
    public isToruEnabled: boolean = true;
    private scrollState: IScrollPositionState = container.get<IScrollPositionState>('IScrollPositionState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    // socket.io の通知はメソッドで受ける (クラスフィールドのコールバックだと this が Vue インスタンスにならず、画面へ反映されない)
    public async onUpdateStatus(): Promise<void> {
        await this.fetchData();
    }
    private updateTimer: ReturnType<typeof setTimeout> | null = null;
    private updateDigestibilityTimer: ReturnType<typeof setTimeout> | null = null;

    get isTabView(): boolean {
        return this.settingValue.isOnAirTabListView;
    }

    /**
     * コンパクト表示 (1 列の一覧) か。端末ごとの設定で、既定はカードのグリッド
     * 保存値 (getSavedValue) は再描画の対象にならないため、リアクティブな tmp を参照する
     */
    get isCompactView(): boolean {
        return this.setting.tmp.isOnAirCompactView === true;
    }

    /**
     * コンパクト表示と カードのグリッドを切り替える (端末ごとに保存する)
     */
    public toggleCompactView(): void {
        this.setting.tmp.isOnAirCompactView = !this.isCompactView;
        this.setting.save();
    }

    /**
     * 系列局の一覧へ移動する (系列を選ぶとその系列の番組表が開く)
     */
    public async gotoAffiliations(): Promise<void> {
        await Util.move(this.$router, { path: '/affiliations' });
    }

    // EIT[p/f] が流れてきたら放送中一覧を取り直す (どの局でも一覧に影響するため絞り込まない)
    // socket.io の通知はメソッドで受ける (クラスフィールドのコールバックだと this が Vue インスタンスにならず、画面へ反映されない)
    public onUpdateOnAirProgram(): void {
        void this.fetchData().catch(() => {});
    }

    public created(): void {
        // socket.io イベント
        this.socketIoModel.onUpdateState(this.onUpdateStatus);
        this.socketIoModel.onUpdateOnAirProgram(this.onUpdateOnAirProgram);
    }

    public beforeUnmount(): void {
        // socket.io イベント
        this.socketIoModel.offUpdateState(this.onUpdateStatus);
        this.socketIoModel.offUpdateOnAirProgram(this.onUpdateOnAirProgram);

        if (this.updateTimer !== null) {
            clearTimeout(this.updateTimer);
        }
        if (this.updateDigestibilityTimer !== null) {
            clearInterval(this.updateDigestibilityTimer);
        }
    }

    @Watch('$route', { immediate: true, deep: true })
    public onUrlChange(): void {
        this.onAirState.clearData();
        this.$nextTick(async () => {
            await this.fetchData().catch(() => {});

            // データ取得完了を通知
            await this.scrollState.emitDoneGetData();
        });
    }

    @Watch('onAirState.selectedTab')
    onTabChanged(): void {
        window.scroll(0, 0);
    }

    /**
     * 表示中の番組 (現在と次) のトル数を、状態とあわせて取得する。同じ番組は共有キャッシュで 1 回にまとまる
     * @return Promise<void>
     */
    private async fetchToru(): Promise<void> {
        const ids: apid.ProgramId[] = [];
        for (const item of this.onAirState.getSchedules()) {
            for (const program of item.schedule.programs.slice(0, 2)) {
                ids.push(program.id);
            }
        }
        try {
            await this.toruState.fetchStatus();
            this.isToruEnabled = this.toruState.isEnabled();
            await this.toruState.fetchCounts(ids);
        } catch (err) {
            console.error(err);
        }
    }

    /**
     * 番組データ取得
     * @return Promise<void>
     */
    private async fetchData(): Promise<void> {
        if (this.updateTimer !== null) {
            clearTimeout(this.updateTimer);
        }

        await this.onAirState
            .fetchData({
                isHalfWidth: this.settingValue.isHalfWidthDisplayed,
                // 次の番組も返してもらう (カードの NEXT 表示に使う。同じ応答に含まれるので追加の通信は無い)
                includeNextProgram: true,
            })
            .catch(err => {
                this.isLoading = false;
                this.snackbarState.open({
                    color: 'error',
                    text: '番組情報取得に失敗',
                });

                throw err;
            });
        this.isLoading = false;

        // トル数は番組一覧の取得に続けて取る (失敗しても番組一覧の表示は変えない)
        void this.fetchToru();

        if (this.updateTimer !== null) {
            clearTimeout(this.updateTimer);
        }
        this.updateTimer = setTimeout(() => {
            this.fetchData();
        }, this.onAirState.getUpdateTime());

        if (this.updateDigestibilityTimer !== null) {
            clearInterval(this.updateDigestibilityTimer);
        }
        this.updateDigestibilityTimer = setInterval(() => {
            this.onAirState.updateDigestibility();
        }, 10 * 1000);
    }
}

export default toNative(OnAir);
</script>

<style lang="sass" scoped>
.v-theme--dark.v-window
    background-color: transparent !important
</style>
