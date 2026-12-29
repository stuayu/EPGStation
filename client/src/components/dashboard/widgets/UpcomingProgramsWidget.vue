<template>
    <div class="schedule-widget px-2 pb-2">
        <WidgetStatus v-if="status !== 'ready'" :state="status" :message="message"></WidgetStatus>
        <v-tabs
            v-if="status !== 'loading' && tabs.length > 2"
            v-model="selectedTab"
            density="compact"
            show-arrows
            class="schedule-tabs"
            aria-label="放送波で絞り込む"
        >
            <v-tab v-for="tab in tabs" :key="tab.value" :value="tab.value" class="text-caption px-3">
                {{ tab.title }}<span class="schedule-tab__count">{{ tab.count }}</span>
            </v-tab>
        </v-tabs>
        <WidgetStatus v-if="status === 'ready' && visibleRows.length === 0" state="empty" message="この放送波の放送予定の番組はありません"></WidgetStatus>
        <div v-else-if="status === 'ready'" class="schedule-timeline">
            <section v-for="group in groups" :key="group.day" :aria-label="group.label">
                <h3 class="schedule-day">{{ group.label }}</h3>
                <ul class="schedule-list">
                    <li v-for="row in group.rows" :key="row.key">
                        <button type="button" class="schedule-row" @click="gotoProgram(row)">
                            <span class="schedule-time">{{ row.timeText }}</span>
                            <span class="schedule-main">
                                <span class="schedule-name">{{ row.programName }}</span>
                                <span class="schedule-meta">
                                    <span>{{ channelLabel(row) }}</span>
                                    <span v-if="row.reserveLabel !== null" class="schedule-reserve">{{ row.reserveLabel }}</span>
                                    <span v-if="countsEnabled" class="schedule-count">{{ countLabel(row) }}</span>
                                </span>
                            </span>
                        </button>
                    </li>
                </ul>
            </section>
            <div v-if="visibleRows.length > previewCount" class="schedule-more">
                <v-btn size="small" variant="text" color="primary" min-height="42" :aria-expanded="expanded" @click="expanded = !expanded">
                    {{ expanded ? '折りたたむ' : 'すべて見る' }}
                </v-btn>
                <v-btn v-if="expanded && visibleRows.length > settings.limit" size="small" variant="text" min-height="42" @click="gotoGuide">番組表を開く</v-btn>
            </div>
        </div>
    </div>
</template>

<script lang="ts">
import { compareStationScale } from '../../../../../src/util/StationScaleUtil';
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import {
    BROADCAST_WAVE_LABELS,
    BROADCAST_WAVE_TAB_ORDER,
    createBroadcastWaveFlags,
    getBroadcastWaveGroup,
    matchesChannelType,
} from '@/components/dashboard/widgets/widgetScheduleFlags';
import { isNonProgramTitle, isDisplayableScheduleService, isUpcomingProgramInRange } from '@/components/dashboard/widgets/widgetScheduleFilter';
import container from '@/model/ModelContainer';
import IScheduleApiModel from '@/model/api/schedule/IScheduleApiModel';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import DateUtil from '@/util/DateUtil';
import IToruState from '@/model/state/toru/IToruState';
import { upcomingGroups } from './upcomingProgramPresentation';
import Util from '@/util/Util';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../../api';
import { ChannelTypeFilter, UpcomingProgramsSettings } from './widgetSettings';

interface ScheduleRow {
    key: string;
    programIds: apid.ProgramId[];
    channelId: apid.ChannelId;
    channelType: string;
    channelName: string;
    programName: string;
    startAt: number;
    endAt: number;
    /** 同じ番組をまとめた局数 (1 なら単独) */
    channelCount: number;
    wave: ChannelTypeFilter | null;
    timeText: string;
}

const HOUR_MS = 60 * 60 * 1000;
const REFRESH_INTERVAL_MS = 60 * 1000;
const PREVIEW_ROWS = 5;
const MAX_TORU_LOOKUPS = 250;

/**
 * 放送予定の番組ウィジェット: これから放送される番組を期間・放送波・ジャンルで絞って時刻順に出す
 */
@Component({
    components: {
        WidgetStatus,
    },
})
class UpcomingProgramsWidget extends Vue {
    @Prop({ required: true })
    public settings!: UpcomingProgramsSettings;

