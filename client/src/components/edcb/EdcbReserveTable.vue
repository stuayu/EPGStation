<template>
    <v-card variant="outlined" class="edcb-card">
        <v-table class="edcb-table">
            <template v-slot:default>
                <thead>
                    <tr>
                        <th v-if="selectable === true" class="select-col">
                            <v-checkbox-btn
                                :model-value="isAllImportableSelected"
                                :indeterminate="isPartiallySelected"
                                :disabled="disabled || importableOnPage.length === 0"
                                aria-label="取り込み可をすべて選択 / 解除"
                                title="取り込み可をすべて選択 / 解除"
                                @click.stop="onToggleAll"
                            ></v-checkbox-btn>
                        </th>
                        <th v-if="isMobile === false" class="date-col">日付</th>
                        <th v-if="isMobile === false" class="time-col">時間</th>
                        <th class="title-col">番組名</th>
                        <th v-if="isMobile === false" class="channel-col">局名</th>
                        <th class="status-col">状態</th>
                    </tr>
                </thead>
                <tbody>
                    <tr
                        v-for="row in rows"
                        :key="row.item.reserveId"
                        v-bind:class="{ 'is-selectable': row.importable === true && disabled === false && selectable === true, 'is-selected': isSelected(row.item.reserveId) }"
                        @click="onRowClick(row)"
                    >
                        <td v-if="selectable === true" class="select-col">
                            <v-checkbox-btn
                                :model-value="isSelected(row.item.reserveId)"
                                :disabled="disabled || row.importable === false"
                                :aria-label="`EDCB 予約 ${row.item.reserveId} を選択`"
                                @click.stop="onToggle(row.item.reserveId)"
                            ></v-checkbox-btn>
                        </td>
                        <td v-if="isMobile === false" class="date-col">{{ row.dateText }}({{ row.dowText }})</td>
                        <td v-if="isMobile === false" class="time-col">{{ row.timeText }}</td>
                        <td class="title-col">
                            <div class="title-text">{{ row.item.title }}</div>
                            <!-- 狭い画面では日付・時刻・局名を番組名の下にまとめて出す (列を隠してはみ出しを防ぐ) -->
                            <div v-if="isMobile === true" class="text-caption text-medium-emphasis meta-line">{{ row.startAtText }} ・ {{ row.channelName ?? '局不明' }}</div>
                        </td>
                        <td v-if="isMobile === false" class="channel-col">{{ row.channelName ?? '局不明' }}</td>
                        <td class="status-col">
                            <v-chip size="x-small" variant="flat" :color="row.statusColor" :title="row.statusHint">{{ row.statusLabel }}</v-chip>
                        </td>
                    </tr>
                </tbody>
            </template>
        </v-table>

        <div v-if="rows.length === 0" class="pa-4 text-body-2 text-medium-emphasis">{{ emptyText }}</div>

        <div class="d-flex flex-column align-center pa-2">
            <div class="text-caption text-medium-emphasis mb-1">{{ rangeText }}</div>
            <!-- v-pagination は折り返さないため、狭い端末ではボタン数を減らさないと前後のページボタンが画面外へ出る -->
            <v-pagination
                v-if="totalPages > 1"
                :model-value="page"
                :circle="false"
                :length="totalPages"
                :total-visible="isMobile === true ? 3 : 7"
                :show-first-last-page="isMobile === false"
                :density="isMobile === true ? 'comfortable' : 'default'"
                aria-label="ページ切り替え"
                @update:model-value="onMovePage"
            ></v-pagination>
        </div>
    </v-card>
</template>

<script lang="ts">
import { EdcbReserveRow } from '@/model/api/edcb/EdcbViewTypes';
import { resolveEdcbTotalPages } from '@/util/EdcbViewUtil';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

@Component({})
class EdcbReserveTable extends Vue {
    /** 現在のページ分の行 */
    @Prop({ required: true })
    public rows!: EdcbReserveRow[];

    /** 全件数 */
    @Prop({ required: true })
    public total!: number;

    /** 現在のページ (1 始まり) */
    @Prop({ required: true })
    public page!: number;

    /** 1 ページの件数 */
    @Prop({ required: true })
    public pageSize!: number;

    /** 選択中の EDCB 側予約 ID */
    @Prop({ required: true })
    public selectedIds!: number[];

    /** 読み込み中・取り込み中で行の操作を止めるか */
    @Prop({ required: false, default: false })
    public disabled!: boolean;

    /** 選択欄 (チェックボックス) を出すか。取り込みが無効なときは false で行だけ見せる */
    @Prop({ required: false, default: true })
    public selectable!: boolean;

    @Prop({ required: false, default: '' })
    public emptyText!: string;

    get isMobile(): boolean {
        return this.$vuetify.display.smAndDown;
    }

    get selectedSet(): Set<number> {
        return new Set(this.selectedIds);
    }

    get totalPages(): number {
        return resolveEdcbTotalPages(this.total, this.pageSize);
    }

    /** 現在のページのうち選べる行 */
    get importableOnPage(): EdcbReserveRow[] {
        return this.rows.filter(row => row.importable === true);
    }

    get isAllImportableSelected(): boolean {
        if (this.importableOnPage.length === 0) return false;

        return this.importableOnPage.every(row => this.selectedSet.has(row.item.reserveId));
    }

    get isPartiallySelected(): boolean {
        return this.isAllImportableSelected === false && this.importableOnPage.some(row => this.selectedSet.has(row.item.reserveId));
    }

    get rangeText(): string {
        if (this.total === 0) return '0 件';
        const from = (this.page - 1) * this.pageSize + 1;
        const to = Math.min(this.page * this.pageSize, this.total);

        return `${from.toLocaleString('ja-JP')}〜${to.toLocaleString('ja-JP')} 件 / 全 ${this.total.toLocaleString('ja-JP')} 件`;
    }

    public isSelected(reserveId: number): boolean {
        return this.selectedSet.has(reserveId);
    }

    public onToggle(reserveId: number): void {
        if (this.disabled === true) return;
        this.$emit('toggle', reserveId);
    }

    public onToggleAll(): void {
        if (this.disabled === true) return;
        this.$emit('toggle-all');
    }

    public onRowClick(row: EdcbReserveRow): void {
        if (this.disabled === true || this.selectable === false || row.importable === false) return;
        this.$emit('toggle', row.item.reserveId);
    }

    public onMovePage(value: number): void {
        if (value < 1 || value > this.totalPages || value === this.page) return;
        this.$emit('page', value);
    }
}

export default toNative(EdcbReserveTable);
</script>

<style lang="sass" scoped>
.edcb-card
    overflow: hidden

.edcb-table
    .select-col
        width: 44px
        padding-right: 0 !important

    .date-col
        white-space: nowrap
        min-width: 96px

    .time-col
        white-space: nowrap
        min-width: 60px

    .channel-col
        min-width: 110px
        max-width: 200px
        word-break: break-word

    .status-col
        width: 96px
        white-space: nowrap

    .title-col
        min-width: 0

    .title-text
        word-break: break-word

    .meta-line
        word-break: break-word

    tbody > tr > td
        padding-top: 6px !important
        padding-bottom: 6px !important
        vertical-align: top

    tbody > tr.is-selectable
        cursor: pointer

    tbody > tr.is-selected
        background-color: rgba(var(--v-theme-primary), 0.08)
</style>
