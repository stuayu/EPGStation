<template>
    <v-container class="dlna-item-list">
        <div class="d-flex align-center ga-1 mb-1">
            <v-btn icon variant="text" size="small" aria-label="機器一覧へ戻る" v-on:click="onBackToDevices">
                <v-icon>mdi-arrow-left</v-icon>
            </v-btn>
            <div class="device-title text-subtitle-1">{{ deviceName }}</div>
            <v-spacer></v-spacer>
            <v-btn icon variant="text" size="small" aria-label="機器を同期" :loading="syncing" v-on:click="onSync">
                <v-icon>mdi-sync</v-icon>
            </v-btn>
            <v-btn icon variant="text" size="small" aria-label="再読込" :disabled="loading" v-on:click="onReload">
                <v-icon>mdi-refresh</v-icon>
            </v-btn>
        </div>

        <!-- パンくず。長い階層は横へスクロールする (折り返すと見出しが縦に伸びるため) -->
        <div class="breadcrumbs d-flex align-center mb-2">
            <template v-for="(crumb, index) in crumbs" :key="`${index}-${crumb.objectId}`">
                <v-icon v-if="index > 0" size="x-small" class="mx-0">mdi-chevron-right</v-icon>
                <v-btn
                    size="small"
                    variant="text"
                    class="crumb-button"
                    :disabled="index === crumbs.length - 1"
                    v-on:click="onJump(index)"
                >{{ crumb.title }}</v-btn>
            </template>
        </div>

        <div class="d-flex flex-wrap ga-2 mb-2">
            <v-text-field
                v-model="keyword"
                class="search-field"
                density="compact"
                variant="outlined"
                hide-details
                clearable
                prepend-inner-icon="mdi-magnify"
                placeholder="タイトルで絞り込み"
            ></v-text-field>
            <v-select
                v-model="sortKey"
                class="sort-field"
                :items="sortItems"
                item-title="title"
                item-value="value"
                density="compact"
                variant="outlined"
                hide-details
            ></v-select>
            <v-btn
                icon
                variant="text"
                class="flex-grow-0"
                :aria-label="sortOrder === 'asc' ? '昇順 (押すと降順)' : '降順 (押すと昇順)'"
                v-on:click="onToggleOrder"
            >
                <v-icon>{{ sortOrder === 'asc' ? 'mdi-sort-ascending' : 'mdi-sort-descending' }}</v-icon>
            </v-btn>
        </div>

        <div class="selection-bar d-flex flex-wrap align-center ga-1 mb-2">
            <span class="text-body-2 mr-1">{{ selected.length }} 件選択</span>
            <v-btn size="small" variant="text" :disabled="movableCount === 0" v-on:click="onSelectMovable">
                表示中を全選択 ({{ movableCount }})
            </v-btn>
            <v-btn size="small" variant="text" :disabled="selected.length === 0" v-on:click="onClearSelection">解除</v-btn>
            <v-spacer></v-spacer>
            <v-btn color="primary" variant="flat" :disabled="selected.length === 0" prepend-icon="mdi-swap-horizontal" v-on:click="openTransfer">
                転送
            </v-btn>
        </div>

        <v-progress-linear v-if="loading" indeterminate class="mb-2"></v-progress-linear>
        <v-alert v-if="loadError !== null" type="error" density="compact" class="mb-2">{{ loadError }}</v-alert>

        <v-table v-if="rows.length > 0" density="compact" class="item-table">
            <thead>
                <tr>
                    <th class="check-col"></th>
                    <th>タイトル</th>
                    <th v-if="isMobile === false">放送局</th>
                    <th v-if="isMobile === false" class="nowrap">放送日時</th>
                    <th v-if="isMobile === false" class="nowrap">長さ</th>
                    <th>コピー制御</th>
                    <th v-if="isMobile === false">録画モード・画質</th>
                    <th v-if="isMobile === false" class="detail-col"></th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="row in rows" :key="row.objectId" :class="{ 'selected-color': isSelected(row) === true }">
                    <td class="check-col">
                        <v-checkbox-btn
                            v-if="row.kind === 'item'"
                            :model-value="isSelected(row)"
                            :disabled="blockReason(row) !== null"
                            :title="blockReason(row) ?? undefined"
                            :aria-label="checkboxLabel(row)"
                            v-on:update:model-value="onToggle(row)"
                        ></v-checkbox-btn>
                    </td>
                    <td class="title-cell">
                        <v-btn v-if="row.kind === 'container'" variant="text" size="small" class="folder-button" v-on:click="openFolder(row)">
                            <v-icon size="small" class="mr-1">mdi-folder</v-icon>
                            <span class="folder-title">{{ row.title }}</span>
                        </v-btn>
                        <div v-else class="item-title">{{ row.title }}</div>
                        <div v-if="row.stale === true" class="text-caption text-warning">機器から見えなくなった録画 (古い情報)</div>
                        <div v-if="isMobile === true && row.kind === 'item'" class="text-caption text-medium-emphasis">{{ mobileCaption(row) }}</div>
                        <!-- 狭い端末は操作ボタンを行の下へ回す (右端の列だと画面外へ出るため) -->
                        <div v-if="isMobile === true && row.kind === 'item'" class="row-actions mobile-actions">
                            <v-btn
                                icon
                                variant="text"
                                class="touch-target"
                                aria-label="再生"
                                :title="`${row.title} を再生`"
                                :loading="playingItemId === row.id"
                                :disabled="playingItemId !== null"
                                v-on:click="onPlay(row)"
                            >
                                <v-icon>mdi-play</v-icon>
                            </v-btn>
                            <v-btn icon variant="text" class="touch-target" aria-label="録画の詳細" v-on:click="openDetail(row)">
                                <v-icon>mdi-information-outline</v-icon>
                            </v-btn>
                        </div>
                    </td>
                    <td v-if="isMobile === false">{{ row.channelName ?? '—' }}</td>
                    <td v-if="isMobile === false" class="nowrap">{{ broadcastText(row) }}</td>
                    <td v-if="isMobile === false" class="nowrap">{{ row.kind === 'item' ? durationText(row.durationSec) : '' }}</td>
                    <td class="copy-cell">{{ copyText(row) }}</td>
                    <td v-if="isMobile === false">{{ qualityText(row) }}</td>
                    <td v-if="isMobile === false" class="detail-col">
                        <div v-if="row.kind === 'item'" class="row-actions">
                            <v-btn
                                icon
                                variant="text"
                                class="touch-target"
                                aria-label="再生"
                                :title="`${row.title} を再生`"
                                :loading="playingItemId === row.id"
                                :disabled="playingItemId !== null"
                                v-on:click="onPlay(row)"
                            >
                                <v-icon>mdi-play</v-icon>
                            </v-btn>
                            <v-btn
                                icon
                                variant="text"
                                class="touch-target"
                                aria-label="録画の詳細"
                                v-on:click="openDetail(row)"
                            >
                                <v-icon>mdi-information-outline</v-icon>
                            </v-btn>
                        </div>
                    </td>
                </tr>
            </tbody>
        </v-table>
        <v-alert v-else-if="loading === false && loadError === null" type="info" class="mb-2">
            {{ keyword.trim() === '' ? 'この階層に録画・フォルダがありません' : '絞り込みに一致する録画がありません' }}
        </v-alert>

        <v-btn v-if="hasMore === true" block variant="outlined" class="mt-2" :loading="loadingMore" v-on:click="onLoadMore">
            続きを読み込む ({{ items.length }} / {{ total }})
        </v-btn>

        <DlnaItemDetailDialog
            v-model:isOpen="isDetailOpen"
            :item="detailItem"
            :device-name="deviceName"
            v-on:transfer="onTransferFromDetail"
        ></DlnaItemDetailDialog>
        <DlnaTransferDialog
            v-model:isOpen="isTransferOpen"
            :device-id="deviceId"
            :device-name="deviceName"
            :items="selected"
            v-on:submitted="onTransferSubmitted"
        ></DlnaTransferDialog>
    </v-container>