    @Prop({ default: null })
    public dashboardData!: apid.DashboardData | null;

    public expanded: boolean = false;
    public toruRevision: number = 0;

    public status: 'loading' | 'ready' | 'empty' | 'error' = 'loading';
    public message: string = '';
    /** 絞り込み前 (件数制限前) の全行。タブの件数と切り替えに使う */
    public allRows: ScheduleRow[] = [];
    public selectedTab: ChannelTypeFilter = 'all';

    private toruState: IToruState = container.get<IToruState>('IToruState');
    private scheduleApiModel: IScheduleApiModel = container.get<IScheduleApiModel>('IScheduleApiModel');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    private refreshTimer: number | null = null;
    private requestGeneration: number = 0;
    private isFetching: boolean = false;
    private refreshRequested: boolean = false;
    private isDestroyed: boolean = false;

    public created(): void {
        this.isDestroyed = false;
        this.socketIoModel.onUpdateProgram(this.onScheduleUpdated);
        this.toruState.addChangeListener(this.onToruChanged);
        document.addEventListener('visibilitychange', this.onVisibilityChanged);
        this.refreshTimer = window.setInterval(this.onRefreshTimer, REFRESH_INTERVAL_MS);
        void this.fetchData();
    }

    public beforeUnmount(): void {
        this.isDestroyed = true;
        this.refreshRequested = false;
        this.requestGeneration += 1;
        this.socketIoModel.offUpdateProgram(this.onScheduleUpdated);
        this.toruState.removeChangeListener(this.onToruChanged);
        document.removeEventListener('visibilitychange', this.onVisibilityChanged);
        if (this.refreshTimer !== null) {
            window.clearInterval(this.refreshTimer);
            this.refreshTimer = null;
        }
    }

    /**
     * 放送波タブ。設定で放送波を 1 つに絞っているときは出さない。
     * 「すべて」の次に、予定のある放送波だけを件数つきで並べる
     */
    public get tabs(): { value: ChannelTypeFilter; title: string; count: number }[] {
        if (this.settings.channelType !== 'all') {
            return [];
        }
        const tabs: { value: ChannelTypeFilter; title: string; count: number }[] = [
            { value: 'all', title: 'すべて', count: this.allRows.length },
        ];
        for (const wave of BROADCAST_WAVE_TAB_ORDER) {
            const count = this.allRows.filter((row) => row.wave === wave).length;
            if (count > 0) {
                tabs.push({ value: wave, title: BROADCAST_WAVE_LABELS[wave], count });
            }
        }

        return tabs;
    }

    public get visibleRows(): ScheduleRow[] {
        const selected = this.tabs.length === 0 ? 'all' : this.selectedTab;
        return selected === 'all' ? this.allRows : this.allRows.filter(row => row.wave === selected);
    }

    public get previewCount(): number {
        return Math.min(PREVIEW_ROWS, this.settings.limit);
    }

    public get countsEnabled(): boolean {
        void this.toruRevision;
        return this.toruState.isEnabled();
    }

    public get groups() {
        void this.toruRevision;
        const reserved = new Map<apid.ProgramId, string>();
        for (const item of this.dashboardData?.upcomingReserves.reserves ?? []) {
            if (item.programId === undefined || item.isSkip) continue;
            const label = item.isConflict ? '予約競合' : '予約済み';
            if (label === '予約済み' || !reserved.has(item.programId)) reserved.set(item.programId, label);
        }
        const view = this.visibleRows.map(row => {
            let current: number | null = null;
            let previous: number | null = null;
            const labels: string[] = [];
            for (const id of row.programIds) {
                const label = reserved.get(id);
                if (label !== undefined) labels.push(label);
                if (!this.countsEnabled) continue;
                const count = this.toruState.getCount(id);
                if (count === undefined || !Number.isFinite(count.count) || count.count < 0) continue;
                if (count.stale || this.toruState.isStale(id)) previous = Math.max(previous ?? 0, count.count);
                else current = Math.max(current ?? 0, count.count);
            }
            return {
                ...row,
                toruCount: current ?? previous,
                toruStale: current === null && previous !== null,
                reserveLabel: labels.includes('予約済み') ? '予約済み' : labels[0] ?? null,
            };
        });
        return upcomingGroups(view, this.settings.sortBy, this.expanded ? this.settings.limit : this.previewCount, Date.now());
    }

