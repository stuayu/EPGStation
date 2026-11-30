<template>
    <v-main>
        <TitleBar title="人気番組ランキング"></TitleBar>
        <v-container class="ranking-page">
            <RankingFilter :filter="rankingState.getFilter()" :regions="regions" v-on:change="onChangeFilter"></RankingFilter>

            <v-alert v-if="isToruDisabled === true" type="info" variant="tonal" density="compact" class="my-3">
                <div class="d-flex align-center flex-wrap ga-2">
                    <span class="flex-grow-1">{{ toruGuide?.message ?? 'トル数機能が無効になっています。' }}</span>
                    <v-btn v-if="toruGuide?.linkText && toruGuide?.linkTo" size="small" variant="text" color="primary" :to="toruGuide.linkTo">{{ toruGuide.linkText }}</v-btn>
                </div>
            </v-alert>
            <v-alert v-else-if="showCrossRegionNotice" type="info" variant="tonal" density="compact" class="my-3">
                放送波や地域をまたぐ生のトル数は直接比べられないことがあります。並びは基準値に対する倍率を優先しています。
            </v-alert>
            <v-alert v-if="hasError === true" type="warning" variant="tonal" density="compact" class="my-3">
                <div class="d-flex align-center flex-wrap ga-2">
                    <span class="flex-grow-1">{{ items.length > 0 ? '再取得に失敗しました。表示は前回の結果です (未予約とはみなしません)。' : '取得に失敗しました。' }}</span>
                    <v-btn size="small" variant="text" color="primary" @click="retry">再試行</v-btn>
                    <v-btn v-if="errorLink !== null" size="small" variant="text" color="primary" :to="errorLink.linkTo">{{ errorLink.linkText }}</v-btn>
                </div>
            </v-alert>

            <div v-if="total !== null && isToruDisabled === false" class="text-body-2 my-2">{{ total }} 件中 {{ items.length }} 件表示 (最大 {{ maxItems }} 件)</div>

            <div v-if="isLoading === true && items.length === 0" class="text-center my-6">
                <v-progress-circular indeterminate color="primary"></v-progress-circular>
            </div>
            <div v-else-if="items.length === 0 && isToruDisabled === false && total === 0" class="text-center text-medium-emphasis my-6">条件に合う番組がありません</div>

            <RankingItemCard
                v-for="item in items"
                :key="item.program.id"
                :item="item"
                :channelName="channelName(item.program.channelId)"
                v-on:detail="openDetail"
            ></RankingItemCard>

            <v-btn v-if="hasMore === true && isToruDisabled === false" block variant="tonal" color="primary" class="my-3" :loading="isLoading" @click="loadMore">
                さらに{{ pageSize }}件読み込む
            </v-btn>
        </v-container>
        <ProgramDialog></ProgramDialog>
    </v-main>
</template>

<script lang="ts">
import ProgramDialog from '@/components/guide/ProgramDialog.vue';
import RankingFilter from '@/components/ranking/RankingFilter.vue';
import RankingItemCard from '@/components/ranking/RankingItemCard.vue';
import TitleBar from '@/components/titleBar/TitleBar.vue';
import IChannelModel from '@/model/channels/IChannelModel';
import container from '@/model/ModelContainer';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import { ToruRankingItem } from '@/model/api/toru/ToruTypes';
import IGuideProgramDialogState, { ProgramDialogReseveItem } from '@/model/state/guide/IGuideProgramDialogState';
import IRankingState from '@/model/state/ranking/IRankingState';
import IToruState from '@/model/state/toru/IToruState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import { needsCrossRegionNotice, RANKING_MAX_ITEMS, RANKING_PAGE_SIZE, RankingFilter as RankingFilterType } from '@/util/RankingQueryUtil.mjs';
import { toDialogReserve } from '@/util/ToruDisplayUtil.mjs';
import { resolveToruErrorLink, resolveToruSetupGuide } from '@/util/ToruSetupUtil.mjs';
import type { ToruSetupGuide } from '@/util/ToruSetupUtil.mjs';
import { canOpenServerSettings } from '@/util/ServerSettingsAccessUtil';
import * as apid from '../../../api';
import { Component, Vue, toNative } from 'vue-facing-decorator';

/**
 * 人気番組ランキング (/ranking)。絞り込み・並び替え・ページングはすべてサーバ側
 */
@Component({
    components: { ProgramDialog, RankingFilter, RankingItemCard, TitleBar },
})
class Ranking extends Vue {
    public pageSize: number = RANKING_PAGE_SIZE;
    public maxItems: number = RANKING_MAX_ITEMS;
    public regions: number[] = [];
    public isToruDisabled: boolean = false;
    /** トル数が無効・未設定のときの案内 (設定画面への導線を含む。不要なら null) */
    public toruGuide: ToruSetupGuide | null = null;
    /** 利用者がサーバー設定を開けるか (取得失敗時の導線に使う) */
    private canOpenSettings: boolean = false;

    public rankingState: IRankingState = container.get<IRankingState>('IRankingState');
    private toruState: IToruState = container.get<IToruState>('IToruState');
    private channelModel: IChannelModel = container.get<IChannelModel>('IChannelModel');
    private dialogState: IGuideProgramDialogState = container.get<IGuideProgramDialogState>('IGuideProgramDialogState');
    private settingModel: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');

