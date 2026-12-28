<template>
    <v-main>
        <TitleBar title="今期の番組"></TitleBar>
        <v-container>
            <div class="d-flex align-center ga-2 flex-wrap mb-2">
                <v-select
                    v-model="selectedKey"
                    :items="seasonItems"
                    item-title="title"
                    item-value="key"
                    label="クール"
                    density="compact"
                    hide-details
                    style="flex: 1 1 200px; max-width: 260px"
                    v-on:update:model-value="onSeasonChanged"
                ></v-select>
                <span class="text-caption text-grey">放送曜日・時刻は日本時間。深夜は前日の曜日の 24 時台以降に並べています</span>
            </div>

            <div v-if="isLoading && calendar === null" class="d-flex justify-center py-8">
                <v-progress-circular indeterminate color="grey"></v-progress-circular>
            </div>

            <template v-else-if="calendar !== null">
                <v-alert v-if="totalCount === 0" type="info" density="compact" variant="tonal">
                    このクールのシリーズがありません。録画や作品辞書の取り込みで、シリーズとクールが登録されると表示されます。
                </v-alert>

                <section v-for="day in calendar.days" :key="day.weekday" class="season-day mb-4">
                    <h2 class="text-subtitle-1 font-weight-bold mb-2">
                        {{ weekdayLabel(day.weekday) }}曜日
                        <span class="text-caption text-grey ml-1">{{ day.entries.length }} 件</span>
                    </h2>
                    <div v-if="day.entries.length === 0" class="text-caption text-grey">放送はありません</div>
                    <div v-else class="season-grid">
                        <v-card v-for="entry in day.entries" :key="entry.seriesId" height="100%" class="d-flex flex-column" :to="`/series/${entry.seriesId}`">
                            <SeasonCalendarCard :entry="entry"></SeasonCalendarCard>
                        </v-card>
                    </div>
                </section>

                <section v-if="calendar.unknownChannel.length > 0" class="season-day mb-4">
                    <h2 class="text-subtitle-1 font-weight-bold mb-1">
                        局不明
                        <span class="text-caption text-grey ml-1">{{ calendar.unknownChannel.length }} 件</span>
                    </h2>
                    <p class="text-caption text-grey mb-2">放送局を特定できない、または放送予定が保存されていない番組です。ほかの局の番組とは合わせていません。</p>
                    <div class="season-grid">
                        <v-card v-for="entry in calendar.unknownChannel" :key="entry.seriesId" height="100%" class="d-flex flex-column" :to="`/series/${entry.seriesId}`">
                            <SeasonCalendarCard :entry="entry"></SeasonCalendarCard>
                        </v-card>
                    </div>
                </section>
            </template>
        </v-container>
    </v-main>
</template>

<script lang="ts">
import SeasonCalendarCard from '@/components/series/SeasonCalendarCard.vue';
import TitleBar from '@/components/titleBar/TitleBar.vue';
import container from '@/model/ModelContainer';
import ISeriesApiModel, { SeasonCalendar } from '@/model/api/series/ISeriesApiModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import SeriesDisplay from '@/util/SeriesDisplay';
import { Component, Vue, toNative } from 'vue-facing-decorator';

const WEEKDAY_LABELS = ['月', '火', '水', '木', '金', '土', '日'];

@Component({ components: { TitleBar, SeasonCalendarCard } })
class SeriesSeason extends Vue {
    public isLoading: boolean = false;
    public calendar: SeasonCalendar | null = null;
    public selectedKey: string | null = null;
    public seasonItems: { key: string; title: string }[] = [];

    private api = container.get<ISeriesApiModel>('ISeriesApiModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    // 季節を素早く切り替えたときに古い応答で上書きしないための番号
    private requestSeq: number = 0;

    get totalCount(): number {
        if (this.calendar === null) return 0;
        return this.calendar.days.reduce((n, d) => n + d.entries.length, 0) + this.calendar.unknownChannel.length;
    }

    public async created(): Promise<void> {
        await this.loadSeasonList();
        await this.fetchCalendar();
    }

    public weekdayLabel(weekday: number): string {
        return WEEKDAY_LABELS[weekday] ?? '';
    }

    public async onSeasonChanged(): Promise<void> {
        const item = this.seasonItems.find(x => x.key === this.selectedKey);
        if (!item) return;
        const [year, name] = item.key.split('-');
        await this.fetchCalendar(Number(year), name);
    }

    private async loadSeasonList(): Promise<void> {
        try {
            const seasons = await this.api.listSeasons();
            this.seasonItems = seasons.map(x => ({
                key: `${x.seasonYear}-${x.seasonName}`,
                title: `${x.seasonYear}年${SeriesDisplay.seasonLabel(x.seasonName)}`,
            }));
        } catch (err) {
            this.snackbarState.open({ color: 'error', text: 'クールの一覧を取得できませんでした' });
            console.error(err);
        }
    }

    private async fetchCalendar(seasonYear?: number, seasonName?: string): Promise<void> {
        const seq = ++this.requestSeq;
        this.isLoading = true;
        try {
            const result = await this.api.getSeasonCalendar(seasonYear, seasonName);
            if (seq !== this.requestSeq) return;
            this.calendar = result;
            const key = `${result.season.seasonYear}-${result.season.seasonName}`;
            this.selectedKey = key;
            if (!this.seasonItems.some(x => x.key === key)) {
                this.seasonItems = [
                    { key, title: `${result.season.seasonYear}年${SeriesDisplay.seasonLabel(result.season.seasonName)}` },
                    ...this.seasonItems,
                ];
            }
        } catch (err) {
            if (seq !== this.requestSeq) return;
            this.snackbarState.open({ color: 'error', text: '今期の番組を取得できませんでした' });
            console.error(err);
        } finally {
            if (seq === this.requestSeq) this.isLoading = false;
        }
    }
}

export default toNative(SeriesSeason);
</script>

<style scoped>
.season-grid {
    display: grid;
    /* 360px の幅では 1 列、広い幅では 240px 以上の列を並べる */
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr));
    gap: 12px;
}
</style>
