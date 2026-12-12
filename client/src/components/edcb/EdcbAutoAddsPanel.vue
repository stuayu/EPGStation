<template>
    <v-card v-if="visible === true" variant="outlined" class="mb-4 edcb-autoadds-panel" data-testid="edcb-autoadds">
        <v-card-title class="text-subtitle-1 d-flex flex-wrap align-center ga-2">
            <span>EDCB の自動予約</span>
            <v-chip v-if="data !== null" size="small" variant="tonal">EPG 自動予約 {{ data.autoAdds.length }} 件</v-chip>
            <v-chip v-if="data !== null && data.manualAdds.length > 0" size="small" variant="tonal">曜日指定 {{ data.manualAdds.length }} 件</v-chip>
        </v-card-title>
        <v-card-text>
            <div class="text-body-2 text-medium-emphasis mb-2">EDCB に登録されている自動予約の条件です。EPGStation のルールとは別に動きます。</div>
            <v-btn size="small" variant="tonal" class="mb-3" to="/rule" aria-label="ルール一覧で EDCB の自動予約を編集">ルール一覧で編集・コピーする</v-btn>

            <div v-if="data !== null && data.autoAdds.length === 0" class="text-body-2 text-medium-emphasis">EPG 自動予約はありません</div>
            <ul v-if="data !== null" class="autoadd-list">
                <li v-for="row in rows" :key="row.item.id" class="autoadd-item">
                    <div class="d-flex flex-wrap align-center ga-1">
                        <span class="autoadd-title">{{ row.view.title }}</span>
                        <v-chip v-for="flag in row.view.flags" :key="flag" size="x-small" variant="flat" color="grey">{{ flag }}</v-chip>
                    </div>
                    <div class="text-caption text-medium-emphasis">
                        予約 {{ row.item.addCount }} 件 ・ 優先度 {{ row.item.priority }}
                        <template v-if="row.view.methods.length > 0"> ・ {{ row.view.methods.join('・') }}</template>
                        <template v-if="row.view.conditions.length > 0"> ・ {{ row.view.conditions.join('・') }}</template>
                    </div>
                    <div v-if="row.item.note" class="text-caption text-medium-emphasis">メモ: {{ row.item.note }}</div>
                    <details v-if="row.item.notKeyword !== ''" class="text-caption mt-1">
                        <summary>除外キーワード ({{ row.item.notKeyword.length }} 文字)</summary>
                        <div class="not-keyword">{{ row.item.notKeyword }}</div>
                    </details>
                </li>
            </ul>
            <v-btn v-if="hasMore === true" size="small" variant="text" v-on:click="showAll = true">すべて表示 ({{ data?.autoAdds.length }} 件)</v-btn>

            <template v-if="data !== null && data.manualAdds.length > 0">
                <div class="text-subtitle-2 mt-3 mb-1">曜日・時刻を指定する自動予約</div>
                <ul class="autoadd-list">
                    <li v-for="item in data.manualAdds" :key="item.id" class="autoadd-item">
                        <div class="autoadd-title">{{ item.title }}</div>
                        <div class="text-caption text-medium-emphasis">{{ describeManual(item) }}</div>
                    </li>
                </ul>
            </template>
        </v-card-text>
    </v-card>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import { isOfflineStartup } from '@/util/OfflineStartup';
import { describeEdcbAutoAdd, describeEdcbManualAdd, EdcbAutoAddView, shouldShowEdcbInfoPanels } from '@/util/EdcbViewUtil';
import { Component, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

/** 最初に出す件数。多いときは「すべて表示」で開く */
const AUTO_ADD_LIMIT = 15;

interface AutoAddRow {
    item: apid.EdcbAutoAddItem;
    view: EdcbAutoAddView;
}

/**
 * EDCB の自動予約の欄 (EDCB 連携ページ)。EPG 自動予約 (キーワード・除外・条件の数・予約した件数・優先度) と、
 * 曜日・時刻を指定する自動予約を出す。edcb.allowControl が true のときだけ出す。取得に失敗したら欄を出さない
 */
@Component({})
class EdcbAutoAddsPanel extends Vue {
    private apiModel: IEdcbApiModel = container.get<IEdcbApiModel>('IEdcbApiModel');

    public visible: boolean = false;
    public data: apid.EdcbAutoAdds | null = null;
    public showAll: boolean = false;

    get rows(): AutoAddRow[] {
        const all = this.data?.autoAdds ?? [];
        const shown = this.showAll === true ? all : all.slice(0, AUTO_ADD_LIMIT);

        return shown.map(item => ({ item, view: describeEdcbAutoAdd(item) }));
    }

    get hasMore(): boolean {
        return this.showAll === false && (this.data?.autoAdds.length ?? 0) > AUTO_ADD_LIMIT;
    }

    public describeManual(item: apid.EdcbManualAddItem): string {
        return describeEdcbManualAdd(item);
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
}

export default toNative(EdcbAutoAddsPanel);
</script>

<style lang="sass" scoped>
.autoadd-list
    list-style: none
    padding: 0
    margin: 0

.autoadd-item
    padding: 6px 0
    border-top: 1px solid rgba(128, 128, 128, 0.2)

.autoadd-title
    min-width: 0
    overflow-wrap: anywhere
    font-size: 0.9rem

.not-keyword
    margin-top: 4px
    padding: 6px
    border-radius: 4px
    background: rgba(128, 128, 128, 0.12)
    overflow-wrap: anywhere
    max-height: 160px
    overflow: auto
</style>
