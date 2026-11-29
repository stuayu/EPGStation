<template>
    <v-main>
        <TitleBar title="転送管理">
            <template v-slot:menu>
                <v-btn icon variant="text" aria-label="再読込" :disabled="loading" v-on:click="onRefresh">
                    <v-icon>mdi-refresh</v-icon>
                </v-btn>
            </template>
        </TitleBar>
        <v-container class="app-content">
            <v-alert v-if="authChecked === true && authDenied === true" type="warning" class="mb-3">
                転送管理はシステム管理者だけが利用できます。
            </v-alert>
            <v-progress-linear v-else-if="authChecked === false || viewMode === 'loading'" indeterminate></v-progress-linear>
            <DlnaDisabledGuide v-else-if="viewMode === 'disabled'"></DlnaDisabledGuide>
            <template v-else>
                <v-alert v-if="viewMode === 'error'" type="error" class="mb-3">DLNA の状態を取得できませんでした。</v-alert>
                <v-alert v-if="loadError !== null" type="error" density="compact" class="mb-3">{{ loadError }}</v-alert>

                <v-alert type="info" density="compact" variant="tonal" class="mb-3">
                    <div>機器から録画を取り込む転送を一覧します。転送の開始は「外部機器」の一覧から行います。</div>
                    <div>EPGStation → 機器への送信: {{ capability.source.reason }}</div>
                    <div v-if="capability.sink.reason !== null">保護録画の受信: {{ capability.sink.reason }}</div>
                </v-alert>

                <div class="d-flex flex-wrap align-center ga-2 mb-2">
                    <v-select
                        v-model="stateFilter"
                        :items="filterItems"
                        item-title="title"
                        item-value="value"
                        label="状態"
                        density="compact"
                        variant="outlined"
                        hide-details
                        class="filter-field"
                    ></v-select>
                    <span class="text-caption text-medium-emphasis">{{ jobs.length }} / {{ total }} 件</span>
                </div>

                <v-progress-linear v-if="loading" indeterminate class="mb-2"></v-progress-linear>
                <v-alert v-if="jobs.length === 0 && loading === false" type="info" class="mb-3">転送ジョブはありません</v-alert>
                <TransferJobList v-else :jobs="jobs" :devices="devices" v-on:select="openDetail"></TransferJobList>

                <v-btn v-if="hasMore === true" block variant="outlined" class="mb-4" :loading="loadingMore" v-on:click="onLoadMore">
                    続きを読み込む ({{ jobs.length }} / {{ total }})
                </v-btn>

                <TransferReceivePanel></TransferReceivePanel>
            </template>
        </v-container>
        <TransferJobDetailDialog
            v-model:isOpen="isDetailOpen"
            :job-id="detailJobId"
            v-on:changed="onDetailChanged"
        ></TransferJobDetailDialog>
    </v-main>
</template>

<script lang="ts">
import DlnaDisabledGuide from '@/components/dlna/DlnaDisabledGuide.vue';
import TransferJobDetailDialog from '@/components/transfer/TransferJobDetailDialog.vue';
import TransferJobList from '@/components/transfer/TransferJobList.vue';
import TransferReceivePanel from '@/components/transfer/TransferReceivePanel.vue';
import TitleBar from '@/components/titleBar/TitleBar.vue';
import container from '@/model/ModelContainer';
import IAuthApiModel from '@/model/api/auth/IAuthApiModel';
import { TransferJobView } from '@/model/api/transfer/TransferTypes';
import IDlnaBrowseState from '@/model/state/dlna/IDlnaBrowseState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import ITransferJobState from '@/model/state/transfer/ITransferJobState';
import { DlnaViewMode, DlnaCapabilityView, resolveDlnaCapabilityView } from '@/util/DlnaStatusView';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../api';

/** 状態フィルタの選択肢。値は API の state クエリ (繰り返し指定) に渡す状態の一覧。null は絞り込みなし */
const FILTER_STATES: Record<string, apid.TransferState[] | null> = {
    all: null,
    active: ['QUEUED', 'PREPARING', 'TRANSFERRING', 'VERIFYING', 'FINALIZING'],
    done: ['COMPLETED'],
    failed: ['FAILED', 'CANCELLED'],
    recovery: ['RECOVERY_REQUIRED'],
};

/** 一覧 1 回の件数 */
const PAGE_SIZE = 50;

/** 進捗が続けて来ても一覧の取り直しは 1 回にまとめる (ms) */
const REFRESH_DELAY_MS = 800;

/** 進捗通知で一覧の取り直しが要るかを見る終了状態 */
const TERMINAL_STATES: apid.TransferState[] = ['COMPLETED', 'FAILED', 'CANCELLED', 'RECOVERY_REQUIRED'];

@Component({
    components: {
        DlnaDisabledGuide,
        TitleBar,
        TransferJobDetailDialog,
        TransferJobList,
        TransferReceivePanel,
    },
})
class Transfers extends Vue {
    public dlnaBrowseState: IDlnaBrowseState = container.get<IDlnaBrowseState>('IDlnaBrowseState');
    public transferJobState: ITransferJobState = container.get<ITransferJobState>('ITransferJobState');
    private authApi: IAuthApiModel = container.get<IAuthApiModel>('IAuthApiModel');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public authChecked: boolean = false;
    public authDenied: boolean = false;
    public loading: boolean = false;
    public loadingMore: boolean = false;
    public loadError: string | null = null;

