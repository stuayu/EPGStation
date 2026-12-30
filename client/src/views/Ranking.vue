<template>
    <v-main>
        <TitleBar title="人気番組ランキング"></TitleBar>
        <v-container class="ranking-page">
            <RankingFilter :filter="rankingState.getFilter()" :regions="regions" v-on:change="onChangeFilter" v-on:reset="onResetFilter"></RankingFilter>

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
                v-for="(item, index) in items"
                :key="item.program.id"
                :item="item"
                :rank="rankingState.getFilter().sort === startSort ? null : index + 1"
                :edcb-program-ids="edcbProgramIds"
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
import { ToruRankingBroadcast, ToruRankingItem } from '@/model/api/toru/ToruTypes';
import IGuideProgramDialogState from '@/model/state/guide/IGuideProgramDialogState';
import IRankingState from '@/model/state/ranking/IRankingState';
import IToruState from '@/model/state/toru/IToruState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import { needsCrossRegionNotice, RANKING_MAX_ITEMS, RANKING_PAGE_SIZE, RANKING_SORTS, RankingFilter as RankingFilterType } from '@/util/RankingQueryUtil.mjs';
import { buildRankingDialogOption } from '@/util/RankingDialogOption.mjs';
import { resolveToruErrorLink, resolveToruSetupGuide } from '@/util/ToruSetupUtil.mjs';
import type { ToruSetupGuide } from '@/util/ToruSetupUtil.mjs';
import { canOpenServerSettings } from '@/util/ServerSettingsAccessUtil';
import IAuthApiModel from '@/model/api/auth/IAuthApiModel';
import { rankingStorageKey, restoreRankingPageFilter, saveRankingPageFilter } from '@/util/RankingPagePreferences.mjs';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import { shouldShowEdcbControl } from '@/util/EdcbViewUtil';
import { enabledEdcbProgramIds } from '@/util/RankingEdcbDisplay.mjs';
import { withTimeout } from '@/util/AsyncTimeoutUtil';
import * as apid from '../../../api';
import { IToruDisplaySettingStorageModel } from '@/model/storage/toru/IToruDisplaySettingStorageModel';
import { TORU_DISPLAY_SETTING_CHANGE_EVENT } from '@/util/ToruDisplayTypes';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';

/**
 * 人気番組ランキング (/ranking)。絞り込み・並び替え・ページングはすべてサーバ側
 */
@Component({
    components: { ProgramDialog, RankingFilter, RankingItemCard, TitleBar },
})
class Ranking extends Vue {
    private authApi = container.get<IAuthApiModel>('IAuthApiModel');
    private preferencesKey: string | null = null;
    private preferencesReady = false;

    private getPreferencesStorage(): Storage | null {
        try { return window.localStorage; } catch { return null; }
    }

    public edcbProgramIds: ReadonlySet<number> | null = null;
    private edcbApi = container.get<IEdcbApiModel>('IEdcbApiModel');
    private edcbPolling: ReturnType<typeof setInterval> | null = null;
    private edcbPending = false;
    private edcbDisposed = false;

    public startSort = RANKING_SORTS[2];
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
    private toruDisplaySetting: IToruDisplaySettingStorageModel = container.get<IToruDisplaySettingStorageModel>('IToruDisplaySettingStorageModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');

    get items(): ToruRankingItem[] {
        return this.preferencesReady ? this.rankingState.getItems() : [];
    }

    get total(): number | null {
        return this.preferencesReady ? this.rankingState.getTotal() : null;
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
        window.addEventListener(TORU_DISPLAY_SETTING_CHANGE_EVENT, this.onToruDisplaySettingChanged);
        window.addEventListener('storage', this.onToruDisplaySettingStorageChange);
        // 復帰・再接続・予約変更で予約状態を取り直す (メソッドを直接渡す)
        this.socketIoModel.onUpdateState(this.onUpdateStatus);
        this.socketIoModel.onConnect(this.onSocketConnect);
        document.addEventListener('visibilitychange', this.onVisibilityChange, false);
        void this.refreshEdcb();
        this.edcbPolling = setInterval(() => {
            if (document.visibilityState === 'visible') void this.refreshEdcb();
        }, 60000);

        const auth = await withTimeout(this.authApi.getStatus(), 3000).catch(() => null);
        if (this.edcbDisposed) return;
        const scope = auth?.user ? `user-${auth.user.id}` : auth?.enabled === false ? 'local' : null;
        this.preferencesKey = rankingStorageKey(scope);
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

        if (this.edcbDisposed) return;
        this.preferencesReady = true;
        if (!this.isToruDisabled) await this.applySavedFilter();
    }

