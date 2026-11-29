<template>
    <div class="saved-search-widget px-2 pb-2">
        <WidgetStatus v-if="status !== 'ready'" :state="status" :message="message"></WidgetStatus>
        <div v-else class="d-flex flex-wrap ga-2">
            <v-btn
                v-for="item in items"
                :key="item.id"
                variant="outlined"
                size="small"
                :prepend-icon="item.isPinned === true ? 'mdi-pin' : 'mdi-magnify'"
                class="saved-search-button"
                v-on:click="apply(item)"
            >
                {{ item.name }}
            </v-btn>
        </div>
    </div>
</template>

<script lang="ts">
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import container from '@/model/ModelContainer';
import ISavedSearchApiModel from '@/model/api/savedSearch/ISavedSearchApiModel';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import { isFeatureEnabled } from '@/util/FeatureFlags';
import Util from '@/util/Util';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../../api';
import { SavedSearchesSettings } from './widgetSettings';

/**
 * 保存済み検索ウィジェット: 登録済みの検索条件を並べ、押すと録画済みの検索結果へ移動する
 * (録画済み画面の保存検索と同じ遷移。条件の作成・編集は録画済み画面で行う)
 * featureFlags.advancedSearch が無効なら取得せず「機能が無効」と表示する。
 */
@Component({
    components: {
        WidgetStatus,
    },
})
class SavedSearchesWidget extends Vue {
    @Prop({ required: true })
    public settings!: SavedSearchesSettings;

    public status: 'loading' | 'ready' | 'empty' | 'disabled' | 'error' = 'loading';
    public message: string = '';
    public items: apid.SavedSearchItem[] = [];

    private savedSearchApiModel: ISavedSearchApiModel = container.get<ISavedSearchApiModel>('ISavedSearchApiModel');
    private serverConfigModel: IServerConfigModel = container.get<IServerConfigModel>('IServerConfigModel');

    public created(): void {
        void this.fetchData();
    }

    @Watch('settings', { deep: true })
    public onSettingsChanged(): void {
        this.applyFilter();
    }

    private allItems: apid.SavedSearchItem[] = [];

    /**
     * 保存検索の一覧を取得する (ピン留めを先頭にした既存の並び順をそのまま使う)
     */
    public async fetchData(): Promise<void> {
        if (isFeatureEnabled(this.serverConfigModel.getConfig(), 'advancedSearch') === false) {
            this.items = [];
            this.status = 'disabled';
            this.message = '保存済み検索は無効のため利用できません';
            return;
        }

        this.status = 'loading';
        try {
            const result = await this.savedSearchApiModel.gets(0, SavedSearchesWidget.FETCH_LIMIT);
            this.allItems = result.items;
            this.applyFilter();
        } catch (err) {
            console.error(err);
            this.allItems = [];
            this.items = [];
            this.status = 'error';
            this.message = '保存済みの検索を取得できませんでした';
        }
    }

    /**
     * ピン留めのみ・件数の設定を反映する
     */
    private applyFilter(): void {
        const filtered = this.settings.pinnedOnly === true ? this.allItems.filter(i => i.isPinned === true) : this.allItems;
        this.items = filtered.slice(0, this.settings.limit);
        this.status = this.items.length === 0 ? 'empty' : 'ready';
        this.message = this.items.length === 0 ? '保存済みの検索はありません' : '';
    }

    /**
     * 保存された条件 (JSON) を録画済み画面のクエリとして開く。壊れた条件は何もしない
     */
    public apply(item: apid.SavedSearchItem): void {
        let query: Record<string, unknown>;
        try {
            const parsed: unknown = JSON.parse(item.query);
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
                return;
            }
            query = parsed as Record<string, unknown>;
        } catch (err) {
            console.error(err);
            return;
        }

        Util.move(this.$router, { path: '/recorded', query: query as Record<string, string> });
    }
}

namespace SavedSearchesWidget {
    export const FETCH_LIMIT = 50;
}

export default toNative(SavedSearchesWidget);
</script>