    public countLabel(row: { toruCount: number | null; toruStale: boolean }): string {
        if (row.toruCount === null) return 'トル未取得';
        return `${row.toruStale ? '旧 ' : ''}${row.toruCount}トル`;
    }

    public onToruChanged(ids: apid.ProgramId[]): void {
        const changed = new Set(ids);
        if (this.allRows.some(row => row.programIds.some(id => changed.has(id)))) this.toruRevision++;
    }

    @Watch('selectedTab')
    public onTabChanged(): void {
        this.expanded = false;
        void this.fetchVisibleCounts();
    }

    private async fetchVisibleCounts(): Promise<void> {
        if (this.isDestroyed || this.visibleRows.length === 0) return;
        try {
            await this.toruState.fetchStatus();
            if (this.isDestroyed) return;
            this.toruRevision++;
            const ids = Array.from(new Set(this.visibleRows.flatMap(row => row.programIds))).slice(0, MAX_TORU_LOOKUPS);
            if (this.toruState.isEnabled() && ids.length > 0) await this.toruState.fetchCounts(ids);
        } catch {
            // トル数は付加情報。未取得でも放送予定を表示する。
        }
    }

    public onScheduleUpdated(): void {
        void this.fetchData();
    }

    public onVisibilityChanged(): void {
        if (document.visibilityState === 'visible') {
            void this.fetchData();
        }
    }

    public onRefreshTimer(): void {
        if (document.visibilityState === 'visible') {
            void this.fetchData();
        }
    }

    @Watch('settings', { deep: true })
    public onSettingsChanged(): void {
        void this.fetchData();
    }

    /**
     * 今から期間内の番組表を取得し、放送波・ジャンルで絞って時刻順に並べる
     */
    public async fetchData(): Promise<void> {
        const requestGeneration = ++this.requestGeneration;
        if (this.isFetching === true) {
            this.refreshRequested = true;
            return;
        }

        this.isFetching = true;
        if (this.allRows.length === 0) this.status = 'loading';
        try {
            const isHalfWidth = this.setting.getSavedValue().isHalfWidthDisplayed;
            const now = Date.now();
            const rangeEnd = now + this.settings.hours * HOUR_MS;
            const schedules = await this.scheduleApiModel.getSchedules({
                ...createBroadcastWaveFlags(this.settings.channelType),
                startAt: now,
                endAt: rangeEnd,
                isHalfWidth,
            } as apid.ScheduleOption);

            if (this.isDestroyed || requestGeneration !== this.requestGeneration) {
                return;
            }

            const receivedAt = Date.now();
            const rows: ScheduleRow[] = [];
            for (const schedule of schedules) {
                if (isDisplayableScheduleService(schedule.channel) === false) {
                    continue;
                }
                if (matchesChannelType(this.settings.channelType, schedule.channel) === false) {
                    continue;
                }
                for (const program of schedule.programs) {
                    if (
                        isUpcomingProgramInRange(program, receivedAt, rangeEnd) === false ||
                        isNonProgramTitle(program.name) === true ||
                        this.matchesGenre(program) === false
                    ) {
                        continue;
                    }
                    rows.push({
                        key: `${schedule.channel.id}-${program.id}`,
                        programIds: [program.id],
                        channelId: schedule.channel.id,
                        channelType: schedule.channel.channelType,
                        channelName: schedule.channel.name,
                        programName: program.name,
                        startAt: program.startAt,
                        endAt: program.endAt,
                        channelCount: 1,
                        wave: getBroadcastWaveGroup(schedule.channel),
                        timeText: `${DateUtil.format(DateUtil.getJaDate(new Date(program.startAt)), 'hh:mm')}`,
                    });
                }
            }

            rows.sort((a, b) => a.startAt - b.startAt);
            const bySimulcast = new Map<string, ScheduleRow>();
            const stations = new Map(schedules.map(schedule => [schedule.channel.id, schedule.channel]));
            for (const row of rows) {
                const key = JSON.stringify([row.wave, row.programName, row.startAt, row.endAt]);
                const first = bySimulcast.get(key);
                if (first) {
                    first.channelCount++;
                    first.programIds.push(...row.programIds);
                    // 表示するのは、受信できる中で一番大規模な局
                    if (compareStationScale(stations.get(row.channelId), stations.get(first.channelId)) < 0) {
                        first.key = row.key;
                        first.channelId = row.channelId;
                        first.channelType = row.channelType;
                        first.channelName = row.channelName;
                    }
                } else {
                    bySimulcast.set(key, row);
                }
            }
            const mergedRows = [...bySimulcast.values()];
            if (this.isDestroyed || requestGeneration !== this.requestGeneration) {
                return;
            }
            this.allRows = mergedRows;
            // 選んでいた放送波に予定が無くなったら「すべて」へ戻す
            if (this.selectedTab !== 'all' && this.tabs.some((tab) => tab.value === this.selectedTab) === false) {
                this.selectedTab = 'all';
            }
            this.status = mergedRows.length === 0 ? 'empty' : 'ready';
            this.message = mergedRows.length === 0 ? '条件に合う放送予定の番組はありません' : '';
            void this.fetchVisibleCounts();
        } catch (err) {
            if (this.isDestroyed || requestGeneration !== this.requestGeneration) {
                return;
            }
            console.error(err);
            this.allRows = [];
            this.status = 'error';
            this.message = '放送予定の番組を取得できませんでした';
        } finally {
            this.isFetching = false;
            if (this.refreshRequested === true && this.isDestroyed === false) {
                this.refreshRequested = false;
                void this.fetchData();
            }
        }
    }

