<template>
    <v-main>
        <TitleBar title="EDCB 連携">
            <template v-slot:menu>
                <v-btn icon variant="text" aria-label="再読込" :disabled="busy === true" v-on:click="onRefreshAll">
                    <v-icon>mdi-refresh</v-icon>
                </v-btn>
            </template>
        </TitleBar>
        <v-container class="app-content">
            <v-alert v-if="authChecked === true && authDenied === true" type="warning" class="mb-3">
                EDCB 連携はシステム管理者だけが利用できます。
            </v-alert>
            <v-progress-linear v-else-if="authChecked === false" indeterminate></v-progress-linear>
            <template v-else>
                <v-alert type="info" density="compact" variant="tonal" class="mb-3">
                    <div>別の録画システム (EDCB) の WebAPI を読み取り専用 (GET だけ) で使います。予約の取り込みとドロップ情報の同期はどちらも EDCB 側の変更は行いません。</div>
                </v-alert>

                <EdcbUnconfiguredGuide
                    v-if="setupError !== null"
                    :can-open-settings="canOpenSettings === true"
                    :loading="busy === true"
                    v-on:retry="onSetupRetry"
                ></EdcbUnconfiguredGuide>

                <!-- EDCB の録画結果と自動予約 (EDCB の操作が許可されているときだけ出る。読み取り専用) -->
                <EdcbTunerTimeline></EdcbTunerTimeline>
                <EdcbResultsPanel></EdcbResultsPanel>
                <EdcbAutoAddsPanel></EdcbAutoAddsPanel>
                <EdcbEpgDiffPanel></EdcbEpgDiffPanel>

                <!-- (1) 予約の取り込み -->
                <v-card variant="outlined" class="mb-4">
                    <v-card-title class="text-subtitle-1">予約の取り込み</v-card-title>
                    <v-card-text>
                        <div class="text-body-2 text-medium-emphasis mb-3">
                            EDCB の予約リストを読み取り、選んだものだけ EPGStation の手動予約として追加します。取り込めるのは状態が「取り込み可」の行だけです。
                        </div>

                        <div class="d-flex flex-wrap align-center ga-2 mb-3">
                            <v-btn color="primary" variant="flat" :loading="reservesLoading === true" :disabled="busy === true || setupError !== null" v-on:click="onFetchReserves">
                                EDCB から読み込む
                            </v-btn>
                            <!-- 取り込みの操作は allowImport === true が確認できたときだけ出す (安全側) -->
                            <template v-if="allowImport === true">
                                <v-btn
                                    variant="outlined"
                                    :disabled="busy === true || reservesLoaded === false || importableCount === 0 || isAllImportableSelected === true"
                                    v-on:click="onSelectAll"
                                >
                                    すべて選択
                                </v-btn>
                                <v-btn variant="outlined" :disabled="busy === true || selectedCount === 0" v-on:click="onClearSelection">選択を解除</v-btn>
                                <v-btn color="primary" variant="tonal" :disabled="busy === true || selectedCount === 0" v-on:click="isImportConfirmOpen = true">
                                    選択した {{ selectedCountText }} 件を取り込む
                                </v-btn>
                                <span class="text-caption text-medium-emphasis">{{ selectionHint }}</span>
                            </template>
                        </div>

                        <v-alert v-if="allowImport === true" type="info" density="compact" variant="tonal" class="mb-3">
                            取り込んでも EDCB 側の予約は残るため、同じ番組が EDCB と EPGStation の両方で二重録画になります。
                        </v-alert>
                        <v-alert v-else-if="statusChecked === true" type="warning" density="compact" class="mb-3">
                            予約の取り込みは無効です。EDCB の録画は連携ツールで EPGStation に登録されるため、取り込むと同じ番組が二重録画になります。EDCB の予約を EPGStation
                            に引き継ぐ場合のみ config.yml の edcb.allowImport: true で有効にしてください
                        </v-alert>

                        <v-alert v-if="reservesError !== null && setupError === null" type="error" density="compact" class="mb-3">
                            {{ reservesError.message }}
                            <div v-if="reservesError.detail !== null" class="text-caption text-medium-emphasis mt-1">{{ reservesError.detail }}</div>
                        </v-alert>
                        <v-progress-linear v-if="reservesLoading === true" indeterminate class="mb-2"></v-progress-linear>

                        <EdcbResultPanel
                            v-if="importSummary !== null"
                            title="予約の取り込み"
                            :succeeded="importSummary.succeeded"
                            :failed="importSummary.failed"
                            failed-label="失敗"
                            :failures="importFailures"
                            v-on:dismiss="importResult = null"
                        ></EdcbResultPanel>

                        <EdcbReserveTable
                            v-if="reservesLoaded === true"
                            :rows="reserveRows"
                            :total="reserves.length"
                            :page="reservePage"
                            :page-size="pageSize"
                            :selected-ids="selectedReserveIds"
                            :disabled="busy === true"
                            :selectable="allowImport"
                            empty-text="取り込める予約はありません"
                            v-on:toggle="onToggleReserve"
                            v-on:toggle-all="onToggleAllReserves"
                            v-on:page="onMoveReservePage"
                        ></EdcbReserveTable>
                        <v-alert v-else-if="reservesLoading === false && reservesError === null && setupError === null" type="info" class="mb-3">
                            まだ読み込んでいません。「EDCB から読み込む」を押すと一覧が出ます。
                        </v-alert>
                    </v-card-text>
                </v-card>

                <!-- (2) ドロップ情報の同期 -->
                <v-card variant="outlined" class="mb-4">
                    <v-card-title class="text-subtitle-1">ドロップ情報の同期</v-card-title>
                    <v-card-text>
                        <div class="text-body-2 text-medium-emphasis mb-3">
                            EDCB の録画情報と登録済み動画ファイルをファイル名で突き合わせ、ドロップ数とスクランブル数をドロップログとして保存します。既にドロップログがある録画は上書きしません。
                        </div>

                        <div class="d-flex flex-wrap align-center ga-2 mb-3">
                            <v-btn color="primary" variant="flat" :loading="dropsLoading === true" :disabled="busy === true || setupError !== null" v-on:click="onFetchDrops">確認</v-btn>
                            <v-btn color="primary" variant="tonal" :disabled="busy === true || dropsLoaded === false || drops.length === 0" v-on:click="isDropConfirmOpen = true">
                                {{ drops.length.toLocaleString('ja-JP' ) }} 件を同期
                            </v-btn>
                            <span class="text-caption text-medium-emphasis">{{ drops.length === 0 ? '対応づけ予定はありません' : `対応づけ予定 ${drops.length.toLocaleString('ja-JP')} 件` }}</span>
                        </div>

                        <v-alert v-if="dropsError !== null && setupError === null" type="error" density="compact" class="mb-3">
                            {{ dropsError.message }}
                            <div v-if="dropsError.detail !== null" class="text-caption text-medium-emphasis mt-1">{{ dropsError.detail }}</div>
                        </v-alert>
                        <v-progress-linear v-if="dropsLoading === true" indeterminate class="mb-2"></v-progress-linear>

                        <EdcbResultPanel
                            v-if="syncSummary !== null"
                            title="ドロップ情報の同期"
                            :succeeded="syncSummary.succeeded"
                            succeeded-label="保存"
                            :failed="syncSummary.notSaved"
                            failed-label="未保存"
                            :failures="syncFailures"
                            v-on:dismiss="syncResult = null"
                        ></EdcbResultPanel>

                        <EdcbDropTable
                            v-if="dropsLoaded === true"
                            :rows="dropRows"
                            :total="drops.length"
                            :page="dropPage"
                            :page-size="pageSize"
                            empty-text="対応づけできる録画はありません"
                            v-on:page="onMoveDropPage"
                        ></EdcbDropTable>
                        <v-alert v-else-if="dropsLoading === false && dropsError === null && setupError === null" type="info" class="mb-3">
                            まだ確認していません。「確認」を押すと対象の一覧が出ます。
                        </v-alert>
                    </v-card-text>
                </v-card>
            </template>
        </v-container>

        <!-- 予約の取り込みの確認ダイアログ (取り込みが無効なときは出さない) -->
        <v-dialog v-if="allowImport === true" v-model="isImportConfirmOpen" max-width="460" :fullscreen="isMobile === true">
            <v-card>
                <v-card-title>予約を取り込みますか?</v-card-title>
                <v-card-text>
                    <div>選択した {{ selectedCountText }} 件を EPGStation の手動予約として追加します。</div>
                    <div class="mt-3">EDCB 側の予約は残るので、両方で録画されます。チューナー数と空き容量を確認してください。</div>
                </v-card-text>
                <v-card-actions>
                    <v-spacer></v-spacer>
                    <v-btn variant="text" :disabled="isImporting === true" v-on:click="isImportConfirmOpen = false">キャンセル</v-btn>
                    <v-btn color="primary" variant="text" :loading="isImporting === true" :disabled="isImporting === true" v-on:click="onImportReserves">取り込む</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>

        <!-- ドロップ情報の同期の確認ダイアログ -->
        <v-dialog v-model="isDropConfirmOpen" max-width="460" :fullscreen="isMobile === true">
            <v-card>
                <v-card-title>ドロップ情報を同期しますか?</v-card-title>
                <v-card-text>
                    <div>対応づけ予定 {{ dropCountText }} 件をドロップログとして保存します。</div>
                    <div class="mt-3">既にドロップログがある録画は上書きせずスキップされます。保存できるのはファイル名が一致した録画だけです。</div>
                </v-card-text>
                <v-card-actions>
                    <v-spacer></v-spacer>
                    <v-btn variant="text" :disabled="isSyncing === true" v-on:click="isDropConfirmOpen = false">キャンセル</v-btn>
                    <v-btn color="primary" variant="text" :loading="isSyncing === true" :disabled="isSyncing === true" v-on:click="onSyncDrops">同期する</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </v-main>
