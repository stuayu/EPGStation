<template>
    <v-main>
        <EditTitleBar
            v-if="isEditMode === true"
            :title="selectedTitle"
            v-model:isEditMode="isEditMode"
            v-on:exit="onFinishEdit"
            v-on:selectall="onSelectAll"
            v-on:encode="onMultipleEncode"
            v-on:delete="onMultiplueDeletion"
            :showEncode="true"
        ></EditTitleBar>
        <TitleBar v-else title="録画済み">
            <template v-slot:menu>
                <v-btn
                    v-if="isEnabledSeriesLibrary === true && sourceMode === 'local'"
                    icon
                    variant="text"
                    size="small"
                    :title="isShowAsSeries === true ? '従来のフラット表示にする' : 'シリーズ表示にする'"
                    v-on:click="toggleSeriesView"
                >
                    <v-icon>{{ isShowAsSeries === true ? 'mdi-view-list' : 'mdi-folder-play' }}</v-icon>
                </v-btn>
                <RecordedSearchMenu v-if="sourceMode === 'local'"></RecordedSearchMenu>
                <v-btn
                    v-if="sourceMode === 'local'"
                    icon
                    variant="text"
                    size="small"
                    :title="isShowAsSeries ? 'シリーズ表示ではトル数順を利用できません' : (isToruSort ? '録画日時順に並べ替え' : 'トル数順に並べ替え')"
                    :aria-label="isShowAsSeries ? 'シリーズ表示ではトル数順を利用できません' : (isToruSort ? '録画日時順に並べ替え' : 'トル数順に並べ替え')"
                    :disabled="isShowAsSeries"
                    v-on:click="toggleToruSort"
                >
                    <v-icon>{{ isToruSort ? 'mdi-sort-clock-descending' : 'mdi-chart-line' }}</v-icon>
                </v-btn>
                <RecordedMainMenu
                    v-if="sourceMode === 'local'"
                    v-on:edit="onEdit"
                    v-on:cleanup="onCleanup"
                    v-on:import="onImport"
                    v-on:changedTitleDisplay="onChangedTitleDisplay"
                ></RecordedMainMenu>
            </template>
        </TitleBar>
        <v-tabs
            v-if="isDlnaVisible === true || isImportWatchVisible === true"
            v-model="sourceMode"
            density="compact"
            class="source-tabs"
            color="primary"
        >
            <v-tab value="local">ローカル</v-tab>
            <v-tab v-if="isDlnaVisible === true" value="dlna">外部機器</v-tab>
            <v-tab v-if="isImportWatchVisible === true" value="import" data-testid="recorded-import-tab">取り込み</v-tab>
        </v-tabs>
        <DlnaBrowser v-if="sourceMode === 'dlna'"></DlnaBrowser>
        <RecordedImportWatch v-else-if="sourceMode === 'import'"></RecordedImportWatch>
        <template v-else-if="isShowAsSeries === true">
            <v-container>
                <v-alert type="info" class="mb-3">シリーズ表示 (試験的)。作品ごとにまとめて表示します。従来表示に戻すには右上のアイコンをクリックしてください。</v-alert>
                <v-text-field v-model="seriesKeyword" label="シリーズを検索" clearable prepend-inner-icon="mdi-magnify" @keyup.enter="searchSeries"></v-text-field>
                <v-row>
                    <v-col v-for="item in seriesItems" :key="item.id" cols="12" sm="6" md="4">
                        <v-card :to="`/series/${item.id}`" height="100%">
                            <v-card-title>{{ item.title }}</v-card-title>
                            <v-card-subtitle>{{ item.normalizedTitle }}</v-card-subtitle>
                        </v-card>
                    </v-col>
                </v-row>
                <v-alert v-if="seriesLoading === false && seriesItems.length === 0" type="info">シリーズがありません</v-alert>
                <div class="mt-4">
                    <div class="text-center text-caption text-grey mb-1" v-if="seriesTotal > 0">
                        {{ seriesOffset + 1 }}–{{ Math.min(seriesOffset + seriesLimit, seriesTotal) }} / {{ seriesTotal }}
                    </div>
                    <v-pagination
                        v-if="seriesTotalPages > 1"
                        v-model="seriesPage"
                        :circle="false"
                        :length="seriesTotalPages"
                        :total-visible="7"
                        @update:model-value="loadSeries"
                    ></v-pagination>
                </div>
            </v-container>
        </template>
        <transition v-else name="page">
            <div v-if="settingValue !== null && recordedState.getRecorded().length > 0" ref="appContent" class="app-content pa-1">
                <div v-bind:style="contentWrapStyle">
                    <RecordedItems
                        :recorded="recordedState.getRecorded()"
                        v-on:detail="gotoDetail"
                        v-on:stopEncode="stopEncode"
                        v-on:selected="selectItem"
                        v-on:offlinePlay="playOffline"
                        :isTableMode="settingValue.isShowTableMode === true"
                        v-model:isEditMode="isEditMode"
                        :isShowDropInfo="settingValue.isShowDropInfoInsteadOfDescription"
                    ></RecordedItems>
                    <Pagination v-if="isEditMode === false" :total="recordedState.getTotal()" :pageSize="settingValue.recordedLength"></Pagination>
                    <div style="visibility: hidden">dummy</div>
                </div>
            </div>
        </transition>
        <RecordedMultipleDeletionDialog
            v-if="isEditMode === true"
            v-model:isOpen="isOpenMultiplueDeletionDialog"
            :total="recordedState.getSelectedCnt().cnt"
            v-on:delete="onExecuteMultiplueDeletion"
        ></RecordedMultipleDeletionDialog>
        <RecordedMultipleEncodeDialog
            v-if="isEditMode === true"
            v-model:isOpen="isOpenMultipleEncodeDialog"
            :total="recordedState.getSelectedCnt().cnt"
            v-on:encode="onExecuteMultipleEncode"
        ></RecordedMultipleEncodeDialog>
        <RecordedCleanupDialog v-model:isOpen="isOpenCleanupDialog"></RecordedCleanupDialog>
        <RecordedImportDialog v-model:isOpen="isOpenImportDialog"></RecordedImportDialog>
    </v-main>
