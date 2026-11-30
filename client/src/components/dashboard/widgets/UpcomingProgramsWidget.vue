<template>
    <div class="schedule-widget px-2 pb-2">
        <WidgetStatus v-if="status !== 'ready'" :state="status" :message="message"></WidgetStatus>
        <v-list v-else lines="two" density="compact" class="py-0">
            <v-list-item v-for="row in rows" :key="row.key" class="px-2 schedule-row" v-on:click="gotoGuide">
                <template #prepend>
                    <span class="schedule-logo" aria-hidden="true">
                        <img v-if="row.logoSrc !== null" :src="row.logoSrc" loading="lazy" decoding="async" alt="" class="schedule-logo__img">
                        <v-icon v-else size="18" class="schedule-logo__fallback">mdi-television</v-icon>
                    </span>
                </template>
                <v-list-item-title class="text-body-2 schedule-name">{{ row.programName }}</v-list-item-title>
                <v-list-item-subtitle class="text-caption">{{ row.channelName }} ・ {{ row.timeText }}</v-list-item-subtitle>
            </v-list-item>
        </v-list>
    </div>
</template>

<script lang="ts">
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import { createBroadcastWaveFlags, matchesChannelType } from '@/components/dashboard/widgets/widgetScheduleFlags';
import { isNonProgramTitle, isDisplayableScheduleService, isUpcomingProgramInRange } from '@/components/dashboard/widgets/widgetScheduleFilter';
import container from '@/model/ModelContainer';
import IScheduleApiModel from '@/model/api/schedule/IScheduleApiModel';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import DateUtil from '@/util/DateUtil';
import Util from '@/util/Util';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../../api';
import { UpcomingProgramsSettings } from './widgetSettings';

interface ScheduleRow {
    key: string;
    logoSrc: string | null;
    channelName: string;
    programName: string;
    startAt: number;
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
    public rows: ScheduleRow[] = [];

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
                        timeText: `${DateUtil.format(DateUtil.getJaDate(new Date(program.startAt)), 'MM/dd hh:mm')}`,
                    });
                }
            }

            rows.sort((a, b) => a.startAt - b.startAt);
            if (this.isDestroyed || requestGeneration !== this.requestGeneration) {
                return;
            }
            this.rows = rows.slice(0, this.settings.limit);
            this.status = this.rows.length === 0 ? 'empty' : 'ready';
            this.message = this.rows.length === 0 ? '条件に合う放送予定の番組はありません' : '';
        } catch (err) {
            if (this.isDestroyed || requestGeneration !== this.requestGeneration) {
                return;
            }
            console.error(err);
            this.rows = [];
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
.schedule-name
    white-space: normal
    display: -webkit-box
    -webkit-line-clamp: 2
    -webkit-box-orient: vertical
    overflow: hidden
    overflow-wrap: anywhere
</style>
