<template>
    <div class="new-programs-widget px-2 pb-2">
        <WidgetStatus v-if="status !== 'ready'" :state="status" :message="message"></WidgetStatus>
        <ul v-else class="new-programs-list" aria-label="放送予定の新番組">
            <li v-for="item in items" :key="item.key" class="new-programs-row">
                <div class="new-programs-text">
                    <div class="new-programs-title">{{ item.title }}</div>
                    <div class="new-programs-meta">{{ item.meta }}</div>
                </div>
                <div class="new-programs-actions">
                    <v-btn size="small" variant="tonal" color="primary" prepend-icon="mdi-playlist-plus" v-on:click="openRuleDraft(item)">
                        ルールの下書き
                    </v-btn>
                    <v-btn v-if="item.seriesId !== null" size="small" variant="text" v-on:click="gotoSeries(item.seriesId)">
                        シリーズ
                    </v-btn>
                </div>
            </li>
        </ul>
    </div>
</template>

<script lang="ts">
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import container from '@/model/ModelContainer';
import ISeriesApiModel, { NewProgramCandidate } from '@/model/api/series/ISeriesApiModel';
import DateUtil from '@/util/DateUtil';
import Util from '@/util/Util';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import { NewProgramsSettings } from './widgetSettings';

interface NewProgramRow {
    key: string;
    title: string;
    keyword: string;
    channelId: number;
    seriesId: number | null;
    meta: string;
}

/**
 * 新番組ウィジェット (C5)。保存済みの番組表・放送回から出した候補を表示する。
 * 「ルールの下書き」は既存の検索画面 (ルール作成) を検索語と局を入れて開くだけで、ルールは作らない。
 * 利用者が内容を確認して保存する
 */
@Component({
    components: {
        WidgetStatus,
    },
})
class NewProgramsWidget extends Vue {
    @Prop({ required: true })
    public settings!: NewProgramsSettings;

    public status: 'loading' | 'ready' | 'empty' | 'error' = 'loading';
    public message: string = '';
    public items: NewProgramRow[] = [];

    private seriesApiModel: ISeriesApiModel = container.get<ISeriesApiModel>('ISeriesApiModel');

    public created(): void {
        void this.fetchData();
    }

    @Watch('settings', { deep: true })
    public onSettingsChanged(): void {
        void this.fetchData();
    }

    public async fetchData(): Promise<void> {
        this.status = 'loading';
        try {
            const list = await this.seriesApiModel.getNewPrograms();
            const rows = list.items.slice(0, this.settings.limit).map(x => NewProgramsWidget.toRow(x));
            this.items = rows;
            this.status = rows.length === 0 ? 'empty' : 'ready';
            this.message = rows.length === 0 ? '放送予定の新番組はありません' : '';
        } catch (err) {
            console.error(err);
            this.items = [];
            this.status = 'error';
            this.message = '新番組を取得できませんでした';
        }
    }

    /**
     * 候補 1 件を表示用の行にする (局名が引けないときは局不明と出す)
     */
    private static toRow(x: NewProgramCandidate): NewProgramRow {
        const time = DateUtil.format(DateUtil.getJaDate(new Date(x.startAt)), 'MM/dd(w) hh:mm');
        const channel = x.channelName ?? '局不明';
        return {
            key: `${x.channelId}-${x.startAt}-${x.title}`,
            title: x.title,
            keyword: x.keyword,
            channelId: x.channelId,
            seriesId: x.seriesId,
            meta: `${time} ・ ${channel}`,
        };
    }

    /**
     * 既存の検索画面をルール作成のモードで開く (検索語と局を入れる)。保存はしない
     */
    public openRuleDraft(item: NewProgramRow): void {
        Util.move(this.$router, {
            path: '/search',
            query: { newRule: '1', keyword: item.keyword, channelId: String(item.channelId) },
        });
    }

    public gotoSeries(seriesId: number): void {
        Util.move(this.$router, { path: `/series/${seriesId}` });
    }
}

export default toNative(NewProgramsWidget);
</script>

<style scoped>
.new-programs-list {
    list-style: none;
    padding: 0;
    margin: 0;
}
.new-programs-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
    padding: 6px 0;
    border-bottom: 1px solid rgba(var(--v-border-color), 0.12);
}
.new-programs-text {
    flex: 1 1 160px;
    min-width: 0;
}
.new-programs-title {
    font-weight: 600;
    overflow-wrap: anywhere;
}
.new-programs-meta {
    font-size: 0.8125rem;
    opacity: 0.75;
    overflow-wrap: anywhere;
}
.new-programs-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
}
</style>