</template>

<script lang="ts">
import Pagination from '@/components/pagination/Pagination.vue';
import RecordedCleanupDialog from '@/components/recorded/RecordedCleanupDialog.vue';
import RecordedImportDialog from '@/components/recorded/RecordedImportDialog.vue';
import RecordedImportWatch from '@/components/recorded/import/RecordedImportWatch.vue';
import RecordedItems from '@/components/recorded/RecordedItems.vue';
import RecordedMainMenu from '@/components/recorded/RecordedMainMenu.vue';
import RecordedMultipleDeletionDialog from '@/components/recorded/RecordedMultipleDeletionDialog.vue';
import RecordedMultipleEncodeDialog from '@/components/recorded/RecordedMultipleEncodeDialog.vue';
import RecordedSearchMenu from '@/components/recorded/RecordedSearchMenu.vue';
import DlnaBrowser from '@/components/dlna/DlnaBrowser.vue';
import EditTitleBar from '@/components/titleBar/EditTitleBar.vue';
import TitleBar from '@/components/titleBar/TitleBar.vue';
import container from '@/model/ModelContainer';
import ISeriesApiModel, { SeriesListItem } from '@/model/api/series/ISeriesApiModel';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import IScrollPositionState from '@/model/state/IScrollPositionState';
import IRecordedState, { MultipleDeletionOption, MultipleEncodeOption } from '@/model/state/recorded/IRecordedState';
import IDlnaBrowseState from '@/model/state/dlna/IDlnaBrowseState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { ISettingStorageModel, ISettingValue } from '@/model/storage/setting/ISettingStorageModel';
import { isFeatureEnabled } from '@/util/FeatureFlags';
import Util from '@/util/Util';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';
import type { LocationQueryRaw, RouteLocationNormalized as Route } from 'vue-router';
import * as apid from '../../../api';
import type { OfflineVideoRecord } from '@/services/OfflineVideoStorage';
import { getOfflineVideoKey } from '../../../src/util/OfflineUxUtil';


