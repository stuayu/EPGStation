<template>
    <v-main>
        <TitleBar title="キャプチャ">
            <template #menu>
                <v-btn icon variant="text" title="取り込む" @click="isImportOpen = true">
                    <v-icon>mdi-image-plus</v-icon>
                </v-btn>
                <v-menu>
                    <template #activator="{ props }">
                        <v-btn icon variant="text" title="その他" v-bind="props">
                            <v-icon>mdi-dots-vertical</v-icon>
                        </v-btn>
                    </template>
                    <v-list density="compact">
                        <v-list-item title="再読み込み" prepend-icon="mdi-refresh" @click="reload"></v-list-item>
                        <v-list-item title="DB を再構築 (管理者)" prepend-icon="mdi-database-refresh" @click="isRebuildOpen = true"></v-list-item>
                    </v-list>
                </v-menu>
            </template>
        </TitleBar>

        <v-container>
            <div class="d-flex flex-wrap align-center ga-2 mb-2">
                <v-chip-group :model-value="capturesState.mode" mandatory selected-class="text-primary" @update:model-value="onModeChange">
                    <v-chip value="all" size="small" variant="outlined">すべて</v-chip>
                    <v-chip value="series" size="small" variant="outlined">シリーズ別</v-chip>
                    <v-chip value="program" size="small" variant="outlined">番組別</v-chip>
                    <v-chip value="episode" size="small" variant="outlined">話数別</v-chip>
                </v-chip-group>
                <v-spacer></v-spacer>
                <v-btn
                    v-if="capturesState.mode === 'all'"
                    size="small"
                    variant="text"
                    :prepend-icon="isSelecting ? 'mdi-close' : 'mdi-checkbox-marked-outline'"
                    @click="toggleSelecting"
                >
                    {{ isSelecting ? '選択を終える' : '選択' }}
                </v-btn>
                <span class="text-caption text-medium-emphasis">{{ capturesState.total }} 件</span>
            </div>

            <v-chip v-if="capturesState.filter.album !== null" class="mb-2" closable color="primary" variant="tonal" @click:close="clearAlbum">
                アルバム: {{ albumLabel }}
            </v-chip>

            <v-expansion-panels v-if="capturesState.mode === 'all'" class="mb-3">
                <v-expansion-panel>
                    <v-expansion-panel-title>絞り込み</v-expansion-panel-title>
                    <v-expansion-panel-text>
                        <div class="filter-grid">
                            <v-text-field v-model="capturesState.filter.title" label="番組名" density="compact" hide-details="auto" clearable></v-text-field>
                            <v-text-field v-model="capturesState.filter.seriesTitle" label="シリーズ" density="compact" hide-details="auto" clearable></v-text-field>
                            <v-text-field v-model="capturesState.filter.channelName" label="放送局" density="compact" hide-details="auto" clearable></v-text-field>
                            <v-text-field v-model="capturesState.filter.captionText" label="字幕テキスト" density="compact" hide-details="auto" clearable></v-text-field>
                            <v-text-field v-model="capturesState.filter.tag" label="タグ" density="compact" hide-details="auto" clearable></v-text-field>
                            <v-text-field v-model="capturesState.filter.capturedFrom" label="撮影日 (から)" type="date" density="compact" hide-details="auto"></v-text-field>
                            <v-text-field v-model="capturesState.filter.capturedTo" label="撮影日 (まで)" type="date" density="compact" hide-details="auto"></v-text-field>
                            <v-text-field v-model="capturesState.filter.broadcastFrom" label="放送日 (から)" type="date" density="compact" hide-details="auto"></v-text-field>
                            <v-text-field v-model="capturesState.filter.broadcastTo" label="放送日 (まで)" type="date" density="compact" hide-details="auto"></v-text-field>
                            <v-select v-model="capturesState.filter.sort" :items="sortItems" label="並び順" density="compact" hide-details="auto"></v-select>
                            <v-select v-model="capturesState.filter.order" :items="orderItems" label="順序" density="compact" hide-details="auto"></v-select>
                            <v-switch v-model="capturesState.filter.favoriteOnly" label="お気に入りのみ" color="primary" density="compact" hide-details></v-switch>
                        </div>
                        <div class="d-flex flex-wrap ga-2 mt-3">
                            <v-btn variant="tonal" color="primary" @click="applyFilter">検索</v-btn>
                            <v-btn variant="text" @click="resetFilter">条件をクリア</v-btn>
                        </div>
                    </v-expansion-panel-text>
                </v-expansion-panel>
            </v-expansion-panels>

            <div v-if="isSelecting" class="selection-bar d-flex flex-wrap align-center ga-2 mb-3">
                <span class="text-body-2">{{ selectedIds.length }} 件を選択中</span>
                <v-btn size="small" variant="text" @click="selectAllVisible">表示中をすべて選ぶ</v-btn>
                <v-btn size="small" variant="text" :disabled="selectedIds.length === 0" @click="clearSelection">選択解除</v-btn>
                <v-spacer></v-spacer>
                <v-btn size="small" variant="tonal" :disabled="selectedIds.length === 0" prepend-icon="mdi-download" @click="downloadSelected">
                    ダウンロード
                </v-btn>
                <v-btn size="small" variant="tonal" color="error" :disabled="selectedIds.length === 0" prepend-icon="mdi-delete-outline" @click="isBulkDeleteOpen = true">
                    削除
                </v-btn>
            </div>

            <CaptureAlbumList v-if="capturesState.mode !== 'all'" :albums="capturesState.albums" @open="openAlbum"></CaptureAlbumList>

            <template v-else>
                <v-alert v-if="capturesState.isLoading === false && items.length === 0" type="info" variant="tonal">
                    条件に合うキャプチャはありません。視聴画面の撮影か、「取り込む」から画像を追加できます。
                </v-alert>

                <v-row dense>
                    <v-col v-for="item in items" :key="item.id" cols="6" sm="4" md="3" lg="2">
                        <v-card class="capture-tile" :class="{ 'is-selected': isSelected(item.id) }" @click="onTileClick(item)">
                            <v-img :src="capturesState.getThumbnailUrl(item.id)" aspect-ratio="16/9" cover class="bg-grey-darken-3">
                                <template #placeholder>
                                    <div class="d-flex align-center justify-center fill-height text-caption text-grey">読み込み中</div>
                                </template>
                                <v-icon v-if="item.favorite" class="favorite-mark" color="amber" size="small">mdi-star</v-icon>
                                <v-checkbox-btn
                                    v-if="isSelecting"
                                    class="select-mark"
                                    :model-value="isSelected(item.id)"
                                    @click.stop="onTileClick(item)"
                                ></v-checkbox-btn>
                            </v-img>
                            <v-card-item>
                                <v-card-title class="tile-title text-body-2">{{ tileLabel(item) }}</v-card-title>
                                <v-card-subtitle class="text-caption">{{ formatDate(item.capturedAt) }}</v-card-subtitle>
                            </v-card-item>
                        </v-card>
                    </v-col>
                </v-row>

                <div class="d-flex justify-center mt-3">
                    <v-btn v-if="hasMore" variant="tonal" :loading="capturesState.isLoading" @click="loadMore">
                        さらに読む ({{ items.length }} / {{ capturesState.total }})
                    </v-btn>
                </div>
            </template>

            <CaptureDetailDialog
                v-model="isDetailOpen"
                :item="detailItem"
                @changed="onDetailChanged"
                @deleted="onDetailDeleted"
            ></CaptureDetailDialog>
            <CaptureImportDialog v-model="isImportOpen" @uploaded="onUploaded"></CaptureImportDialog>

            <v-dialog v-model="isBulkDeleteOpen" max-width="420">
                <v-card>
                    <v-card-title class="text-subtitle-1">{{ selectedIds.length }} 件のキャプチャを削除しますか</v-card-title>
                    <v-card-text>画像ファイルも削除されます。元に戻せません。</v-card-text>
                    <v-card-actions>
                        <v-spacer></v-spacer>
                        <v-btn variant="text" @click="isBulkDeleteOpen = false">キャンセル</v-btn>
                        <v-btn color="error" variant="text" :loading="isDeleting" @click="deleteSelected">削除</v-btn>
                    </v-card-actions>
                </v-card>
            </v-dialog>

            <v-dialog v-model="isRebuildOpen" max-width="480">
                <v-card>
                    <v-card-title class="text-subtitle-1">DB を再構築しますか (管理者)</v-card-title>
                    <v-card-text>
                        保存先のフォルダを走査し、DB に無い画像を EXIF から登録します。登録済みの画像は変更しません。件数が多いと時間がかかります。
                    </v-card-text>
                    <v-card-actions>
                        <v-spacer></v-spacer>
                        <v-btn variant="text" @click="isRebuildOpen = false">キャンセル</v-btn>
                        <v-btn variant="text" color="primary" :loading="isRebuilding" @click="rebuild">再構築</v-btn>
                    </v-card-actions>
                </v-card>
            </v-dialog>
        </v-container>
    </v-main>
