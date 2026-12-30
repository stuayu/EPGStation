<template>
    <v-card v-if="visible === true" variant="outlined" class="mt-4 edcb-rule-autoadds" data-testid="edcb-rule-autoadds">
        <v-card-title class="text-subtitle-1 d-flex flex-wrap align-center ga-2">
            <span>EDCB に登録されている自動予約</span>
            <v-chip v-if="data !== null" size="small" variant="tonal">{{ data.autoAdds.length }} 件</v-chip>
            <v-spacer></v-spacer>
            <v-btn size="small" variant="text" :loading="loading === true" aria-label="EDCB の自動予約を再読み込み" v-on:click="load">再読み込み</v-btn>
        </v-card-title>
        <v-card-text>
            <div class="text-body-2 text-medium-emphasis mb-2">
                EPGStation のルールとは別に、EDCB が録画している自動予約です。EDCB を開かなくても、ここで有効/無効・編集・削除・ルールへのコピーができます。有効にする・条件を変えると、EDCB が条件に合う番組をすぐ予約します。
            </div>
            <v-text-field v-model="keyword" density="compact" hide-details clearable label="キーワードで絞り込み" prepend-inner-icon="mdi-magnify" class="mb-2" aria-label="EDCB の自動予約を絞り込み"></v-text-field>
            <v-alert v-if="errorMessage !== ''" type="warning" density="compact" variant="tonal" class="mb-2" role="status">{{ errorMessage }}</v-alert>

            <div v-if="rows.length === 0" class="text-body-2 text-medium-emphasis">{{ keyword !== '' && keyword !== null ? '該当する自動予約はありません' : 'EDCB の自動予約はありません' }}</div>
            <ul class="autoadd-list">
                <li v-for="row in visibleRows" :key="row.item.id" class="autoadd-item" :class="{ 'is-disabled': row.item.disabled === true || row.item.recEnabled === false }">
                    <div class="d-flex flex-wrap align-center ga-1">
                        <v-chip size="x-small" variant="flat" color="primary" class="flex-shrink-0">EDCB</v-chip>
                        <span class="autoadd-title">{{ row.view.title }}</span>
                        <v-chip v-for="flag in row.view.flags" :key="flag" size="x-small" variant="flat" color="grey">{{ flag }}</v-chip>
                    </div>
                    <div class="text-caption text-medium-emphasis">
                        予約 {{ row.item.addCount }} 件 ・ 優先度 {{ row.item.priority }}
                        <template v-if="row.view.methods.length > 0"> ・ {{ row.view.methods.join('・') }}</template>
                        <template v-if="row.view.conditions.length > 0"> ・ {{ row.view.conditions.join('・') }}</template>
                    </div>
                    <div v-if="row.item.note" class="text-caption text-medium-emphasis">メモ: {{ row.item.note }}</div>
                    <div v-if="row.item.notKeyword !== ''" class="text-caption text-medium-emphasis not-keyword">除外: {{ row.item.notKeyword }}</div>
                    <div class="d-flex flex-wrap ga-1 mt-1">
                        <v-btn size="small" variant="text" :disabled="busy === true" :aria-label="row.item.disabled === true ? '有効化' : '無効化'" v-on:click="onToggle(row.item)">
                            {{ row.item.disabled === true ? '有効化' : '無効化' }}
                        </v-btn>
                        <v-btn size="small" variant="text" :disabled="busy === true" aria-label="対象番組を確認" v-on:click="openMatches(row.item)">対象番組</v-btn>
                        <v-btn size="small" variant="text" :disabled="busy === true" aria-label="自動予約を編集" v-on:click="openEdit(row.item)">編集</v-btn>
                        <v-btn size="small" variant="text" :disabled="busy === true" aria-label="ルールにコピー" v-on:click="openCopy(row.item)">ルールにコピー</v-btn>
                        <v-btn size="small" variant="text" color="error" :disabled="busy === true" aria-label="自動予約を削除" v-on:click="openDelete(row.item)">削除</v-btn>
                    </div>
                </li>
            </ul>
            <v-btn v-if="hasMore === true" size="small" variant="text" v-on:click="showAll = true">すべて表示 ({{ rows.length }} 件)</v-btn>
        </v-card-text>

        <EdcbAutoAddEditDialog v-model="isEditOpen" :item="target" v-on:saved="onSaved"></EdcbAutoAddEditDialog>
        <EdcbRuleCopyDialog v-if="target !== null" v-model="isCopyOpen" direction="edcbToRule" :source-id="target.id" :source-label="target.keyword" v-on:done="onCopied"></EdcbRuleCopyDialog>

        <!-- 選ばれる番組 -->
        <v-dialog v-model="isMatchesOpen" max-width="560" scrollable>
            <v-card v-if="target !== null" data-testid="edcb-matches-dialog">
                <v-card-title class="text-subtitle-1">{{ target.keyword !== '' ? target.keyword : '(キーワードなし)' }} で選ばれる番組</v-card-title>
                <v-card-text>
                    <EdcbAutoAddMatches :key="target.id" :auto-add-id="target.id"></EdcbAutoAddMatches>
                </v-card-text>
                <v-card-actions>
                    <v-spacer></v-spacer>
                    <v-btn variant="text" v-on:click="isMatchesOpen = false">閉じる</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>

        <!-- 削除の確認 -->
        <v-dialog v-model="isDeleteOpen" max-width="420">
            <v-card>
                <v-card-title class="text-subtitle-1">EDCB の自動予約を削除しますか?</v-card-title>
                <v-card-text>
                    <div v-if="target !== null">{{ target.keyword !== '' ? target.keyword : '(キーワードなし)' }}</div>
                    <div class="text-body-2 text-medium-emphasis mt-2">この自動予約で作られた予約は残ります。この操作は取り消せません。</div>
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
import container from '@/model/ModelContainer';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { describeEdcbAutoAdd, describeEdcbControlError, EdcbAutoAddView, shouldShowEdcbInfoPanels } from '@/util/EdcbViewUtil';
import { isOfflineStartup } from '@/util/OfflineStartup';
import { Component, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';
import EdcbAutoAddEditDialog from './EdcbAutoAddEditDialog.vue';
import EdcbAutoAddMatches from './EdcbAutoAddMatches.vue';
import EdcbRuleCopyDialog from './EdcbRuleCopyDialog.vue';

/** 最初に出す件数。多いときは「すべて表示」で開く */
const LIMIT = 15;

interface Row {
    item: apid.EdcbAutoAddItem;
    view: EdcbAutoAddView;
}

/**
 * ルール一覧に出す「EDCB に登録されている自動予約」。EDCB を開かずに、EPGStation の画面だけで有効/無効・編集・削除・
 * ルールへのコピーができる。edcb.allowControl が true のときだけ出し、取得に失敗したら欄を出さない (ルール一覧を壊さない)
 */
@Component({ components: { EdcbAutoAddEditDialog, EdcbAutoAddMatches, EdcbRuleCopyDialog } })
class EdcbRuleAutoAdds extends Vue {
    private apiModel: IEdcbApiModel = container.get<IEdcbApiModel>('IEdcbApiModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public visible: boolean = false;
    public data: apid.EdcbAutoAdds | null = null;
    public loading: boolean = false;
    public busy: boolean = false;
    public errorMessage: string = '';
    public keyword: string | null = '';
    public showAll: boolean = false;

    public target: apid.EdcbAutoAddItem | null = null;
    public isEditOpen: boolean = false;
    public isCopyOpen: boolean = false;
    public isMatchesOpen: boolean = false;
    public isDeleteOpen: boolean = false;

    /** 絞り込みを反映した行 (キーワード・除外キーワードに含まれるもの) */
    get rows(): Row[] {
        const needle = (this.keyword ?? '').trim().toLowerCase();

        return (this.data?.autoAdds ?? [])
            .filter(item => needle === '' || item.keyword.toLowerCase().includes(needle) || item.notKeyword.toLowerCase().includes(needle) || (item.note ?? '').toLowerCase().includes(needle))
            .map(item => ({ item, view: describeEdcbAutoAdd(item) }));
    }

    get visibleRows(): Row[] {
        return this.showAll === true ? this.rows : this.rows.slice(0, LIMIT);
    }

    get hasMore(): boolean {
        return this.showAll === false && this.rows.length > LIMIT;
    }

    public async mounted(): Promise<void> {
        if (isOfflineStartup() === true) return;
        try {
            if (shouldShowEdcbInfoPanels(await this.apiModel.getStatus()) === false) return;
            this.data = await this.apiModel.getControlAutoAdds();
            this.visible = true;
        } catch (err) {
            console.error(err);
            this.visible = false;
        }
    }

    /** 一覧を取り直す。失敗しても表示は残し、理由を出す */
    public async load(): Promise<void> {
        this.loading = true;
        this.errorMessage = '';
        try {
            this.data = await this.apiModel.getControlAutoAdds();
        } catch (err) {
            console.error(err);
            this.errorMessage = describeEdcbControlError(err).message;
        } finally {
            this.loading = false;
        }
    }

    /**
     * 有効/無効の切替 (変更は enabled だけを送る)。実行中は二重に押せない
     * @param item: apid.EdcbAutoAddItem
     */
    public async onToggle(item: apid.EdcbAutoAddItem): Promise<void> {
        if (this.busy === true) return;
        this.busy = true;
        try {
            await this.apiModel.chgControlAutoAdd(item.id, { enabled: item.disabled === true });
            await this.load();
            this.snackbarState.open({ text: item.disabled === true ? '自動予約を有効にしました (条件に合う番組は EDCB がすぐ予約します)' : '自動予約を無効にしました' });
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: describeEdcbControlError(err).message });
        } finally {
            this.busy = false;
        }
    }

    public openEdit(item: apid.EdcbAutoAddItem): void {
        this.target = item;
        this.isEditOpen = true;
    }

    public openMatches(item: apid.EdcbAutoAddItem): void {
        this.target = item;
        this.isMatchesOpen = true;
    }

    public openCopy(item: apid.EdcbAutoAddItem): void {
        this.target = item;
        this.isCopyOpen = true;
    }

    public openDelete(item: apid.EdcbAutoAddItem): void {
        this.target = item;
        this.isDeleteOpen = true;
    }

    public async onSaved(): Promise<void> {
        this.snackbarState.open({ text: 'EDCB の自動予約を更新しました (条件に合う番組は EDCB が再評価して予約します)' });
        await this.load();
    }

    /** ルールへのコピーが済んだ (コピー元を無効にした場合を含む) ので読み直す */
    public async onCopied(): Promise<void> {
        await this.load();
    }

    public async onDelete(): Promise<void> {
        if (this.busy === true || this.target === null) return;
        this.busy = true;
        try {
            await this.apiModel.delControlAutoAdd(this.target.id);
            this.isDeleteOpen = false;
            await this.load();
            this.snackbarState.open({ text: '自動予約を削除しました' });
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: describeEdcbControlError(err).message });
        } finally {
            this.busy = false;
        }
    }
}

export default toNative(EdcbRuleAutoAdds);
</script>

<style lang="sass" scoped>
.autoadd-list
    list-style: none
    padding: 0
    margin: 0

.autoadd-item
    padding: 8px 0
    border-top: 1px solid rgba(128, 128, 128, 0.2)

    &.is-disabled .autoadd-title
        opacity: 0.55

.autoadd-title
    min-width: 0
    overflow-wrap: anywhere
    font-size: 0.9rem

.not-keyword
    overflow-wrap: anywhere
    max-height: 3.2em
    overflow: hidden
</style>