    /**
     * 局名の表示。まとめた番組は「先頭の局名 ほか N 局」にする
     */
    public channelLabel(row: ScheduleRow): string {
        return row.channelCount > 1 ? `${row.channelName} ほか ${row.channelCount - 1} 局` : row.channelName;
    }

    /**
     * ジャンル (第 1 / 第 2) の絞り込み。-1 は全ジャンル
     */
    private matchesGenre(program: apid.ScheduleProgramItem): boolean {
        if (this.settings.genre < 0) {
            return true;
        }

        return program.genre1 === this.settings.genre || program.genre2 === this.settings.genre;
    }

    public gotoProgram(row: ScheduleRow): void {
        const query: Record<string, string> = {
            time: DateUtil.format(DateUtil.getJaDate(new Date(row.startAt)), 'YYMMddhh'),
            programId: String(row.programIds[0]),
        };
        if (this.setting.getSavedValue().isEnableDisplayForEachBroadcastWave === true) query.type = row.channelType;
        void Util.move(this.$router, { path: '/guide', query });
    }

    public gotoGuide(): void {
        Util.move(this.$router, { path: '/guide' });
    }
}

export default toNative(UpcomingProgramsWidget);
</script>

<style lang="sass" scoped>
.schedule-day
    font-size: .82rem
    font-weight: 700
    margin: .4rem .35rem .12rem
.schedule-list
    list-style: none
    padding: 0
.schedule-row
    width: 100%
    min-width: 0
    min-height: 48px
    display: grid
    grid-template-columns: 3.2rem minmax(0, 1fr)
    gap: .35rem
    align-items: start
    text-align: start
    padding: .38rem .4rem
    border-radius: .45rem
    &:focus-visible
        outline: 2px solid rgb(var(--v-theme-primary))
        outline-offset: -2px
    @media (hover: hover)
        &:hover
            background: rgb(var(--v-theme-surface-variant))
.schedule-time
    font-variant-numeric: tabular-nums
    font-weight: 700
    font-size: .83rem
.schedule-main
    display: grid
    gap: .15rem
    min-width: 0
.schedule-meta
    display: flex
    flex-wrap: wrap
    column-gap: .45rem
    font-size: .72rem
    overflow-wrap: anywhere
.schedule-reserve
    color: rgb(var(--v-theme-primary))
    font-weight: 600
.schedule-count
    white-space: nowrap
.schedule-more
    display: flex
    flex-wrap: wrap
    gap: .15rem
    justify-content: flex-end
.schedule-tab__count
    margin-left: 4px
    opacity: .7
    font-size: .7rem
.schedule-name
    font-size: .86rem
    line-height: 1.3
    font-weight: 600
    overflow-wrap: anywhere
</style>