</template>

<script lang="ts">
import TitleBar from '@/components/titleBar/TitleBar.vue';
import CaptureAlbumList from '@/components/captures/CaptureAlbumList.vue';
import CaptureDetailDialog from '@/components/captures/CaptureDetailDialog.vue';
import CaptureImportDialog from '@/components/captures/CaptureImportDialog.vue';
import container from '@/model/ModelContainer';
import ICapturesState from '@/model/state/captures/ICapturesState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import {
    CaptureLibraryMode,
    buildCaptureDownloadName,
    buildCaptureTitleLabel,
    createDefaultCaptureFilter,
    formatCaptureDateTime,
    toggleCaptureSelection,
} from '@/model/state/captures/CaptureLibraryQuery';
import { Component, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../api';

/**
 * キャプチャライブラリ。一覧・絞り込み・アルバム (シリーズ / 番組 / 話数)・複数選択 (ダウンロード・削除)・取り込みを扱う
 */
@Component({ components: { TitleBar, CaptureAlbumList, CaptureDetailDialog, CaptureImportDialog } })
class Captures extends Vue {
    public capturesState: ICapturesState = container.get<ICapturesState>('ICapturesState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public isSelecting: boolean = false;
    public detailItem: apid.CaptureItem | null = null;
    public isDetailOpen: boolean = false;
    public isImportOpen: boolean = false;
    public isBulkDeleteOpen: boolean = false;
    public isDeleting: boolean = false;
    public isRebuildOpen: boolean = false;
    public isRebuilding: boolean = false;

    public sortItems = [
        { title: '撮影日時', value: 'capturedAt' },
        { title: '放送日時', value: 'broadcastAt' },
        { title: '録画の再生位置', value: 'playbackPosition' },
    ];
    public orderItems = [
        { title: '新しい順・大きい順', value: 'desc' },
        { title: '古い順・小さい順', value: 'asc' },
    ];

    get items(): apid.CaptureItem[] {
        return this.capturesState.items;
    }

    get selectedIds(): number[] {
        return this.capturesState.selectedIds;
    }

    get hasMore(): boolean {
        return this.items.length < this.capturesState.total;
    }

    get albumLabel(): string {
        return this.capturesState.filter.album?.label ?? '';
    }

    public mounted(): void {
        void this.reload();
    }

    public async reload(): Promise<void> {
        try {
            await this.capturesState.fetchItems();
            if (this.capturesState.mode !== 'all') await this.capturesState.fetchAlbums();
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: 'キャプチャの取得に失敗しました' });
        }
    }

    public async onModeChange(value: CaptureLibraryMode | undefined): Promise<void> {
        if (value === undefined) return;
        this.capturesState.mode = value;
        this.capturesState.filter.album = null;
        this.isSelecting = false;
        this.capturesState.selectedIds = [];
        await this.reload();
    }

    public async applyFilter(): Promise<void> {
        this.capturesState.selectedIds = [];
        await this.reload();
    }

    public async resetFilter(): Promise<void> {
        this.capturesState.filter = createDefaultCaptureFilter();
        await this.applyFilter();
    }

    public async clearAlbum(): Promise<void> {
        await this.capturesState.clearAlbum();
    }

    public async openAlbum(album: apid.CaptureAlbumItem): Promise<void> {
        try {
            await this.capturesState.openAlbum(album);
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: 'アルバムを開けませんでした' });
        }
    }

    public async loadMore(): Promise<void> {
        try {
            await this.capturesState.loadMore();
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: '続きを取得できませんでした' });
        }
    }

    public toggleSelecting(): void {
        this.isSelecting = this.isSelecting === false;
        if (this.isSelecting === false) this.capturesState.selectedIds = [];
    }

    public isSelected(id: number): boolean {
        return this.selectedIds.includes(id);
    }

    public onTileClick(item: apid.CaptureItem): void {
        if (this.isSelecting === true) {
            this.capturesState.selectedIds = toggleCaptureSelection(this.selectedIds, item.id);
            return;
        }
        this.detailItem = item;
        this.isDetailOpen = true;
    }

    public selectAllVisible(): void {
        this.capturesState.selectedIds = this.items.map(item => item.id);
    }

    public clearSelection(): void {
        this.capturesState.selectedIds = [];
    }

    /**
     * 選んだ画像を 1 件ずつダウンロードする (ブラウザによっては複数のダウンロードを許可する確認が出る)
     */
    public downloadSelected(): void {
        const targets = this.items.filter(item => this.isSelected(item.id));
        targets.forEach((item, index) => {
            window.setTimeout(() => {
                const link = document.createElement('a');
                link.href = this.capturesState.getFileUrl(item.id);
                link.download = buildCaptureDownloadName(item);
                document.body.appendChild(link);
                link.click();
                link.remove();
            }, index * 300);
        });
    }

    public async deleteSelected(): Promise<void> {
        const ids = [...this.selectedIds];
        this.isDeleting = true;
        try {
            const deleted = await this.capturesState.deleteItems(ids);
            this.snackbarState.open({ color: deleted === ids.length ? 'success' : 'warning', text: `${deleted} 件を削除しました` });
        } finally {
            this.isDeleting = false;
            this.isBulkDeleteOpen = false;
        }
    }

    public onDetailChanged(updated: apid.CaptureItem): void {
        this.detailItem = updated;
    }

    public onDetailDeleted(id: number): void {
        if (this.detailItem?.id === id) this.detailItem = null;
    }

    public onUploaded(): void {
        void this.reload();
    }

    public async rebuild(): Promise<void> {
        this.isRebuilding = true;
        try {
            const result = await this.capturesState.rebuild();
            this.snackbarState.open({
                color: 'success',
                text: `再構築しました: 走査 ${result.scanned} / 追加 ${result.added} / 登録済み ${result.skipped} / 失敗 ${result.failed}`,
            });
            this.isRebuildOpen = false;
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: '再構築できませんでした (管理者のみ実行できます)' });
        } finally {
            this.isRebuilding = false;
        }
    }

    public tileLabel(item: apid.CaptureItem): string {
        return buildCaptureTitleLabel(item);
    }

    public formatDate(ms: number): string {
        return formatCaptureDateTime(ms);
    }
}

export default toNative(Captures);
</script>

<style scoped>
.filter-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
    gap: 12px;
}
.capture-tile {
    cursor: pointer;
}
.capture-tile.is-selected {
    outline: 2px solid rgb(var(--v-theme-primary));
}
.favorite-mark {
    position: absolute;
    top: 6px;
    right: 6px;
}
.select-mark {
    position: absolute;
    top: 2px;
    left: 2px;
}
.tile-title {
    white-space: normal;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
}
.selection-bar {
    position: sticky;
    top: 0;
    z-index: 1;
    padding: 6px 0;
}
</style>
