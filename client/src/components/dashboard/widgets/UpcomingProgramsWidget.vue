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
        <WidgetStatus v-if="status === 'ready' && rows.length === 0" state="empty" message="この放送波の放送予定の番組はありません"></WidgetStatus>
        <v-list v-else-if="status === 'ready'" lines="two" density="compact" class="py-0">
            <v-list-item v-for="row in rows" :key="row.key" class="px-2 schedule-row" v-on:click="gotoGuide">
                <template #prepend>
                    <span class="schedule-logo" aria-hidden="true">
                        <img v-if="row.logoSrc !== null" :src="row.logoSrc" loading="lazy" decoding="async" alt="" class="schedule-logo__img">
                        <v-icon v-else size="18" class="schedule-logo__fallback">mdi-television</v-icon>
                    </span>
                </template>
                <v-list-item-title class="text-body-2 schedule-name">{{ row.programName }}</v-list-item-title>
                <v-list-item-subtitle class="text-caption">{{ channelLabel(row) }} ・ {{ row.timeText }}</v-list-item-subtitle>
            </v-list-item>
        </v-list>
    </div>
</template>

<script lang="ts">
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import {
    BROADCAST_WAVE_LABELS,
    BROADCAST_WAVE_TAB_ORDER,
    createBroadcastWaveFlags,
    getBroadcastWaveGroup,
    matchesChannelType,
} from '@/components/dashboard/widgets/widgetScheduleFlags';
import { isNonProgramTitle, isDisplayableScheduleService, isUpcomingProgramInRange, mergeSameProgramRows } from '@/components/dashboard/widgets/widgetScheduleFilter';
import container from '@/model/ModelContainer';
import IScheduleApiModel from '@/model/api/schedule/IScheduleApiModel';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import DateUtil from '@/util/DateUtil';
import Util from '@/util/Util';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../../api';
import { ChannelTypeFilter, UpcomingProgramsSettings } from './widgetSettings';

interface ScheduleRow {
    key: string;
    logoSrc: string | null;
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

    public status: 'loading' | 'ready' | 'empty' | 'error' = 'loading';
    public message: string = '';
    /** 絞り込み前 (件数制限前) の全行。タブの件数と切り替えに使う */
    public allRows: ScheduleRow[] = [];
    public selectedTab: ChannelTypeFilter = 'all';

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
        document.addEventListener('visibilitychange', this.onVisibilityChanged);
        this.refreshTimer = window.setInterval(this.onRefreshTimer, REFRESH_INTERVAL_MS);
        void this.fetchData();
    }

    public beforeUnmount(): void {
        this.isDestroyed = true;
        this.refreshRequested = false;
        this.requestGeneration += 1;
        this.socketIoModel.offUpdateProgram(this.onScheduleUpdated);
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

    /** 選択中のタブに合う行を、件数制限までに絞って出す */
    public get rows(): ScheduleRow[] {
        const selected = this.tabs.length === 0 ? 'all' : this.selectedTab;
        const rows = selected === 'all' ? this.allRows : this.allRows.filter((row) => row.wave === selected);

        return rows.slice(0, this.settings.limit);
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
        this.status = 'loading';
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
                        logoSrc: schedule.channel.hasLogoData === true ? `./api/channels/${schedule.channel.id}/logo` : null,
                        channelName: schedule.channel.name,
                        programName: program.name,
                        startAt: program.startAt,
                        endAt: program.endAt,
                        channelCount: 1,
                        wave: getBroadcastWaveGroup(schedule.channel),
                        timeText: `${DateUtil.format(DateUtil.getJaDate(new Date(program.startAt)), 'MM/dd hh:mm')}`,
                    });
                }
            }

            rows.sort((a, b) => a.startAt - b.startAt);
            const mergedRows = mergeSameProgramRows(rows);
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

    public gotoGuide(): void {
        Util.move(this.$router, { path: '/guide' });
    }
}

export default toNative(UpcomingProgramsWidget);
</script>

<style lang="sass" scoped>
// 局ロゴを左に置く。ロゴが無い局は汎用アイコンで同じ幅を保つ (行の文字位置をそろえる)
.schedule-row
    min-height: 56px
    border-radius: 10px
    margin-bottom: 2px
    @media (hover: none)
        &:hover
            background: transparent
.schedule-logo
    display: inline-flex
    align-items: center
    justify-content: center
    flex: 0 0 auto
    width: 36px
    height: 36px
    margin-right: 8px
    border-radius: 8px
    background: rgb(var(--v-theme-surface-variant))
    overflow: hidden
    &__img
        width: 100%
        height: 100%
        object-fit: contain
    &__fallback
        opacity: 0.6
.schedule-tab__count
    margin-left: 4px
    opacity: 0.7
    font-size: 0.7rem
.schedule-name
    white-space: normal
    display: -webkit-box
    -webkit-line-clamp: 2
    -webkit-box-orient: vertical
    overflow: hidden
    overflow-wrap: anywhere
</style>