    get items(): ToruRankingItem[] {
        return this.rankingState.getItems();
    }

    get total(): number | null {
        return this.rankingState.getTotal();
    }

    get hasMore(): boolean {
        return this.rankingState.hasMore();
    }

    get isLoading(): boolean {
        return this.rankingState.isLoading();
    }

    get hasError(): boolean {
        return this.rankingState.hasError();
    }

    /** 取得失敗時にトル数の設定を確認する導線 (権限が無ければ null) */
    get errorLink(): { linkText: string; linkTo: object } | null {
        return resolveToruErrorLink(this.canOpenSettings);
    }

    get showCrossRegionNotice(): boolean {
        return needsCrossRegionNotice(this.rankingState.getFilter());
    }

    public async created(): Promise<void> {
        // 復帰・再接続・予約変更で予約状態を取り直す (メソッドを直接渡す)
        this.socketIoModel.onUpdateState(this.onUpdateStatus);
        this.socketIoModel.onConnect(this.onSocketConnect);
        document.addEventListener('visibilitychange', this.onVisibilityChange, false);

        const status = await this.toruState.fetchStatus();
        if (status !== null) {
            this.regions = status.regions;
        }
        this.canOpenSettings = await canOpenServerSettings();
        this.toruGuide = resolveToruSetupGuide(status, this.canOpenSettings);
        this.isToruDisabled = this.toruState.isEnabled() === false;

        try {
            await this.channelModel.fetchChannels();
        } catch (err) {
            console.error(err);
        }

        if (this.isToruDisabled === false && this.items.length === 0) {
            await this.load(() => this.rankingState.fetchFirst());
        }
    }

    public beforeUnmount(): void {
        this.socketIoModel.offUpdateState(this.onUpdateStatus);
        this.socketIoModel.offConnect(this.onSocketConnect);
        document.removeEventListener('visibilitychange', this.onVisibilityChange, false);
    }

    /**
     * 条件を変えて先頭から取り直す
     * @param partial: Partial<RankingFilter>
     */
    public async onChangeFilter(partial: Partial<RankingFilterType>): Promise<void> {
        await this.load(() => this.rankingState.setFilter(partial));
    }

    public async loadMore(): Promise<void> {
        await this.load(() => this.rankingState.fetchMore());
    }

    public async retry(): Promise<void> {
        await this.load(() => this.rankingState.fetchFirst());
    }

    /**
     * 取得処理の共通エラー処理。失敗時も表示中の一覧は消さない
     * @param fn: () => Promise<void>
     */
    private async load(fn: () => Promise<void>): Promise<void> {
        try {
            await fn();
        } catch (err) {
            this.snackbarState.open({ color: 'error', text: 'ランキングを取得できませんでした' });
            console.error(err);
        }
        this.syncDialogReserve();
    }

    /**
     * 予約変更・復帰時に読み込み済みの範囲を取り直す
     */
    public async onUpdateStatus(): Promise<void> {
        await this.refreshReservations();
    }

    public async onSocketConnect(): Promise<void> {
        await this.refreshReservations();
    }

    public async onVisibilityChange(): Promise<void> {
        if (document.visibilityState !== 'visible') return;
        await this.refreshReservations();
    }

    private async refreshReservations(): Promise<void> {
        if (this.items.length === 0 || this.isToruDisabled === true) return;
        try {
            await this.rankingState.refreshLoaded();
        } catch (err) {
            console.error(err);
        }
        this.syncDialogReserve();
    }

    /**
     * 開いているダイアログの予約表示を、最新の予約状態へ合わせる
     */
    private syncDialogReserve(): void {
        if (this.dialogState.isOpen !== true) return;
        const programId = this.dialogState.getProgramId();
        if (programId === null) return;
        const row = this.items.find(item => item.program.id === programId);
        if (row === undefined) return;
        this.dialogState.updateReserve(this.dialogReserveOf(row.reservation) ?? null);
    }

    /**
     * 番組詳細 (予約・削除のダイアログ) を開く
     * @param item: ToruRankingItem
     */
    public openDetail(item: ToruRankingItem): void {
        this.dialogState.open({
            channel: null,
            program: item.program,
            reserve: this.dialogReserveOf(item.reservation),
        });
    }

    /**
     * 予約状態をダイアログの予約表示へ変換する (型の付け替えはここだけで行う)
     * @param summary: ToruRankingItem['reservation']
     * @return ProgramDialogReseveItem | undefined
     */
    public dialogReserveOf(summary: ToruRankingItem['reservation']): ProgramDialogReseveItem | undefined {
        return toDialogReserve(summary) as ProgramDialogReseveItem | undefined;
    }

    /**
     * 局名を引く。局情報が無ければ ID を出す
     * @param channelId: apid.ChannelId
     * @return string
     */
    public channelName(channelId: apid.ChannelId): string {
        const isHalfWidth = this.settingModel.getSavedValue().isHalfWidthDisplayed;
        return this.channelModel.findChannel(channelId, isHalfWidth)?.name ?? String(channelId);
    }
}

export default toNative(Ranking);
</script>
