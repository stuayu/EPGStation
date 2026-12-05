<template>
    <v-container class="import-watch" data-testid="import-watch">
        <v-card variant="outlined" class="mb-4">
            <v-card-text>
                <div class="d-flex flex-wrap align-center ga-2 mb-2">
                    <v-chip :color="status?.enabled === true ? 'success' : 'grey'" size="small" variant="flat">
                        {{ status === null ? '読み込み中' : status.enabled ? '自動監視: 有効' : '自動監視: 無効' }}
                    </v-chip>
                    <span class="text-body-2" data-testid="import-watch-summary">{{ summary }}</span>
                    <v-spacer></v-spacer>
                    <v-btn size="small" variant="outlined" prepend-icon="mdi-cog" data-testid="import-watch-open-settings" :disabled="status === null" @click="isOpenSettings = true">監視設定</v-btn>
                    <v-btn
                        size="small"
                        color="primary"
                        variant="flat"
                        prepend-icon="mdi-refresh"
                        data-testid="import-watch-scan"
                        :loading="isScanning === true"
                        :disabled="status === null || status.dirs.length === 0"
                        @click="scanNow"
                    >
                        今すぐ再走査
                    </v-btn>
                </div>
                <div v-if="status !== null && status.enabled === true && status.nextScanAt !== null" class="text-caption text-medium-emphasis mb-2">次の定期走査: {{ nextScanText }}</div>

                <v-alert v-if="status !== null && status.dirs.length === 0" type="info" variant="tonal" density="compact" data-testid="import-watch-empty">
                    取り込みフォルダーが設定されていません。「監視設定」からフォルダーを追加してください。
                </v-alert>
                <div v-for="dir in dirViews" :key="dir.name" class="import-watch-dir mb-2" :data-dir="dir.name">
                    <div class="d-flex flex-wrap align-center ga-2">
                        <span class="font-weight-medium">{{ dir.name }}</span>
                        <span class="text-caption text-medium-emphasis import-watch-path">{{ dir.path }}</span>
                    </div>
                    <div class="d-flex flex-wrap ga-1 mt-1">
                        <v-chip v-for="chip in dir.chips" :key="chip.text" :color="chip.color" size="x-small" variant="tonal">{{ chip.text }}</v-chip>
                    </div>
                </div>
                <div v-if="status !== null && status.dirs.length > 0" class="text-caption text-medium-emphasis mt-2">
                    ファイルが無くなったとき: {{ status.onMissing === 'delete' ? `${graceText}後に登録を削除` : '印を付けて残す' }} /
                    フォルダーを設定から外したとき: {{ status.onDirRemoved === 'delete' ? `${graceText}後に登録を削除` : '印を付けて残す' }}
                </div>
            </v-card-text>
        </v-card>

        <div class="d-flex flex-wrap align-center ga-2 mb-2">
            <v-select v-model="statusFilter" :items="statusItems" label="状態" density="compact" hide-details style="max-width: 200px" data-testid="import-watch-filter-status"></v-select>
            <v-select v-if="dirItems.length > 1" v-model="dirFilter" :items="dirItems" label="フォルダー" density="compact" hide-details clearable style="max-width: 200px"></v-select>
            <v-text-field v-model="keyword" label="検索" density="compact" hide-details clearable prepend-inner-icon="mdi-magnify" style="max-width: 260px"></v-text-field>
            <v-spacer></v-spacer>
            <span class="text-caption text-medium-emphasis" data-testid="import-watch-counts">{{ countsText }}</span>
        </div>

        <v-list lines="two" density="compact" class="import-watch-list">
            <v-list-item v-for="item in items" :key="item.videoFileId" :to="`/recorded/detail/${item.recordedId}`" :data-testid="`import-item-${item.videoFileId}`">
                <v-list-item-title class="import-watch-title">{{ item.recordedName ?? item.name }}</v-list-item-title>
                <v-list-item-subtitle class="import-watch-path">{{ item.dirName }} / {{ item.filePath }}</v-list-item-subtitle>
                <template v-slot:append>
                    <v-chip v-if="item.status !== null" :color="view(item.status).color" size="x-small" variant="flat" :title="view(item.status).description">{{ view(item.status).label }}</v-chip>
                    <span v-else class="text-caption text-medium-emphasis">{{ formatSize(item.size) }}</span>
                </template>
            </v-list-item>
        </v-list>
        <v-alert v-if="isLoading === false && items.length === 0" type="info" variant="tonal" density="compact" class="mt-2" data-testid="import-watch-no-items">表示できる取り込み済みの録画はありません。</v-alert>
        <div v-if="total > limit" class="mt-3">
            <v-pagination v-model="page" :length="Math.ceil(total / limit)" density="comfortable" :total-visible="5"></v-pagination>
        </div>

        <ImportWatchSettingsDialog v-model="isOpenSettings" :status="status" @saved="reloadAll"></ImportWatchSettingsDialog>
    </v-container>
</template>

<script lang="ts">
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../../api';
import ImportWatchSettingsDialog from '@/components/recorded/import/ImportWatchSettingsDialog.vue';
import container from '@/model/ModelContainer';
import IRecordedApiModel from '@/model/api/recorded/IRecordedApiModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import {
    describeImportDir,
    describeImportStatus,
    formatDurationSec,
    formatRelativeTime,
    IMPORT_STATUS_FILTER_ITEMS,
    summarizeLastScan,
} from '@/util/ImportWatchUtil';
import type { ImportDirChip, ImportStatusView } from '@/util/ImportWatchUtil';

