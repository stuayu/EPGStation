<template>
    <div class="view-ranking-widget px-2 pb-2">
        <WidgetStatus v-if="status !== 'ready'" :state="status" :message="message"></WidgetStatus>
        <v-list v-else density="compact" lines="two" aria-label="視聴数ランキング">
            <v-list-item
                v-for="item in items"
                :key="item.recordedId"
                :title="item.title"
                :subtitle="item.subtitle"
                :disabled="!item.openable"
                :aria-label="`${item.rank}位、${item.title}、視聴完了 ${item.viewCount} 回`"
                @click="gotoRecordedDetail(item)"
            >
                <template #prepend>
                    <span class="view-ranking-widget__rank text-body-2 font-weight-bold mr-3">{{ item.rank }}</span>
                </template>
                <template #append>
                    <span class="text-body-2 text-medium-emphasis">{{ item.viewCount }} 回</span>
                </template>
            </v-list-item>
        </v-list>
    </div>
</template>

<script lang="ts">
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import container from '@/model/ModelContainer';
import IVideoApiModel from '@/model/api/video/IVideoApiModel';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import Util from '@/util/Util';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../../api';
import { ViewRankingSettings } from './widgetSettings';

/** 一覧に出す 1 行分の表示値 */
interface ViewRankingRow {
    rank: number;
    recordedId: apid.RecordedId;
    // 録画が残っているときだけ詳細を開ける
    openable: boolean;
    title: string;
    subtitle: string;
    viewCount: number;
}

/**
 * 視聴数ランキングウィジェット: 録画ごとの視聴完了回数で並べる。
 * 回数と録画情報だけを API から受け取り、誰が見たかは扱わない。
 * 視聴履歴機能が無効なら取得せず「機能が無効」と出す (視聴履歴 API は 404 を返す)。
 */
@Component({
    components: {
        WidgetStatus,
    },
})
class ViewRankingWidget extends Vue {
    @Prop({ required: true })
    public settings!: ViewRankingSettings;

    public status: 'loading' | 'ready' | 'empty' | 'disabled' | 'error' = 'loading';
    public message: string = '';
    public items: ViewRankingRow[] = [];

    private requestId = 0;
    private videoApiModel: IVideoApiModel = container.get<IVideoApiModel>('IVideoApiModel');
    private settingStorage: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');

    public created(): void {
        void this.fetchData();
    }

    public beforeUnmount(): void {
        this.requestId++;
    }

    @Watch('settings', { deep: true })
    public onSettingsChanged(): void {
        void this.fetchData();
    }

    /**
     * 設定の件数でランキングを取得する。古い要求の応答は捨てる
     */
    public async fetchData(): Promise<void> {
        const requestId = ++this.requestId;
        this.status = 'loading';
        const isHalfWidth = this.settingStorage.getSavedValue().isHalfWidthDisplayed;

        try {
            const ranking = await this.videoApiModel.getWatchViewRanking({
                offset: 0,
                limit: this.settings.limit,
                isHalfWidth,
            });
            if (requestId !== this.requestId) return;
            this.items = ranking.records.map(record => ({
                rank: record.rank,
                recordedId: record.recordedId,
                openable: record.recorded !== null,
                title: record.recorded?.name ?? '(削除された録画)',
                subtitle: this.subtitleOf(record),
                viewCount: record.viewCount,
            }));
            this.status = this.items.length === 0 ? 'empty' : 'ready';
            this.message = this.items.length === 0 ? '視聴が完了した録画はありません' : '';
        } catch (err: any) {
            if (requestId !== this.requestId) return;
            this.items = [];
            if (err?.response?.status === 404) {
                this.status = 'disabled';
                this.message = '視聴履歴は無効のため利用できません';
                return;
            }
            console.error(err);
            this.status = 'error';
            this.message = '視聴数ランキングを取得できませんでした';
        }
    }

    /**
     * 副題: シリーズ名があり番組名と違うときだけ出す (同じ文字列を二度出さない)
     */
    private subtitleOf(record: apid.WatchViewRankingItem): string {
        const name = record.recorded?.name ?? '';
        const seriesTitle = record.recorded?.series?.seriesTitle ?? '';
        return seriesTitle.length > 0 && seriesTitle !== name ? seriesTitle : '';
    }

    public gotoRecordedDetail(item: ViewRankingRow): void {
        if (item.openable === false) return;
        Util.move(this.$router, { path: `/recorded/detail/${item.recordedId.toString(10)}` });
    }
}

export default toNative(ViewRankingWidget);

</script>
