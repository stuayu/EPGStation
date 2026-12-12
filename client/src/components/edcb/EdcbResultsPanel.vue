<template>
    <v-card v-if="visible === true" variant="outlined" class="mb-4 edcb-results-panel" data-testid="edcb-results">
        <v-card-title class="text-subtitle-1 d-flex flex-wrap align-center ga-2">
            <span>EDCB の録画結果</span>
            <v-chip v-if="data !== null" size="small" variant="flat" color="error" :disabled="data.errorCount === 0" v-on:click="setFilter('error')">失敗 {{ formatCount(data.errorCount) }}</v-chip>
            <v-chip v-if="data !== null" size="small" variant="flat" color="warning" :disabled="data.warnCount === 0" v-on:click="setFilter('problem')">注意 {{ formatCount(data.warnCount) }}</v-chip>
            <v-chip v-if="data !== null" size="small" variant="tonal">全 {{ formatCount(data.allCount) }} 件</v-chip>
        </v-card-title>
        <v-card-text>
            <div class="text-body-2 text-medium-emphasis mb-3">
                EDCB が録画した結果です (読み取り専用)。チューナー不足・録画開始の失敗・一部のみ録画などの理由と、ドロップ・スクランブルを確認できます。
            </div>
            <v-btn-toggle v-model="filter" mandatory density="compact" variant="outlined" divided class="mb-3" aria-label="絞り込み" v-on:update:model-value="onFilterChange">
                <v-btn v-for="item in filters" :key="item.value" :value="item.value" size="small">{{ item.label }}</v-btn>
            </v-btn-toggle>

            <v-progress-linear v-if="loading === true" indeterminate class="mb-2"></v-progress-linear>
            <v-alert v-if="errorMessage !== ''" type="warning" density="compact" variant="tonal" class="mb-2">{{ errorMessage }}</v-alert>

            <div v-if="data !== null && data.results.length === 0 && loading === false" class="text-body-2 text-medium-emphasis">該当する録画結果はありません</div>
            <ul v-if="data !== null" class="result-list">
                <li v-for="item in data.results" :key="item.id" class="result-item" :class="`level-${item.level}`">
                    <button type="button" class="result-button" :aria-label="`${item.title} の詳細を開く`" v-on:click="openDetail(item)">
                        <div class="d-flex flex-wrap align-center ga-2">
                            <v-chip size="x-small" variant="flat" :color="chipColor(item.level)" class="flex-shrink-0">{{ item.statusLabel }}</v-chip>
                            <v-chip v-if="item.protect === true" size="x-small" variant="outlined" class="flex-shrink-0" prepend-icon="mdi-lock-outline">保護</v-chip>
                            <span class="result-title">{{ item.title }}</span>
                        </div>
                        <div class="text-caption text-medium-emphasis mt-1">
                            {{ formatStartAt(item.startAt) }} ・ {{ formatDuration(item.endAt - item.startAt) }} ・ {{ item.stationName }}
                        </div>
                        <div class="text-caption" :class="item.level === 'info' ? 'text-medium-emphasis' : `text-${item.level === 'error' ? 'error' : 'warning'}`">
                            {{ item.comment }}
                        </div>
                        <div class="text-caption" :class="item.drops > 0 || item.scrambles > 0 ? 'text-warning' : 'text-medium-emphasis'">{{ quality(item) }}</div>
                    </button>
                </li>
            </ul>
            <v-pagination v-if="data !== null && pages > 1" v-model="page" :length="pages" :total-visible="5" density="comfortable" class="mt-2" v-on:update:model-value="load"></v-pagination>
        </v-card-text>

        <!-- 詳細: ドロップ・スクランブル・信号レベルのログ (EDCB の errInfo) と番組情報 -->
        <v-dialog v-model="isDetailOpen" max-width="720" scrollable>
            <v-card>
                <v-card-title class="text-subtitle-1">{{ detailTarget?.title }}</v-card-title>
                <v-card-text>
                    <div v-if="detailTarget !== null" class="text-body-2 mb-2">
                        <v-chip size="x-small" variant="flat" :color="chipColor(detailTarget.level)" class="mr-2">{{ detailTarget.statusLabel }}</v-chip>
                        {{ detailTarget.comment }}
                    </div>
                    <v-progress-linear v-if="detailLoading === true" indeterminate></v-progress-linear>
                    <v-alert v-if="detailError !== ''" type="warning" density="compact" variant="tonal" class="mb-2">{{ detailError }}</v-alert>
                    <template v-if="detail !== null">
                        <div class="text-caption text-medium-emphasis mb-1">ファイル: {{ detail.fileName }}</div>
                        <div class="text-subtitle-2 mt-2">録画中のログ</div>
                        <EdcbRecLogView :text="detail.errInfo"></EdcbRecLogView>
                        <v-expansion-panels v-if="detail.errInfo !== ''" variant="accordion" class="mt-2">
                            <v-expansion-panel title="ログの原文">
                                <v-expansion-panel-text>
                                    <pre class="detail-pre">{{ detail.errInfo }}</pre>
                                </v-expansion-panel-text>
                            </v-expansion-panel>
                        </v-expansion-panels>
                        <div v-if="detail.programInfo !== ''" class="text-subtitle-2 mt-2">番組情報</div>
                        <pre v-if="detail.programInfo !== ''" class="detail-pre">{{ detail.programInfo }}</pre>
                    </template>
                </v-card-text>
                <v-card-actions class="flex-wrap">
                    <div v-if="detailTarget !== null && detailTarget.protect === true" class="text-caption text-medium-emphasis">保護されているため削除できません</div>
                    <v-spacer></v-spacer>
                    <v-btn variant="text" :disabled="busy === true || detailTarget === null" v-on:click="onToggleProtect">
                        {{ detailTarget !== null && detailTarget.protect === true ? '保護を外す' : '保護する' }}
                    </v-btn>
                    <v-btn
                        variant="text"
                        color="error"
                        :disabled="busy === true || detailTarget === null || detailTarget.protect === true"
                        aria-label="録画結果を一覧から削除"
                        v-on:click="isDeleteOpen = true"
                    >
                        一覧から削除
                    </v-btn>
                    <v-btn variant="text" :disabled="busy === true" v-on:click="isDetailOpen = false">閉じる</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>

        <!-- 削除の確認 (EDCB の一覧から外すだけで、録画ファイルは削除しない) -->
        <v-dialog v-model="isDeleteOpen" max-width="440">
            <v-card>
                <v-card-title class="text-subtitle-1">録画結果を一覧から削除しますか?</v-card-title>
                <v-card-text>
                    <div v-if="detailTarget !== null">{{ detailTarget.title }}</div>
                    <div v-if="detailTarget !== null" class="text-caption text-medium-emphasis">{{ formatStartAt(detailTarget.startAt) }}</div>
                    <div class="text-body-2 text-medium-emphasis mt-2">EDCB の録画結果の一覧から外します。録画ファイルは削除されません。この操作は取り消せません。</div>
                </v-card-text>
                <v-card-actions>
                    <v-spacer></v-spacer>
                    <v-btn variant="text" :disabled="busy === true" v-on:click="isDeleteOpen = false">キャンセル</v-btn>
                    <v-btn color="error" variant="text" :loading="busy === true" :disabled="busy === true" v-on:click="onDelete">削除</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </v-card>