</template>

<script lang="ts">
import DlnaItemDetailDialog from '@/components/dlna/DlnaItemDetailDialog.vue';
import DlnaTransferDialog from '@/components/dlna/DlnaTransferDialog.vue';
import container from '@/model/ModelContainer';
import { DlnaItemView } from '@/model/api/dlna/DlnaTypes';
import IDlnaApiModel from '@/model/api/dlna/IDlnaApiModel';
import IDlnaBrowseState, { DlnaBreadcrumb } from '@/model/state/dlna/IDlnaBrowseState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { describeDlnaQuality, formatBroadcastStart, formatCopyControl, formatDurationLabel, getMoveBlockReason } from '@/util/DlnaItemUtil';
import { buildDlnaWatchLocation, getDefaultPlaybackResource, getPlaybackAvailability } from '@/util/DlnaPlaybackUtil';
import { countMovable, DlnaSortKey, DlnaSortOrder, filterDlnaItems, sortDlnaItems } from '@/util/DlnaListUtil';
import { describeDlnaSyncResult } from '@/util/DlnaStatusView';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

@Component({
    components: {
        DlnaItemDetailDialog,
        DlnaTransferDialog,
    },
})
class DlnaItemList extends Vue {
    @Prop({ required: true })
    public deviceId!: number;