    private async refreshEdcb(): Promise<void> {
        if (this.edcbPending || this.edcbDisposed) return;
        this.edcbPending = true;
        try {
            const status = await withTimeout(this.edcbApi.getStatus(), 8000);
            if (this.edcbDisposed) return;
            if (!status.configured && !status.allowControl) {
                this.edcbProgramIds = new Set();
            } else if (shouldShowEdcbControl(status)) {
                const { reserves } = await withTimeout(this.edcbApi.getControlReserves(), 8000);
                if (!this.edcbDisposed) this.edcbProgramIds = new Set(enabledEdcbProgramIds(reserves));
            } else {
                this.edcbProgramIds = null;
            }
        } catch {
            if (!this.edcbDisposed) this.edcbProgramIds = null;
        } finally {
            this.edcbPending = false;
        }
    }

    public beforeUnmount(): void {
        this.edcbDisposed = true;
        if (this.edcbPolling !== null) clearInterval(this.edcbPolling);
        this.socketIoModel.offUpdateState(this.onUpdateStatus);
        this.socketIoModel.offConnect(this.onSocketConnect);
        document.removeEventListener('visibilitychange', this.onVisibilityChange, false);
        window.removeEventListener(TORU_DISPLAY_SETTING_CHANGE_EVENT, this.onToruDisplaySettingChanged);
        window.removeEventListener('storage', this.onToruDisplaySettingStorageChange);
    }

    public onToruDisplaySettingChanged(): void {
        if (!this.preferencesReady || this.isToruDisabled) return;
        void this.load(() => this.rankingState.fetchFirst());
    }

    public onToruDisplaySettingStorageChange(event: StorageEvent): void {
        if (event.key === this.toruDisplaySetting.getStorageKey()) this.onToruDisplaySettingChanged();
    }

    /**
     * 条件を変えて先頭から取り直す
     * @param partial: Partial<RankingFilter>
     */
    public async onChangeFilter(partial: Partial<RankingFilterType>): Promise<void> {
        const request = this.rankingState.setFilter(partial);
        saveRankingPageFilter(this.getPreferencesStorage(), this.preferencesKey, this.rankingState.getFilter(), this.$route.query);
        await this.load(() => request);
    }

    public async onResetFilter(): Promise<void> {
        saveRankingPageFilter(this.getPreferencesStorage(), this.preferencesKey, null, this.$route.query);
        const defaults = restoreRankingPageFilter(null, null, this.$route.query);
        await this.load(() => this.rankingState.setFilter(defaults));
    }

    @Watch('$route.query', { deep: true })
    public async applySavedFilter(): Promise<void> {
        if (!this.preferencesReady || this.isToruDisabled) return;
        const filter = restoreRankingPageFilter(this.getPreferencesStorage(), this.preferencesKey, this.$route.query);
        await this.load(() => this.rankingState.setFilter(filter));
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
        void this.refreshEdcb();
        await this.refreshReservations();
    }

    public async onSocketConnect(): Promise<void> {
        void this.refreshEdcb();
        await this.refreshReservations();
    }

    public async onVisibilityChange(): Promise<void> {
        if (document.visibilityState !== 'visible') return;
        void this.refreshEdcb();
        await this.refreshReservations();
    }

    private async refreshReservations(): Promise<void> {
        if (!this.preferencesReady || this.isToruDisabled) return;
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
        // 代表の番組だけでなく、局ごとの行の番組を開いているときも、その行の予約状態へ合わせる
        const row = this.items.find(item => item.program.id === programId || (item.broadcasts ?? []).some(b => b.program.id === programId));
        if (row === undefined) return;
        const option = this.rankingDialogOptionOf(row, programId);
        this.dialogState.updateReserve(option.reserve ?? null);
        this.dialogState.updateAlternatives(option.alternatives ?? []);
    }

    /**
     * ランキングの 1 件から番組詳細の内容を作る。候補は同時放送 (broadcasts) だけ
     * @param item: ToruRankingItem
     * @param selectedProgramId: 開く番組 ID (null なら代表)
     */
    private rankingDialogOptionOf(item: ToruRankingItem, selectedProgramId: number | null) {
        const isHalfWidth = this.settingModel.getSavedValue().isHalfWidthDisplayed;
        return buildRankingDialogOption(item, selectedProgramId, channelId => this.channelModel.findChannel(channelId, isHalfWidth));
    }

    /**
     * 番組詳細 (予約・削除のダイアログ) を開く。局ごとの行から開いたときは、その局の番組を開く
     * @param item: ToruRankingItem
     * @param broadcast: 局ごとの行 (省略時は代表)
     */
    public openDetail(item: ToruRankingItem, broadcast?: ToruRankingBroadcast): void {
        this.dialogState.open(this.rankingDialogOptionOf(item, broadcast?.program.id ?? null));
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