</template>

<script lang="ts">
import EdcbRecLogView from '@/components/edcb/EdcbRecLogView.vue';
import container from '@/model/ModelContainer';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { isOfflineStartup } from '@/util/OfflineStartup';
import {
    describeEdcbControlError,
    describeEdcbRecResultColor,
    describeEdcbRecResultQuality,
    EDCB_RESULT_FILTERS,
    EDCB_RESULT_PAGE_SIZE,
    EdcbResultFilter,
    formatEdcbCount,
    formatEdcbDuration,
    formatEdcbStartAt,
    resolveEdcbResultPages,
    shouldShowEdcbInfoPanels,
} from '@/util/EdcbViewUtil';
import { Component, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

/**
 * EDCB の録画結果の欄 (EDCB 連携ページ)。EDCB の録画済み情報を新しい順に出し、状態 (正常・注意・失敗)、
 * EDCB のコメント、ドロップ・スクランブルを見せる。行を開くと録画中のログ (信号レベルなど) と番組情報を出す。
 * edcb.allowControl が true のときだけ出す。取得に失敗したら欄を出さない (ページを壊さない)
 */
@Component({ components: { EdcbRecLogView } })
class EdcbResultsPanel extends Vue {
    private apiModel: IEdcbApiModel = container.get<IEdcbApiModel>('IEdcbApiModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public visible: boolean = false;
    public data: apid.EdcbRecResults | null = null;
    public filter: EdcbResultFilter = 'all';
    public page: number = 1;
    public loading: boolean = false;
    public errorMessage: string = '';
    public readonly filters = EDCB_RESULT_FILTERS;

    public isDetailOpen: boolean = false;
    public detailTarget: apid.EdcbRecResultItem | null = null;
    public detail: apid.EdcbRecResultDetail | null = null;
    public detailLoading: boolean = false;
    public detailError: string = '';
    public isDeleteOpen: boolean = false;
    public busy: boolean = false;

    private generation: number = 0;

    get pages(): number {
        return resolveEdcbResultPages(this.data?.total ?? 0);
    }

    public chipColor(level: apid.EdcbRecResultItem['level']): string {
        return describeEdcbRecResultColor(level);
    }

    public formatCount(value: number): string {
        return formatEdcbCount(value);
    }

    public formatDuration(millis: number): string {
        return formatEdcbDuration(millis);
    }

    public formatStartAt(millis: number): string {
        return formatEdcbStartAt(millis);
    }

    public quality(item: apid.EdcbRecResultItem): string {
        return describeEdcbRecResultQuality(item);
    }

    public async mounted(): Promise<void> {
        if (isOfflineStartup() === true) return;
        try {
            if (shouldShowEdcbInfoPanels(await this.apiModel.getStatus()) === false) return;
        } catch (err) {
            console.error(err);

            return;
        }
        await this.load();
        // 最初の取得に失敗したら欄を出さない (data が null のまま)
        this.visible = this.data !== null;
    }

    public setFilter(filter: EdcbResultFilter): void {
        this.filter = filter;
        this.onFilterChange();
    }

    public onFilterChange(): void {
        this.page = 1;
        void this.load();
    }

    /**
     * 録画結果を取り直す。古い応答で表示を上書きしないよう世代番号を持つ
     */
    public async load(): Promise<void> {
        const generation = ++this.generation;
        this.loading = true;
        this.errorMessage = '';
        try {
            const data = await this.apiModel.getControlResults({
                filter: this.filter,
                limit: EDCB_RESULT_PAGE_SIZE,
                offset: (this.page - 1) * EDCB_RESULT_PAGE_SIZE,
            });
            if (generation !== this.generation) return;
            this.data = data;
        } catch (err) {
            if (generation !== this.generation) return;
            console.error(err);
            this.errorMessage = describeEdcbControlError(err).message;
        } finally {
            if (generation === this.generation) this.loading = false;
        }
    }

    /**
     * 保護の切替 (保護すると EDCB は削除を受け付けない)。成功したら詳細と一覧の該当行を更新する
     */
    public async onToggleProtect(): Promise<void> {
        const target = this.detailTarget;
        if (target === null || this.busy === true) return;
        this.busy = true;
        try {
            await this.apiModel.chgControlResult(target.id, { protect: target.protect === false });
            this.detailTarget = { ...target, protect: target.protect === false };
            if (this.detail !== null) this.detail = { ...this.detail, protect: target.protect === false };
            if (this.data !== null) {
                this.data = { ...this.data, results: this.data.results.map(item => (item.id === target.id ? { ...item, protect: target.protect === false } : item)) };
            }
            this.snackbarState.open({ text: target.protect === true ? '保護を外しました' : '保護しました' });
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: describeEdcbControlError(err).message });
        } finally {
            this.busy = false;
        }
    }

    /**
     * 録画結果を EDCB の一覧から外す (録画ファイルは消えない)。404 はすでに無いものとして読み直す
     */
    public async onDelete(): Promise<void> {
        const target = this.detailTarget;
        if (target === null || this.busy === true) return;
        this.busy = true;
        try {
            await this.apiModel.delControlResult(target.id);
            this.isDeleteOpen = false;
            this.isDetailOpen = false;
            this.snackbarState.open({ text: '録画結果を一覧から削除しました' });
            await this.load();
        } catch (err) {
            console.error(err);
            const view = describeEdcbControlError(err);
            const text = view.kind === 'notFound' ? 'すでに削除されています' : view.kind === 'conflict' ? '保護されているため削除できません' : view.message;
            this.snackbarState.open({ color: 'error', text });
            if (view.kind === 'notFound') {
                this.isDeleteOpen = false;
                this.isDetailOpen = false;
                await this.load();
            }
        } finally {
            this.busy = false;
        }
    }

    /**
     * 行の詳細 (録画中のログと番組情報) を開く。取得に失敗しても概要は見せる
     * @param item: apid.EdcbRecResultItem
     */
    public async openDetail(item: apid.EdcbRecResultItem): Promise<void> {
        this.detailTarget = item;
        this.detail = null;
        this.detailError = '';
        this.detailLoading = true;
        this.isDetailOpen = true;
        try {
            const detail = await this.apiModel.getControlResult(item.id);
            if (this.detailTarget?.id === item.id) this.detail = detail;
        } catch (err) {
            console.error(err);
            this.detailError = describeEdcbControlError(err).message;
        } finally {
            this.detailLoading = false;
        }
    }
}

export default toNative(EdcbResultsPanel);
</script>

<style lang="sass" scoped>
.result-list
    list-style: none
    padding: 0
    margin: 0

.result-item
    border-top: 1px solid rgba(128, 128, 128, 0.2)

    &.level-error
        border-left: 3px solid rgb(var(--v-theme-error))
        padding-left: 6px

    &.level-warn
        border-left: 3px solid rgb(var(--v-theme-warning))
        padding-left: 6px

.result-button
    display: block
    width: 100%
    text-align: left
    padding: 8px 4px
    background: none
    border: 0
    color: inherit
    cursor: pointer

.result-title
    min-width: 0
    overflow-wrap: anywhere
    font-size: 0.9rem

.detail-pre
    white-space: pre-wrap
    word-break: break-all
    font-size: 0.75rem
    max-height: 280px
    overflow: auto
    padding: 8px
    border-radius: 4px
    background: rgba(128, 128, 128, 0.12)
</style>