    public dlnaBrowseState: IDlnaBrowseState = container.get<IDlnaBrowseState>('IDlnaBrowseState');
    private dlnaApiModel: IDlnaApiModel = container.get<IDlnaApiModel>('IDlnaApiModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public keyword: string = '';
    public sortKey: DlnaSortKey = 'date';
    public sortOrder: DlnaSortOrder = 'desc';
    public sortItems: { title: string; value: DlnaSortKey }[] = [
        { title: '放送日時', value: 'date' },
        { title: 'タイトル', value: 'title' },
        { title: 'サイズ', value: 'size' },
        { title: '残りコピー回数', value: 'copy' },
    ];

    public loading: boolean = false;
    public loadingMore: boolean = false;
    public syncing: boolean = false;
    public loadError: string | null = null;

    public isDetailOpen: boolean = false;
    public detailItem: DlnaItemView | null = null;
    public isTransferOpen: boolean = false;

    /** 再生可否を確認中の録画 (押した行だけ読み込み表示にする。一覧では全件を取らない) */
    public playingItemId: number | null = null;

    get isMobile(): boolean {
        return this.$vuetify.display.smAndDown;
    }

    get deviceName(): string {
        return this.dlnaBrowseState.getDevice(this.deviceId)?.friendlyName ?? `機器 #${this.deviceId}`;
    }

    get crumbs(): DlnaBreadcrumb[] {
        return this.dlnaBrowseState.getPath();
    }

    get items(): DlnaItemView[] {
        return this.dlnaBrowseState.getItems();
    }

    get total(): number {
        return this.dlnaBrowseState.getTotal();
    }

    get hasMore(): boolean {
        return this.dlnaBrowseState.hasMore();
    }

    get selected(): DlnaItemView[] {
        return this.dlnaBrowseState.getSelected();
    }

    /** 絞り込みと並べ替えを済ませた表示中の行 */
    get rows(): DlnaItemView[] {
        return sortDlnaItems(filterDlnaItems(this.items, this.keyword), this.sortKey, this.sortOrder);
    }

    get movableCount(): number {
        return countMovable(this.rows);
    }

    public durationText(durationSec: number | null): string {
        return formatDurationLabel(durationSec);
    }

    public async created(): Promise<void> {
        await this.reload();
    }

    public isSelected(row: DlnaItemView): boolean {
        return this.selected.some(item => item.objectId === row.objectId);
    }

    public blockReason(row: DlnaItemView): string | null {
        return getMoveBlockReason(row);
    }

    /**
     * 転送チェックボックスのラベル。移動できないときは理由を併記する (画面には常時出さない)
     * @param row: DlnaItemView
     * @return string
     */
    public checkboxLabel(row: DlnaItemView): string {
        const reason = this.blockReason(row);

        return reason === null ? `${row.title} を選ぶ` : `${row.title} を選ぶ (${reason})`;
    }

    /**
     * 録画を再生する。再生可否はサーバに問い合わせ、再生できるときだけ視聴画面へ移る
     * @param row: DlnaItemView 録画 (フォルダは対象外)
     */
    public async onPlay(row: DlnaItemView): Promise<void> {
        if (row.kind !== 'item' || this.playingItemId !== null) {
            return;
        }
        this.playingItemId = row.id;
        try {
            const view = getPlaybackAvailability(await this.dlnaApiModel.getPlaybackAvailability(row.deviceId, row.id));
            const resource = getDefaultPlaybackResource(view.resources);
            if (view.canPlay === false || resource === null) {
                this.snackbarState.open({ color: view.tone === 'warning' ? 'warning' : 'error', text: view.detail === null ? view.message : `${view.message} (${view.detail})` });
                return;
            }
            await this.$router.push(buildDlnaWatchLocation(row, resource.index));
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: '再生可否の確認に失敗しました' });
        } finally {
            this.playingItemId = null;
        }
    }

    public broadcastText(row: DlnaItemView): string {
        if (row.kind === 'container') {
            return '';
        }

        return formatBroadcastStart(row.startAt, row.metadata.date);
    }

    public copyText(row: DlnaItemView): string {
        if (row.kind === 'container') {
            return '';
        }

        return formatCopyControl(row.protection).label;
    }

    public qualityText(row: DlnaItemView): string {
        return describeDlnaQuality(row);
    }

    /**
     * 狭い端末では放送日時と長さの列を落とし、タイトルの下へ小さく出す (コピー制御は列に残す)
     * @param row: DlnaItemView
     * @return string
     */
    public mobileCaption(row: DlnaItemView): string {
        return [this.broadcastText(row), this.durationText(row.durationSec)].join(' · ');
    }

    public async reload(): Promise<void> {
        this.loading = true;
        this.loadError = null;
        try {
            await this.dlnaBrowseState.reload();
        } catch (err) {
            console.error(err);
            this.loadError = 'コンテンツ一覧の取得に失敗しました。機器が応答しているか確認してください。';
        } finally {
            this.loading = false;
        }
    }

    public async onReload(): Promise<void> {
        await this.reload();
    }

    public onBackToDevices(): void {
        this.dlnaBrowseState.closeDevice();
    }

    public async openFolder(row: DlnaItemView): Promise<void> {
        this.loading = true;
        this.loadError = null;
        try {
            await this.dlnaBrowseState.enterFolder(row);
        } catch (err) {
            console.error(err);
            this.loadError = 'フォルダの取得に失敗しました';
        } finally {
            this.loading = false;
        }
    }

    public async onJump(index: number): Promise<void> {
        this.loading = true;
        this.loadError = null;
        try {
            await this.dlnaBrowseState.jumpTo(index);
        } catch (err) {
            console.error(err);
            this.loadError = 'フォルダの取得に失敗しました';
        } finally {
            this.loading = false;
        }
    }

    public async onLoadMore(): Promise<void> {
        this.loadingMore = true;
        try {
            await this.dlnaBrowseState.loadMore();
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: '続きの取得に失敗しました' });
        } finally {
            this.loadingMore = false;
        }
    }

    public async onSync(): Promise<void> {
        this.syncing = true;
        try {
            const result = await this.dlnaBrowseState.syncDevice(this.deviceId);
            const message = describeDlnaSyncResult(result);
            this.snackbarState.open({ color: message.color, text: message.text });
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: '同期に失敗しました' });
        } finally {
            this.syncing = false;
        }
    }

    public onToggle(row: DlnaItemView): void {
        const reason = this.dlnaBrowseState.toggleSelect(row);
        if (reason !== null) {
            this.snackbarState.open({ color: 'info', text: reason });
        }
    }

    public onSelectMovable(): void {
        this.dlnaBrowseState.selectMovable(this.rows);
    }

    public onClearSelection(): void {
        this.dlnaBrowseState.clearSelection();
    }

    public onToggleOrder(): void {
        this.sortOrder = this.sortOrder === 'asc' ? 'desc' : 'asc';
    }

    public openDetail(row: DlnaItemView): void {
        this.detailItem = row;
        this.isDetailOpen = true;
    }

    public openTransfer(): void {
        if (this.selected.length === 0) {
            return;
        }
        this.isTransferOpen = true;
    }

    /**
     * 詳細から「この録画を転送」。選択をこの 1 件に置き換えてから転送の確認を開く
     * @param item: DlnaItemView
     */
    public onTransferFromDetail(item: DlnaItemView): void {
        this.isDetailOpen = false;
        this.dlnaBrowseState.clearSelection();
        if (this.dlnaBrowseState.toggleSelect(item) === null) {
            this.isTransferOpen = true;
        }
    }

    public onTransferSubmitted(): void {
        this.dlnaBrowseState.clearSelection();
    }
}

export default toNative(DlnaItemList);
</script>

<style lang="sass" scoped>
.breadcrumbs
    overflow-x: auto
    white-space: nowrap

.crumb-button
    max-width: 180px

.device-title
    min-width: 0
    overflow: hidden
    text-overflow: ellipsis
    white-space: nowrap

.search-field
    flex: 1 1 200px
    min-width: 0

.sort-field
    flex: 0 1 170px
    min-width: 130px

.selection-bar
    min-height: 36px

.item-title, .folder-title
    white-space: normal
    overflow-wrap: anywhere

.folder-button
    max-width: 100%
    text-transform: none
    justify-content: flex-start

.title-cell
    min-width: 120px

.check-col
    width: 40px

.copy-cell, .nowrap
    white-space: nowrap

.detail-col
    width: 104px

.row-actions
    display: flex
    align-items: center
    justify-content: flex-end
    flex-wrap: nowrap

.mobile-actions
    justify-content: flex-start
    margin-left: -8px

// タップ領域は 44px 前後を確保する (小さい既定サイズのアイコンボタンは指で押しにくい)
.touch-target
    min-width: 44px
    min-height: 44px
</style>
