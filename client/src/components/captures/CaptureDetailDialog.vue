<template>
    <v-dialog v-model="isOpen" :fullscreen="isSmallScreen" max-width="960" scrollable>
        <v-card v-if="item !== null" class="capture-detail">
            <v-toolbar density="compact" color="transparent" flat>
                <v-toolbar-title class="text-subtitle-1 app-bar-title">{{ titleLabel }}</v-toolbar-title>
                <v-spacer></v-spacer>
                <v-btn icon variant="text" :title="item.favorite ? 'お気に入りを外す' : 'お気に入りに追加'" :loading="isSaving" @click="toggleFavorite">
                    <v-icon :color="item.favorite ? 'amber' : undefined">{{ item.favorite ? 'mdi-star' : 'mdi-star-outline' }}</v-icon>
                </v-btn>
                <v-btn icon variant="text" title="閉じる" @click="isOpen = false">
                    <v-icon>mdi-close</v-icon>
                </v-btn>
            </v-toolbar>

            <v-card-text class="capture-detail-body">
                <div class="capture-image-frame">
                    <img :src="fileUrl" :alt="titleLabel" class="capture-image" />
                </div>

                <div class="capture-actions d-flex flex-wrap ga-2 my-3">
                    <v-btn variant="tonal" color="primary" :loading="isWatchLoading" prepend-icon="mdi-play-circle-outline" @click="openWatch">
                        撮影位置から再生
                    </v-btn>
                    <v-btn variant="text" prepend-icon="mdi-download" :href="fileUrl" :download="downloadName">ダウンロード</v-btn>
                    <v-spacer></v-spacer>
                    <v-btn variant="text" color="error" prepend-icon="mdi-delete-outline" @click="isConfirmDelete = true">削除</v-btn>
                </div>

                <v-combobox
                    v-model="editingTags"
                    label="タグ"
                    multiple
                    chips
                    closable-chips
                    density="compact"
                    hint="Enter で追加。最大 30 件 (1 件 64 文字まで)"
                    persistent-hint
                    :disabled="isSaving"
                    @update:model-value="onTagsChange"
                ></v-combobox>

                <v-list density="compact" class="capture-meta">
                    <v-list-item v-for="row in metaRows" :key="row.label">
                        <v-list-item-title class="text-caption text-medium-emphasis">{{ row.label }}</v-list-item-title>
                        <v-list-item-subtitle class="meta-value">{{ row.value }}</v-list-item-subtitle>
                    </v-list-item>
                </v-list>
            </v-card-text>

            <v-dialog v-model="isConfirmDelete" max-width="420">
                <v-card>
                    <v-card-title class="text-subtitle-1">キャプチャを削除しますか</v-card-title>
                    <v-card-text>画像ファイルも削除されます。元に戻せません。</v-card-text>
                    <v-card-actions>
                        <v-spacer></v-spacer>
                        <v-btn variant="text" @click="isConfirmDelete = false">キャンセル</v-btn>
                        <v-btn color="error" variant="text" :loading="isSaving" @click="remove">削除</v-btn>
                    </v-card-actions>
                </v-card>
            </v-dialog>
        </v-card>
    </v-dialog>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import ICapturesState from '@/model/state/captures/ICapturesState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import {
    buildCaptureDownloadName,
    buildCaptureTitleLabel,
    buildCaptureWatchRoute,
    formatCaptureDateTime,
} from '@/model/state/captures/CaptureLibraryQuery';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

/**
 * キャプチャ 1 件の詳細。画像・撮影情報・タグ・お気に入り・撮影位置からの再生・削除を扱う
 */
@Component({})
class CaptureDetailDialog extends Vue {
    @Prop({ required: true }) public modelValue!: boolean;
    @Prop({ default: null }) public item!: apid.CaptureItem | null;

