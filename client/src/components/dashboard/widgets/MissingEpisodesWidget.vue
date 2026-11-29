<template>
    <div class="missing-episode-widget px-2 pb-2">
        <WidgetStatus v-if="status !== 'ready'" :state="status" :message="message"></WidgetStatus>
        <v-list v-else lines="two" density="compact">
            <v-list-item v-for="alert in alerts" :key="alert.seriesId" v-on:click="gotoSeries(alert.seriesId)">
                <v-list-item-title>{{ alert.title }}</v-list-item-title>
                <v-list-item-subtitle>欠番 {{ alert.missingCount }} 件 (再放送候補あり)</v-list-item-subtitle>
            </v-list-item>
        </v-list>
    </div>
</template>

<script lang="ts">
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import container from '@/model/ModelContainer';
import ISeriesApiModel from '@/model/api/series/ISeriesApiModel';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import { isFeatureEnabled } from '@/util/FeatureFlags';
import Util from '@/util/Util';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import { MissingEpisodesSettings } from './widgetSettings';

interface MissingEpisodeAlert {
    seriesId: number;
    title: string;
    missingCount: number;
}

/**
 * 録り逃しアラートウィジェット
 * featureFlags.seriesLibrary が無効なら取得せず「機能が無効」と表示する。
 * シリーズ横断の欠番 API が無いため、直近更新のシリーズだけを順に調べる (旧ホーム画面のカードと同じ方式)
 */
@Component({
    components: {
        WidgetStatus,
    },
})
class MissingEpisodesWidget extends Vue {
    @Prop({ required: true })
    public settings!: MissingEpisodesSettings;

    public status: 'loading' | 'ready' | 'empty' | 'disabled' | 'error' = 'loading';
    public message: string = '';
    public alerts: MissingEpisodeAlert[] = [];

    private seriesApiModel: ISeriesApiModel = container.get<ISeriesApiModel>('ISeriesApiModel');
    private serverConfigModel: IServerConfigModel = container.get<IServerConfigModel>('IServerConfigModel');

    public created(): void {
        void this.fetchData();
    }

    @Watch('settings', { deep: true })
    public onSettingsChanged(): void {
        void this.fetchData();
    }

    /**
     * 欠番のあるシリーズを集める。件数に達した時点で打ち切る
     */
    public async fetchData(): Promise<void> {
        if (isFeatureEnabled(this.serverConfigModel.getConfig(), 'seriesLibrary') === false) {
            this.alerts = [];
            this.status = 'disabled';
            this.message = 'シリーズ機能が無効のため利用できません';
            return;
        }

        this.status = 'loading';
        try {
            const list = await this.seriesApiModel.list({ offset: 0, limit: MissingEpisodesWidget.SCAN_SERIES_LIMIT });
            const results: MissingEpisodeAlert[] = [];

            for (const series of list.items) {
                try {
                    const proposals = await this.seriesApiModel.getMissingEpisodeProposals(series.id);
                    if (proposals.length > 0) {
                        results.push({ seriesId: series.id, title: series.title, missingCount: proposals.length });
                    }
                } catch (err) {
                    // 1 シリーズの取得失敗で全体を止めない
                    console.error(err);
                }

                if (results.length >= this.settings.limit) {
                    break;
                }
            }

            this.alerts = results;
            this.status = results.length === 0 ? 'empty' : 'ready';
            this.message = results.length === 0 ? '欠番はありません' : '';
        } catch (err) {
            console.error(err);
            this.alerts = [];
            this.status = 'error';
            this.message = '録り逃しを確認できませんでした';
        }
    }

    public gotoSeries(seriesId: number): void {
        Util.move(this.$router, { path: `/series/${seriesId}` });
    }
}

namespace MissingEpisodesWidget {
    export const SCAN_SERIES_LIMIT = 15;
}

export default toNative(MissingEpisodesWidget);
</script>