</template>

<script lang="ts">
import EdcbTunerTimeline from '@/components/edcb/EdcbTunerTimeline.vue';
import EdcbEpgDiffPanel from '@/components/edcb/EdcbEpgDiffPanel.vue';
import EdcbAutoAddsPanel from '@/components/edcb/EdcbAutoAddsPanel.vue';
import EdcbResultsPanel from '@/components/edcb/EdcbResultsPanel.vue';
import EdcbDropTable from '@/components/edcb/EdcbDropTable.vue';
import EdcbReserveTable from '@/components/edcb/EdcbReserveTable.vue';
import EdcbResultPanel from '@/components/edcb/EdcbResultPanel.vue';
import EdcbUnconfiguredGuide from '@/components/edcb/EdcbUnconfiguredGuide.vue';
import TitleBar from '@/components/titleBar/TitleBar.vue';
import container from '@/model/ModelContainer';
import { EdcbDropRow, EdcbReserveRow } from '@/model/api/edcb/EdcbViewTypes';
import IAuthApiModel from '@/model/api/auth/IAuthApiModel';
import IChannelModel from '@/model/channels/IChannelModel';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import IEdcbState from '@/model/state/edcb/IEdcbState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import {
    EDCB_PAGE_SIZE,
    EdcbApiErrorView,
    collectImportableReserveIds,
    describeEdcbApiError,
    describeEdcbReserveStatus,
    formatEdcbCount,
    formatEdcbDate,
    formatEdcbDayOfWeek,
    formatEdcbStartAt,
    formatEdcbTime,
    isEdcbReserveImportable,
    paginateEdcbItems,
    resolveEdcbPage,
    summarizeEdcbDropSyncResults,
    summarizeEdcbImportResults,
} from '@/util/EdcbViewUtil';
import { canOpenServerSettings } from '@/util/ServerSettingsAccessUtil';
import { Component, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../api';

/**
 * EDCB 連携 (/edcb)。管理者専用。
 * (1) EDCB の予約を読み取り、選んだものだけ手動予約として取り込む
 * (2) EDCB の録画情報と登録済み動画をファイル名で突き合わせ、ドロップ数をドロップログとして保存する
 * 一覧は数百〜数千件になるため、表示はすべてページ分割する
 */
@Component({
    components: {
        EdcbTunerTimeline,
        EdcbEpgDiffPanel,
        EdcbAutoAddsPanel,
        EdcbResultsPanel,
        EdcbDropTable,
        EdcbReserveTable,
        EdcbResultPanel,
        EdcbUnconfiguredGuide,
        TitleBar,
    },
})
class Edcb extends Vue {
    public edcbState: IEdcbState = container.get<IEdcbState>('IEdcbState');
    private authApi: IAuthApiModel = container.get<IAuthApiModel>('IAuthApiModel');
    private edcbApi: IEdcbApiModel = container.get<IEdcbApiModel>('IEdcbApiModel');
    private channelModel: IChannelModel = container.get<IChannelModel>('IChannelModel');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public pageSize: number = EDCB_PAGE_SIZE;

    public authChecked: boolean = false;
    public authDenied: boolean = false;
    /** 利用者がサーバー設定を開けるか (未設定案内の導線に使う) */
    public canOpenSettings: boolean = false;

    /** GET /api/edcb/status の結果。未取得または失敗時は null */
    public edcbStatus: apid.EdcbStatus | null = null;
    /** getStatus が完了したか (成功・失敗のどちらでも true) */
    public statusChecked: boolean = false;

    // 予約の取り込み
    public reservesLoading: boolean = false;
    public reservesLoaded: boolean = false;
    public reservesError: EdcbApiErrorView | null = null;
    public selectedReserveIds: number[] = [];
    public reservePage: number = 1;
    public isImportConfirmOpen: boolean = false;
    public isImporting: boolean = false;
    public importResult: apid.EdcbReserveImportResult | null = null;

    // ドロップ情報の同期
    public dropsLoading: boolean = false;
    public dropsLoaded: boolean = false;
    public dropsError: EdcbApiErrorView | null = null;
    public dropPage: number = 1;
    public isDropConfirmOpen: boolean = false;
    public isSyncing: boolean = false;
    public syncResult: apid.EdcbDropSyncResult | null = null;

    /** 未設定・URL 不正の失敗 (どちらかの区画で出たら両方に案内を出す) */
    public setupError: EdcbApiErrorView | null = null;

    get isMobile(): boolean {
        return this.$vuetify.display.smAndDown;
    }

    /** 予約の取り込みを許可するか。allowImport === true が確認できたときだけ真 (安全側) */
    get allowImport(): boolean {
        return this.edcbStatus !== null && this.edcbStatus.allowImport === true;
    }

    /** 通信中または実行中は二重実行しない */
    get busy(): boolean {
        return this.reservesLoading === true || this.isImporting === true || this.dropsLoading === true || this.isSyncing === true;
    }

    get reserves(): apid.EdcbReservePlanItem[] {
        return this.edcbState.getReserves();
    }

    get drops(): apid.EdcbDropPlanItem[] {
        return this.edcbState.getDrops();
    }

    get selectedSet(): Set<number> {
        return new Set(this.selectedReserveIds);
    }

    /** 一覧のうち選べる行の EDCB 側予約 ID */
    get importableIds(): number[] {
        return collectImportableReserveIds(this.reserves);
    }

    get importableCount(): number {
        return this.importableIds.length;
    }

    /** 選択中かつ今も取り込める行の ID (一覧の読み直しで消えた行は数えない) */
    get selectedImportableIds(): number[] {
        const selected = this.selectedSet;

        return this.importableIds.filter(id => selected.has(id));
    }

    get selectedCount(): number {
        return this.selectedImportableIds.length;
    }

    get selectedCountText(): string {
        return formatEdcbCount(this.selectedCount);
    }

    get dropCountText(): string {
        return formatEdcbCount(this.drops.length);
    }

    get isAllImportableSelected(): boolean {
        return this.importableCount > 0 && this.selectedCount === this.importableCount;
    }

    get selectionHint(): string {
        if (this.reservesLoaded === false) return '';
        if (this.importableCount === 0) return '取り込める予約はありません';

        return `取り込み可 ${formatEdcbCount(this.importableCount)} 件 / 選択中 ${this.selectedCountText} 件`;
    }

    /** 現在のページ分の行 (放送局名と状態・日時の整形はこの 1 か所で行う) */
    get reserveRows(): EdcbReserveRow[] {
        const isHalfWidth = this.setting.getSavedValue().isHalfWidthDisplayed;

        return paginateEdcbItems(this.reserves, this.reservePage, this.pageSize).map(item => {
            const status = describeEdcbReserveStatus(item.status);

            return {
                item,
                channelName: this.resolveChannelName(item, isHalfWidth),
                dateText: formatEdcbDate(item.startAt),
                dowText: formatEdcbDayOfWeek(item.startAt),
                timeText: formatEdcbTime(item.startAt),
                startAtText: formatEdcbStartAt(item.startAt),
                statusLabel: status.label,
                statusColor: status.color,
                statusHint: status.hint,
                importable: isEdcbReserveImportable(item.status),
            };
        });
    }

    /** 現在のページ分の行 */
    get dropRows(): EdcbDropRow[] {
        return paginateEdcbItems(this.drops, this.dropPage, this.pageSize).map(item => ({
            item,
            dropsText: formatEdcbCount(item.drops),
            scramblesText: formatEdcbCount(item.scrambles),
        }));
    }

    get importSummary(): ReturnType<typeof summarizeEdcbImportResults> | null {
        return this.importResult === null ? null : summarizeEdcbImportResults(this.importResult.results);
    }

    get importFailures(): { idLabel: string; reason: string }[] {
        const summary = this.importSummary;

        return summary === null ? [] : summary.failures.map(failure => ({ idLabel: `EDCB 予約 ${failure.reserveId}`, reason: failure.reason }));
    }

    get syncSummary(): ReturnType<typeof summarizeEdcbDropSyncResults> | null {
        return this.syncResult === null ? null : summarizeEdcbDropSyncResults(this.syncResult.results);
    }

    get syncFailures(): { idLabel: string; reason: string }[] {
        const summary = this.syncSummary;

        return summary === null ? [] : summary.failures.map(failure => ({ idLabel: `録画 ${failure.recordedId}`, reason: failure.reason }));
    }

    public async created(): Promise<void> {
        await this.init();
    }

    /**
     * 管理者かを確認する。管理者でなければ API を呼ばない (転送管理と同じ扱い)。
     * 取り込みの操作は allowImport を確認できたあとで出すため、認証の確認と並行して実効状態も取る
     */
    private async init(): Promise<void> {
        const statusPromise = this.loadEdcbStatus();
        try {
            const auth = await this.authApi.getStatus();
            this.authDenied = auth.enabled === true && (auth.user === null || auth.user.role !== 'admin');
        } catch (err) {
            console.error(err);
            this.authDenied = false;
        }
        await statusPromise;
        this.authChecked = true;
        if (this.authDenied === true) {
            return;
        }

        this.canOpenSettings = await canOpenServerSettings();
        // 局名はクライアント側の局情報から引くため、未取得なら取り直す
        if (this.channelModel.getChannels(true).length === 0) {
            await this.channelModel.fetchChannels().catch(err => {
                console.error(err);
            });
        }
    }

    /**
     * EDCB 連携の実効状態 (configured / showReserves / allowImport) を取る。
     * 失敗してもページを壊さず、取り込みは「不許可」のままにする (安全側)
     */
    private async loadEdcbStatus(): Promise<void> {
        try {
            this.edcbStatus = await this.edcbApi.getStatus();
        } catch (err) {
            console.error(err);
            this.edcbStatus = null;
        } finally {
            this.statusChecked = true;
        }
    }

    public async onRefreshAll(): Promise<void> {
        if (this.busy === true) return;
        if (this.reservesLoaded === true) await this.loadReserves();
        if (this.dropsLoaded === true) await this.loadDrops();
    }

    /**
     * 未設定案内の再試行。設定を変えたあとに同じ操作をやり直す
     */
    public async onSetupRetry(): Promise<void> {
        if (this.busy === true) return;
        this.setupError = null;
        await this.loadReserves();
        if (this.setupError === null) await this.loadDrops();
    }

    // -----------------------------------------------------------------------
    // 予約の取り込み
    // -----------------------------------------------------------------------

    public async onFetchReserves(): Promise<void> {
        if (this.busy === true) return;
        this.importResult = null;
        await this.loadReserves();
    }

    /**
     * 一覧を取り直す。読み直したら選択とページ位置は初期状態へ戻す
     */
    private async loadReserves(): Promise<void> {
        this.reservesLoading = true;
        this.reservesError = null;
        this.setupError = null;
        try {
            await this.edcbState.fetchReserves();
            this.reservesLoaded = true;
            this.reservePage = 1;
            this.selectedReserveIds = [];
        } catch (err) {
            console.error(err);
            const view = describeEdcbApiError(err);
            this.reservesError = view;
            this.setupError = view.kind === 'unconfigured' || view.kind === 'invalidUrl' ? view : null;
            this.snackbarState.open({ color: 'error', text: view.message });
        } finally {
            this.reservesLoading = false;
        }
    }

    public onToggleReserve(reserveId: number): void {
        if (this.busy === true) return;
        const selected = this.selectedSet;
        if (selected.has(reserveId) === true) {
            this.selectedReserveIds = this.selectedReserveIds.filter(id => id !== reserveId);

            return;
        }
        // 選べるのは取り込み可の行だけ
        if (this.importableIds.includes(reserveId) === false) return;
        this.selectedReserveIds = this.selectedReserveIds.concat([reserveId]);
    }

    public onSelectAll(): void {
        if (this.busy === true) return;
        this.selectedReserveIds = this.importableIds.slice();
    }

    public onClearSelection(): void {
        this.selectedReserveIds = [];
    }

    public onToggleAllReserves(): void {
        if (this.isAllImportableSelected === true) {
            this.onClearSelection();

            return;
        }
        this.onSelectAll();
    }

    public onMoveReservePage(page: number): void {
        this.reservePage = resolveEdcbPage(page, Math.ceil(this.reserves.length / this.pageSize) || 1);
    }

    /**
     * 確認ダイアログの実行。失敗した行があっても残りは止めないため、結果を丸ごと表示して一覧を読み直す
     */
    public async onImportReserves(): Promise<void> {
        if (this.isImporting === true) return;
        const ids = this.selectedImportableIds;
        if (ids.length === 0) return;

        this.isImporting = true;
        try {
            const result = await this.edcbState.importReserves(ids);
            this.importResult = result;
            this.isImportConfirmOpen = false;
            const summary = summarizeEdcbImportResults(result.results);
            this.snackbarState.open({
                color: summary.failed === 0 ? 'success' : 'warning',
                text: `予約の取り込み: 成功 ${formatEdcbCount(summary.succeeded)} 件 / 失敗 ${formatEdcbCount(summary.failed)} 件`,
                timeout: 6000,
            });
            await this.loadReserves();
        } catch (err) {
            console.error(err);
            const view = describeEdcbApiError(err);
            this.reservesError = view;
            this.setupError = view.kind === 'unconfigured' || view.kind === 'invalidUrl' ? view : null;
            this.snackbarState.open({ color: 'error', text: view.message });
        } finally {
            this.isImporting = false;
        }
    }

    // -----------------------------------------------------------------------
    // ドロップ情報の同期
    // -----------------------------------------------------------------------

    public async onFetchDrops(): Promise<void> {
        if (this.busy === true) return;
        this.syncResult = null;
        await this.loadDrops();
    }

    private async loadDrops(): Promise<void> {
        this.dropsLoading = true;
        this.dropsError = null;
        this.setupError = null;
        try {
            await this.edcbState.fetchDrops();
            this.dropsLoaded = true;
            this.dropPage = 1;
        } catch (err) {
            console.error(err);
            const view = describeEdcbApiError(err);
            this.dropsError = view;
            this.setupError = view.kind === 'unconfigured' || view.kind === 'invalidUrl' ? view : null;
            this.snackbarState.open({ color: 'error', text: view.message });
        } finally {
            this.dropsLoading = false;
        }
    }

    public onMoveDropPage(page: number): void {
        this.dropPage = resolveEdcbPage(page, Math.ceil(this.drops.length / this.pageSize) || 1);
    }

    public async onSyncDrops(): Promise<void> {
        if (this.isSyncing === true) return;
        if (this.drops.length === 0) return;

        this.isSyncing = true;
        try {
            const result = await this.edcbState.syncDrops();
            this.syncResult = result;
            this.isDropConfirmOpen = false;
            const summary = summarizeEdcbDropSyncResults(result.results);
            this.snackbarState.open({
                color: summary.notSaved === 0 ? 'success' : 'warning',
                text: `ドロップ情報の同期: 保存 ${formatEdcbCount(summary.succeeded)} 件 / 未保存 ${formatEdcbCount(summary.notSaved)} 件`,
                timeout: 6000,
            });
            await this.loadDrops();
        } catch (err) {
            console.error(err);
            const view = describeEdcbApiError(err);
            this.dropsError = view;
            this.setupError = view.kind === 'unconfigured' || view.kind === 'invalidUrl' ? view : null;
            this.snackbarState.open({ color: 'error', text: view.message });
        } finally {
            this.isSyncing = false;
        }
    }

    /**
     * EDCB 予約の局名を引く。引けなければ null (画面では「局不明」と出す)
     * @param item: apid.EdcbReservePlanItem
     * @param isHalfWidth: boolean 半角表示設定
     * @return string | null
     */
    private resolveChannelName(item: apid.EdcbReservePlanItem, isHalfWidth: boolean): string | null {
        if (item.channelId === null) return null;
        const channel = this.channelModel.findChannel(item.channelId, isHalfWidth);

        return channel === null ? null : channel.name;
    }
}

export default toNative(Edcb);
</script>

<style lang="sass" scoped>
.app-content
    max-width: 1200px
</style>