@Component({
    components: {
        DlnaBrowser,
        TitleBar,
        EditTitleBar,
        RecordedSearchMenu,
        RecordedMainMenu,
        RecordedItems,
        Pagination,
        RecordedMultipleDeletionDialog,
        RecordedMultipleEncodeDialog,
        RecordedCleanupDialog,
        RecordedImportDialog,
        RecordedImportWatch,
    },
})
class Recorded extends Vue {
    public isEditMode: boolean = false;
    public isOpenMultiplueDeletionDialog: boolean = false;
    public isOpenMultipleEncodeDialog: boolean = false;
    public isOpenCleanupDialog: boolean = false;
    public isOpenImportDialog: boolean = false;

    // 表示元。既定はローカルの録画 (外部機器は DLNA が有効なときだけ選べる)
    public sourceMode: 'local' | 'dlna' | 'import' = 'local';
    private dlnaBrowseState: IDlnaBrowseState = container.get<IDlnaBrowseState>('IDlnaBrowseState');

    private isVisibilityHidden: boolean = false;
    public recordedState: IRecordedState = container.get<IRecordedState>('IRecordedState');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    public settingValue: ISettingValue | null = null;
    private scrollState: IScrollPositionState = container.get<IScrollPositionState>('IScrollPositionState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    private serverConfigModel: IServerConfigModel = container.get<IServerConfigModel>('IServerConfigModel');
    private seriesApi: ISeriesApiModel = container.get<ISeriesApiModel>('ISeriesApiModel');

    // シリーズ単位表示 (§4.4)。既定は従来のフラット表示 (isShowRecordedAsSeries の保存値に従う)
    public isShowAsSeries: boolean = false;
    public seriesItems: SeriesListItem[] = [];
    public seriesTotal = 0;
    public seriesOffset = 0;
    public seriesLimit = 30;
    public seriesLoading = false;
    public seriesKeyword = '';
    // 遅れて届いた古い応答で新しい画面を上書きしないための要求番号 (ルート変更 / シリーズ一覧それぞれ)
    private listRequestSeq = 0;
    private seriesRequestSeq = 0;
    // ルート変更による初回の一覧読込が進行中か
    private isListLoading = false;
    // 読込中に届いた socket 更新。読込完了後に一度だけ取り直す
    private isRefreshQueued = false;

    /**
     * 外部機器 (DLNA) のタブを出すか。DLNA が無効 (または状態が取れない) ときは出さない
     */
    /**
     * 取り込みフォルダーの監視 (「取り込み」タブ) を出すか。外部録画ファイルの取り込み機能が有効なときだけ出す
     */
    get isImportWatchVisible(): boolean {
        return isFeatureEnabled(this.serverConfigModel.getConfig(), 'externalFileImport');
    }

    get isDlnaVisible(): boolean {
        return this.dlnaBrowseState.isFeatureAvailable();
    }

    /**
     * シリーズライブラリ機能が有効か (featureFlags.seriesLibrary)。無効な場合は表示切替自体を出さない
     */
    get isEnabledSeriesLibrary(): boolean {
        return isFeatureEnabled(this.serverConfigModel.getConfig(), 'seriesLibrary');
    }

    get selectedTitle(): string {
        const info = this.recordedState.getSelectedCnt();

        return `${info.cnt} 件選択 (${Util.getFileSizeStr(info.size)})`;
    }

    get isToruSort(): boolean {
        return this.$route.query.sortBy === 'toruCount';
    }

    /** 録画時点のトル数順と通常の録画日時順を切り替える。 */
    public toggleToruSort(): void {
        if (this.isShowAsSeries === true) {
            return;
        }
        const query: LocationQueryRaw = { ...this.$route.query, page: '1' };
        if (this.isToruSort) delete query.sortBy;
        else query.sortBy = 'toruCount';
        void this.$router.replace({ path: this.$route.path, query });
    }

    get contentWrapStyle(): any {
        return this.isVisibilityHidden === false
            ? {}
            : {
                  opacity: 0,
                  visibility: 'hidden',
              };
    }

    public created(): void {
        this.settingValue = this.setting.getSavedValue();
        // 機能フラグが無効な場合は常に従来のフラット表示 (互換性維持)
        this.isShowAsSeries = this.isEnabledSeriesLibrary === true && this.settingValue.isShowRecordedAsSeries === true;
        if (this.isShowAsSeries === true) {
            void this.loadSeries();
        }

        // socket.io イベント
        this.socketIoModel.onUpdateState(this.onUpdateStatus);

        // 外部機器タブの有無を決める。取得に失敗しても録画一覧は従来どおり出す
        void this.loadDlnaStatus();
    }

    /**
     * DLNA の状態を取り、無効になったときは外部機器タブから戻す
     */
    private async loadDlnaStatus(): Promise<void> {
        try {
            await this.dlnaBrowseState.fetchStatus();
        } catch (err) {
            console.error(err);
        }
        if (this.sourceMode === 'dlna' && this.isDlnaVisible === false) {
            this.sourceMode = 'local';
        }
    }

    /**
     * サーバから状態更新が通知されたときの処理。
     *
     * **クラスフィールドのコールバックにしてはいけない**。
     * その中の this は Vue インスタンスではないため、`this.recordedState` が
     * リアクティブでない素のインスタンスになり、取り直したデータが画面へ反映されない
     * (データは新しいのに画面が古いまま = 再読み込みするまで消えない、という症状になる)
     */
    public async onUpdateStatus(): Promise<void> {
        await this.requestListRefresh();
    }

    /**
     * 一覧の取り直しを要求する。ルート変更による初回の読込中は、その応答を追い越さず待ち行列に入れ、
     * 読込完了後に一度だけ取り直す (追い越すと読込の結果が捨てられ、取り直しが失敗した時点で一覧が空のまま残るため)
     */
    private async requestListRefresh(): Promise<void> {
        if (this.isListLoading === true) {
            this.isRefreshQueued = true;

            return;
        }

        await this.refreshList();
    }

    /**
     * 一覧を取り直す。失敗しても表示中の一覧は消さず、例外も外へ出さない
     */
    private async refreshList(): Promise<void> {
        const seq = this.listRequestSeq;
        try {
            await this.recordedState.fetchData(this.createFetchDataOption());
        } catch (err) {
            console.error(err);
            // 取得中にルート変更や破棄があった場合は、新しい画面の状態に任せて通知しない
            if (seq === this.listRequestSeq) {
                this.snackbarState.open({
                    color: 'error',
                    text: '録画データ取得に失敗',
                });
            }
        }
    }

    /**
     * シリーズ表示 ⇔ フラット表示を切り替える
     */
    public toggleSeriesView(): void {
        this.isShowAsSeries = !this.isShowAsSeries;

        // 選択状態を次回以降の初期表示に反映する
        this.setting.tmp = { ...this.setting.getSavedValue(), isShowRecordedAsSeries: this.isShowAsSeries };
        this.setting.save();
        this.settingValue = this.setting.getSavedValue();

        if (this.isShowAsSeries === true) {
            void this.loadSeries();
        }
    }

    /**
     * シリーズ一覧を取得する。後から発行した取得があれば、この応答は画面へ反映しない
     * (ページを続けて切り替えたとき、古いページが新しいページを上書きしないため)
     */
    public async loadSeries(): Promise<void> {
        const seq = ++this.seriesRequestSeq;
        this.seriesLoading = true;
        try {
            const x = await this.seriesApi.list({ keyword: this.seriesKeyword, offset: this.seriesOffset, limit: this.seriesLimit });
            if (seq !== this.seriesRequestSeq) return;
            this.seriesItems = x.items;
            this.seriesTotal = x.total;
        } catch (err) {
            console.error(err);
            if (seq === this.seriesRequestSeq) {
                this.snackbarState.open({ color: 'error', text: 'シリーズ一覧の取得に失敗しました' });
            }
        } finally {
            // 読込中は最新の取得が完了するまで保つ
            if (seq === this.seriesRequestSeq) {
                this.seriesLoading = false;
            }
        }
    }

    /**
     * シリーズ表示のページャ現在ページ (1 始まり)
     */
    get seriesPage(): number {
        return Math.floor(this.seriesOffset / this.seriesLimit) + 1;
    }
    set seriesPage(value: number) {
        this.seriesOffset = Math.max(0, (value - 1) * this.seriesLimit);
    }

    get seriesTotalPages(): number {
        return this.seriesTotal === 0 ? 1 : Math.ceil(this.seriesTotal / this.seriesLimit);
    }

    /**
     * キーワード検索し直すときは 1 ページ目へ戻す
     */
    public searchSeries(): void {
        this.seriesOffset = 0;
        void this.loadSeries();
    }

    public beforeUnmount(): void {
        // socket.io イベント
        this.socketIoModel.offUpdateState(this.onUpdateStatus);

        // 破棄後に届いた応答で、表示解除・スクロール通知・通知・読込中表示を触らないよう世代を進める
        this.listRequestSeq++;
        this.seriesRequestSeq++;
        this.isListLoading = false;
        this.isRefreshQueued = false;
        // 一覧の状態は RecordedState (singleton) が保持する。次回表示は route watcher が取り直すので、ここで空にしても再利用に支障はない
        this.recordedState.clearData();
    }

    public handleBeforeRouteUpdate(to: Route, from: Route, next: () => void): void {
        this.isVisibilityHidden = true;

        this.$nextTick(() => {
            next();
        });
    }

    public gotoDetail(recordedId: apid.RecordedId): void {
        Util.move(this.$router, { path: `/recorded/detail/${recordedId.toString(10)}` });
    }

    public playOffline(video: OfflineVideoRecord): void {
        void Util.move(this.$router, { path: `/offline-videos/${encodeURIComponent(getOfflineVideoKey(video))}/watch`, query: { from: 'recorded' } });
    }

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

    public onEdit(): void {
        this.isEditMode = true;
    }

    public onFinishEdit(): void {
        this.recordedState.clearSelect();
    }

    public onSelectAll(): void {
        this.recordedState.selectAll();
    }

    public selectItem(recordedId: apid.RecordedId): void {
        this.recordedState.select(recordedId);
    }

    public onMultiplueDeletion(): void {
        this.isOpenMultiplueDeletionDialog = true;
    }

    public async onExecuteMultiplueDeletion(option: MultipleDeletionOption): Promise<void> {
        this.isOpenMultiplueDeletionDialog = false;
        this.isEditMode = false;
        try {
            await this.recordedState.multiplueDeletion(option);
            this.snackbarState.open({
                color: 'success',
                text: '選択した番組を削除しました。',
            });
        } catch (err) {
            this.snackbarState.open({
                color: 'error',
                text: '一部番組の削除に失敗しました。',
            });
        }
    }

    /**
     * 複数選択エンコードのダイアログを開く
     */
    public onMultipleEncode(): void {
        if (this.recordedState.getSelectedCnt().cnt === 0) {
            this.snackbarState.open({
                color: 'error',
                text: '番組が選択されていません。',
            });

            return;
        }

        this.isOpenMultipleEncodeDialog = true;
    }

    /**
     * 選択した番組をまとめてエンコードキューへ追加する
     * @param option: MultipleEncodeOption
     */
    public async onExecuteMultipleEncode(option: MultipleEncodeOption): Promise<void> {
        this.isOpenMultipleEncodeDialog = false;
        this.isEditMode = false;

        try {
            const result = await this.recordedState.multipleEncode(option);

            if (result.errorCnt > 0) {
                this.snackbarState.open({
                    color: 'error',
                    text: `${result.successCnt} 件を追加しましたが ${result.errorCnt} 件の追加に失敗しました。`,
                });
            } else if (result.skippedCnt > 0) {
                this.snackbarState.open({
                    color: 'info',
                    text: `${result.successCnt} 件をエンコードに追加しました (対象ファイルが無い ${result.skippedCnt} 件は除外)。`,
                });
            } else {
                this.snackbarState.open({
                    color: 'success',
                    text: `${result.successCnt} 件をエンコードに追加しました。`,
                });
            }
        } catch (err) {
            console.error(err);
            this.snackbarState.open({
                color: 'error',
                text: 'エンコード追加に失敗しました。',
            });
        }
    }

    public onCleanup(): void {
        this.isOpenCleanupDialog = true;
    }

    public onImport(): void {
        this.isOpenImportDialog = true;
    }

    /**
     * タイトルの表示方法が変わったので一覧を取得し直す
     * (表示名は RecordedUtil が設定を見て組み立てるため、再取得すれば反映される)
     */
    public async onChangedTitleDisplay(): Promise<void> {
        await this.requestListRefresh();
    }

    /**
     * ルートが変わったら一覧を取り直す。
     * 後から別のルート変更があった場合、古い取得の失敗通知・表示解除・スクロール通知は行わず、最新の取得に任せる
     */
    @Watch('$route', { immediate: true, deep: true })
    public onUrlChange(): void {
        const seq = ++this.listRequestSeq;
        this.isListLoading = true;
        this.recordedState.clearData();
        this.$nextTick(async () => {
            if (seq !== this.listRequestSeq) return;

            try {
                await this.recordedState.fetchData(this.createFetchDataOption());
            } catch (err) {
                console.error(err);
                if (seq === this.listRequestSeq) {
                    this.snackbarState.open({
                        color: 'error',
                        text: '録画データ取得に失敗',
                    });
                }
            }

            if (seq !== this.listRequestSeq) return;

            this.isListLoading = false;
            this.isVisibilityHidden = false;

            // データ取得完了を通知
            await this.scrollState.emitDoneGetData();

            // 通知の完了中に別のルート変更が始まった場合、待ち行列は新しい読込に任せる
            if (seq !== this.listRequestSeq) return;

            // 読込中に届いた socket 更新を一度だけ反映する
            if (this.isRefreshQueued === true) {
                this.isRefreshQueued = false;
                void this.refreshList();
            }
        });
    }

    /**
     * 録画データ取得時のオプションを生成する
     * @return GetReserveOption
     */
    private createFetchDataOption(): apid.GetRecordedOption {
        if (this.settingValue === null) {
            throw new Error('SettingValueIsNull');
        }

        const option: apid.GetRecordedOption = {
            isHalfWidth: this.settingValue.isHalfWidthDisplayed,
            offset: (Util.getPageNum(this.$route) - 1) * this.settingValue.recordedLength,
            limit: this.settingValue.recordedLength,
        };
        if (this.$route.query.sortBy === 'toruCount') option.sortBy = 'toruCount';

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
        if (typeof this.$route.query.tagId !== 'undefined') {
            option.tagId = parseInt(this.$route.query.tagId as string, 10);
        }
        if (typeof this.$route.query.unwatched !== 'undefined') {
            option.unwatched = (this.$route.query.unwatched as any) === true || this.$route.query.unwatched === 'true';
        }
        if (typeof this.$route.query.weekdays !== 'undefined') {
            const weekdays = parseInt(this.$route.query.weekdays as string, 10);
            if (isNaN(weekdays) === false && weekdays > 0) option.weekdays = weekdays & 127;
        }

        return option;
    }
}

export default Object.assign(toNative(Recorded), {
    beforeRouteUpdate(this: Recorded, to: Route, from: Route, next: () => void): void {
            this.handleBeforeRouteUpdate(to, from, next);
        },
});
</script>