    public stateFilter: string = 'all';
    public filterItems: { title: string; value: string }[] = [
        { title: 'すべて', value: 'all' },
        { title: '進行中', value: 'active' },
        { title: '完了', value: 'done' },
        { title: '失敗・取消', value: 'failed' },
        { title: '要確認', value: 'recovery' },
    ];

    public detailJobId: number | null = null;
    public isDetailOpen: boolean = false;

    private refreshTimer: ReturnType<typeof setTimeout> | null = null;

    get viewMode(): DlnaViewMode {
        return this.dlnaBrowseState.getViewMode();
    }

    get capability(): DlnaCapabilityView {
        return resolveDlnaCapabilityView(this.dlnaBrowseState.getStatus());
    }

    get jobs(): TransferJobView[] {
        return this.transferJobState.getJobs();
    }

    get total(): number {
        return this.transferJobState.getTotal();
    }

    get hasMore(): boolean {
        return this.jobs.length < this.total;
    }

    get devices(): apid.DlnaDevice[] {
        return this.dlnaBrowseState.getDevices();
    }

    /** 状態フィルタを API の states (null は絞り込みなし) にする */
    get stateQuery(): apid.TransferState[] | null {
        return FILTER_STATES[this.stateFilter] ?? null;
    }

    public created(): void {
        // 進捗は socket.io の購読をメソッドのまま渡す (クラスフィールドのコールバックは this が Vue にならない)。
        // オフライン起動では socket.io を初期化していないため、購読できなくても画面は開く
        try {
            this.socketIoModel.onTransferProgress(this.onTransferProgress);
        } catch (err) {
            console.warn('transfers: socket.io is not initialized', err);
        }
        void this.init();
    }

    public beforeUnmount(): void {
        try {
            this.socketIoModel.offTransferProgress(this.onTransferProgress);
        } catch (err) {
            console.warn('transfers: socket.io is not initialized', err);
        }
        if (this.refreshTimer !== null) {
            clearTimeout(this.refreshTimer);
            this.refreshTimer = null;
        }
    }

    @Watch('stateFilter')
    public onFilterChange(): void {
        if (this.authDenied === false && this.viewMode === 'ready') {
            void this.loadJobs(false);
        }
    }

    public async onRefresh(): Promise<void> {
        await this.init();
    }

    public async onLoadMore(): Promise<void> {
        this.loadingMore = true;
        try {
            await this.loadJobs(true);
        } finally {
            this.loadingMore = false;
        }
    }

    public openDetail(jobId: number): void {
        this.detailJobId = jobId;
        this.isDetailOpen = true;
    }

    public onDetailChanged(): void {
        this.scheduleRefresh();
    }

    /**
     * Socket.IO の進捗を一覧へ反映する。一覧に無いジョブ・終了したジョブは取り直す
     * @param payload: apid.TransferProgressEvent
     */
    public onTransferProgress(payload: apid.TransferProgressEvent): void {
        const found = this.transferJobState.applyProgress(payload);
        if (found === false || TERMINAL_STATES.includes(payload.state) === true) {
            this.scheduleRefresh();
        }
    }

    /**
     * 状態・機器・一覧を取る。管理者でなければ API は呼ばない
     */
    private async init(): Promise<void> {
        try {
            const auth = await this.authApi.getStatus();
            this.authDenied = auth.enabled === true && (auth.user === null || auth.user.role !== 'admin');
        } catch (err) {
            console.error(err);
            this.authDenied = false;
        }
        this.authChecked = true;
        if (this.authDenied === true) {
            return;
        }

        this.loading = true;
        this.loadError = null;
        try {
            await this.dlnaBrowseState.fetchStatus();
            if (this.dlnaBrowseState.isFeatureAvailable() === true) {
                await this.dlnaBrowseState.fetchDevices();
                await this.loadJobs(false);
            }
        } catch (err) {
            console.error(err);
            this.loadError = '転送の情報を取得できませんでした';
        } finally {
            this.loading = false;
        }
    }

    /**
     * 一覧を取る (append は続きのページ)
     * @param append: boolean
     */
    private async loadJobs(append: boolean): Promise<void> {
        this.loadError = null;
        try {
            await this.transferJobState.fetchJobs(
                { states: this.stateQuery, offset: append === true ? this.jobs.length : 0, limit: PAGE_SIZE },
                append,
            );
        } catch (err) {
            console.error(err);
            this.loadError = '転送ジョブの一覧を取得できませんでした';
            this.snackbarState.open({ color: 'error', text: '転送ジョブの一覧を取得できませんでした' });
        }
    }

    /**
     * 一覧の取り直しを少し遅らせて 1 回にまとめる
     */
    private scheduleRefresh(): void {
        if (this.refreshTimer !== null) {
            clearTimeout(this.refreshTimer);
        }
        this.refreshTimer = setTimeout(() => {
            this.refreshTimer = null;
            void this.loadJobs(false);
        }, REFRESH_DELAY_MS);
    }
}

export default toNative(Transfers);
</script>

<style lang="sass" scoped>
.app-content
    max-width: 800px

.filter-field
    flex: 0 1 200px
    min-width: 140px
</style>