    public capturesState: ICapturesState = container.get<ICapturesState>('ICapturesState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public editingTags: string[] = [];
    public isSaving: boolean = false;
    public isWatchLoading: boolean = false;
    public isConfirmDelete: boolean = false;

    get isOpen(): boolean {
        return this.modelValue;
    }

    set isOpen(value: boolean) {
        this.$emit('update:modelValue', value);
    }

    get isSmallScreen(): boolean {
        return this.$vuetify.display.smAndDown;
    }

    get fileUrl(): string {
        return this.item === null ? '' : this.capturesState.getFileUrl(this.item.id);
    }

    get titleLabel(): string {
        return this.item === null ? '' : buildCaptureTitleLabel(this.item);
    }

    get downloadName(): string {
        return this.item === null ? '' : buildCaptureDownloadName(this.item);
    }

    get metaRows(): Array<{ label: string; value: string }> {
        const item = this.item;
        if (item === null) return [];
        const rows: Array<{ label: string; value: string }> = [
            { label: '撮影日時', value: formatCaptureDateTime(item.capturedAt) },
            { label: '放送日時', value: formatCaptureDateTime(item.broadcastAt) },
            { label: '番組名', value: item.title ?? '-' },
            { label: 'シリーズ', value: item.seriesTitle ?? '-' },
            { label: '話数', value: item.episodeNumber === null ? '-' : `第${item.episodeNumber}話 ${item.episodeTitle ?? ''}`.trim() },
            { label: '放送局', value: item.channelName ?? '-' },
            { label: '画像', value: `${item.width ?? '?'} × ${item.height ?? '?'} ・ ${(item.size / 1024).toFixed(0)} KiB` },
            { label: '合成', value: this.compositeText(item) },
            { label: '取り込み元', value: this.sourceText(item.source) },
        ];
        if (item.playbackPosition !== null) {
            rows.push({ label: '録画の再生位置', value: `${Math.floor(item.playbackPosition)} 秒` });
        }
        if (item.captionText !== null) {
            rows.push({ label: '字幕テキスト', value: item.captionText });
        }

        return rows;
    }

    @Watch('item', { immediate: true })
    public onItemChange(): void {
        this.editingTags = this.item === null ? [] : [...this.item.tags];
    }

    public async toggleFavorite(): Promise<void> {
        if (this.item === null) return;
        await this.saveOption({ favorite: !this.item.favorite });
    }

    /**
     * タグの変更を保存する。v-combobox が確定したときだけ呼ばれ、送る値は通知された値をそのまま使う
     * @param values: unknown[] 入力欄の確定後の値
     */
    public async onTagsChange(values: unknown[]): Promise<void> {
        if (this.item === null) return;
        const tags = values.map(tag => String(tag).trim()).filter(tag => tag.length > 0);
        this.editingTags = tags;
        await this.saveOption({ tags: tags });
    }

    public async openWatch(): Promise<void> {
        if (this.item === null) return;
        this.isWatchLoading = true;
        try {
            const target = await this.capturesState.getWatchTarget(this.item.id);
            if (target === null) {
                this.snackbarState.open({ color: 'warning', text: 'この撮影に対応する録画が見つかりません' });
                return;
            }
            const route = buildCaptureWatchRoute(target);
            this.isOpen = false;
            await this.$router.push({ path: route.path, query: route.query });
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: '録画の情報を取得できませんでした' });
        } finally {
            this.isWatchLoading = false;
        }
    }

    public async remove(): Promise<void> {
        if (this.item === null) return;
        const id = this.item.id;
        this.isSaving = true;
        try {
            const deleted = await this.capturesState.deleteItems([id]);
            if (deleted === 1) {
                this.isConfirmDelete = false;
                this.isOpen = false;
                this.$emit('deleted', id);
            }
        } finally {
            this.isSaving = false;
        }
    }

    private async saveOption(option: apid.CaptureUpdateOption): Promise<void> {
        if (this.item === null) return;
        this.isSaving = true;
        try {
            const updated = await this.capturesState.updateItem(this.item.id, option);
            this.$emit('changed', updated);
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: '保存に失敗しました' });
        } finally {
            this.isSaving = false;
        }
    }

    private compositeText(item: apid.CaptureItem): string {
        const parts: string[] = [];
        if (item.isCaptionComposited === true) parts.push('字幕');
        if (item.isSuperimposeComposited === true) parts.push('文字スーパー');
        if (item.isCommentComposited === true) parts.push('実況');

        return parts.length === 0 ? '映像のみ' : parts.join('・');
    }

    private sourceText(source: apid.CaptureSource): string {
        if (source === 'epgstation') return 'EPGStation';
        if (source === 'konomitv') return 'KonomiTV';

        return '取り込み';
    }
}

export default toNative(CaptureDetailDialog);
</script>

<style scoped>
.capture-image-frame {
    display: flex;
    justify-content: center;
    background: #000;
    border-radius: 4px;
}
.capture-image {
    max-width: 100%;
    max-height: 60vh;
    object-fit: contain;
}
.meta-value {
    white-space: normal;
    word-break: break-word;
}
</style>