/** 状況を取り直す間隔 (ミリ秒) */
const REFRESH_INTERVAL_MS = 5000;

interface DirView {
    name: string;
    path: string;
    chips: ImportDirChip[];
}

/**
 * 録画済み画面の「取り込み」タブ。取り込みフォルダーの監視の状況と、取り込み済みの外部ファイルを管理する。
 * 監視の設定・フォルダーの追加と削除は「監視設定」から行う。
 */
@Component({ components: { ImportWatchSettingsDialog } })
class RecordedImportWatch extends Vue {
    public status: apid.ImportWatchStatus | null = null;
    public items: apid.ImportedItem[] = [];
    public total = 0;
    public counts: apid.ImportedItems['counts'] = { all: 0, ok: 0, missing: 0, detached: 0 };
    public isLoading = false;
    public isScanning = false;
    public isOpenSettings = false;
    public statusFilter: 'all' | 'ok' | 'missing' | 'detached' = 'all';
    public dirFilter: string | null = null;
    public keyword: string | null = '';
    public page = 1;
    public readonly limit = 50;
    public readonly statusItems = IMPORT_STATUS_FILTER_ITEMS;
    public now = Date.now();

    private api: IRecordedApiModel = container.get<IRecordedApiModel>('IRecordedApiModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private timer: ReturnType<typeof setInterval> | null = null;
    private searchTimer: ReturnType<typeof setTimeout> | null = null;
    private requestSequence = 0;

    get summary(): string {
        return this.status === null ? '' : summarizeLastScan(this.status, this.now);
    }
    get nextScanText(): string {
        return formatRelativeTime(this.status?.nextScanAt ?? null, this.now);
    }
    get graceText(): string {
        return formatDurationSec(this.status?.missingGraceSec ?? 0);
    }
    get dirViews(): DirView[] {
        const realtime = this.status?.realtime === true;

        return (this.status?.dirs ?? []).map(dir => ({ name: dir.name, path: dir.path, chips: describeImportDir(dir, realtime) }));
    }
    get dirItems(): string[] {
        return (this.status?.dirs ?? []).map(dir => dir.name);
    }
    get countsText(): string {
        const c = this.counts;

        return `全 ${c.all} 件 (正常 ${c.ok} / ファイルなし ${c.missing} / 設定から外れた ${c.detached})`;
    }

    public async created(): Promise<void> {
        await this.reloadAll();
        this.timer = setInterval(() => {
            this.now = Date.now();
            void this.loadStatus();
        }, REFRESH_INTERVAL_MS);
    }

    public beforeUnmount(): void {
        if (this.timer !== null) clearInterval(this.timer);
        this.timer = null;
        if (this.searchTimer !== null) clearTimeout(this.searchTimer);
    }

    @Watch('statusFilter')
    @Watch('dirFilter')
    public onFilterChanged(): void {
        this.page = 1;
        void this.loadItems();
    }

    @Watch('keyword')
    public onKeywordChanged(): void {
        if (this.searchTimer !== null) clearTimeout(this.searchTimer);
        this.searchTimer = setTimeout(() => {
            this.page = 1;
            void this.loadItems();
        }, 400);
    }

    @Watch('page')
    public onPageChanged(): void {
        void this.loadItems();
    }

    public view(status: 'missing' | 'detached' | null): ImportStatusView {
        return describeImportStatus(status);
    }

    public formatSize(bytes: number): string {
        if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(1)} GB`;

        return `${Math.round(bytes / 1048576)} MB`;
    }

    public async reloadAll(): Promise<void> {
        await Promise.all([this.loadStatus(), this.loadItems()]);
    }

    private async loadStatus(): Promise<void> {
        try {
            const before = this.status?.lastScanFinishedAt ?? null;
            this.status = await this.api.getImportWatchStatus();
            this.now = Date.now();
            // 走査が終わったら、一覧も取り直す
            if (before !== this.status.lastScanFinishedAt && before !== null) void this.loadItems();
        } catch (err) {
            console.error(err);
        }
    }

    private async loadItems(): Promise<void> {
        const sequence = ++this.requestSequence;
        this.isLoading = true;
        try {
            const result = await this.api.getImportedItems({
                status: this.statusFilter,
                dirName: this.dirFilter ?? undefined,
                keyword: (this.keyword ?? '').trim() === '' ? undefined : (this.keyword ?? '').trim(),
                limit: this.limit,
                offset: (this.page - 1) * this.limit,
            });
            // 古い要求の結果で、新しい絞り込みの表示を上書きしない
            if (sequence !== this.requestSequence) return;
            this.items = result.items;
            this.total = result.total;
            this.counts = result.counts;
        } catch (err) {
            console.error(err);
            if (sequence === this.requestSequence) this.snackbarState.open({ color: 'error', text: '取り込み済みの一覧を取得できませんでした' });
        } finally {
            if (sequence === this.requestSequence) this.isLoading = false;
        }
    }

    public async scanNow(): Promise<void> {
        this.isScanning = true;
        try {
            const result = await this.api.scanImportWatch();
            this.snackbarState.open({ color: result.started ? 'success' : 'info', text: result.started ? '再走査を始めました' : 'すでに走査中です', timeout: 3000 });
            await this.loadStatus();
        } catch (err: any) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: err?.response?.status === 400 ? '取り込みフォルダーが設定されていません' : '再走査を始められませんでした' });
        } finally {
            this.isScanning = false;
        }
    }
}

export default toNative(RecordedImportWatch);
</script>

<style scoped>
.import-watch-path {
    word-break: break-all;
}
.import-watch-title {
    white-space: normal;
}
</style>
