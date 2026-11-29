<template>
    <div class="followed-series-widget px-2 pb-2">
        <WidgetStatus v-if="status !== 'ready'" :state="status" :message="message"></WidgetStatus>
        <v-list v-else density="compact" class="py-0">
            <v-list-item v-for="item in items" :key="item.id" :title="item.title" :subtitle="`${item.unwatchedCount} 件未視聴 ・ 録画 ${item.recordedCount} 件`" class="px-2" :to="`/series/${item.id}`"></v-list-item>
        </v-list>
        <div v-if="status === 'empty'" class="text-center pb-2"><v-btn size="small" variant="text" to="/series">シリーズを選ぶ</v-btn></div>
    </div>
</template>

<script lang="ts">
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import container from '@/model/ModelContainer';
import ISeriesApiModel, { SeriesListItem } from '@/model/api/series/ISeriesApiModel';
import { FollowedSeriesSettings } from './widgetSettings';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';

@Component({ components: { WidgetStatus } })
class FollowedSeriesWidget extends Vue {
    @Prop({ required: true }) public settings!: FollowedSeriesSettings;
    public status: 'loading' | 'ready' | 'empty' | 'error' = 'loading';
    public message = '';
    public items: SeriesListItem[] = [];
    private api = container.get<ISeriesApiModel>('ISeriesApiModel');
    public created(): void { void this.fetchData(); }
    @Watch('settings', { deep: true }) public onSettingsChanged(): void { void this.fetchData(); }
    public async fetchData(): Promise<void> {
        const ids = [...new Set(this.settings.seriesIds)].filter(id => Number.isSafeInteger(id) && id > 0).slice(0, 100);
        if (ids.length === 0) { this.items = []; this.status = 'empty'; this.message = '編集から表示するシリーズを選択してください'; return; }
        this.status = 'loading';
        try {
            const result = await this.api.list({ limit: 1000, sort: 'updatedAt', order: 'desc' });
            const byId = new Map(result.items.map(item => [item.id, item]));
            this.items = ids.map(id => byId.get(id)).filter((item): item is SeriesListItem => item !== undefined).slice(0, this.settings.limit);
            this.status = this.items.length === 0 ? 'empty' : 'ready';
            this.message = this.items.length === 0 ? '選択したシリーズが見つかりません。編集から選び直してください' : '';
        } catch (error) { console.error(error); this.items = []; this.status = 'error'; this.message = 'シリーズを取得できませんでした'; }
    }
}
export default toNative(FollowedSeriesWidget);
</script>
