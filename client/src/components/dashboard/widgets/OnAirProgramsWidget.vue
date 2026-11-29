<template>
    <div class="onair-widget px-2 pb-2">
        <WidgetStatus v-if="status !== 'ready'" :state="status" :message="message"></WidgetStatus>
        <v-list v-else lines="two" density="compact" class="py-0">
            <v-list-item v-for="row in rows" :key="row.key" class="px-2" v-on:click="gotoOnAir">
                <v-list-item-title class="text-body-2 onair-name">{{ row.programName }}</v-list-item-title>
                <v-list-item-subtitle class="text-caption">{{ row.channelName }} ・ {{ row.timeText }}</v-list-item-subtitle>
            </v-list-item>
        </v-list>
    </div>
</template>

<script lang="ts">
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import { matchesChannelType } from '@/components/dashboard/widgets/widgetScheduleFlags';
import container from '@/model/ModelContainer';
import IScheduleApiModel from '@/model/api/schedule/IScheduleApiModel';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import DateUtil from '@/util/DateUtil';
import Util from '@/util/Util';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../../api';
import { OnAirProgramsSettings } from './widgetSettings';

interface OnAirRow {
    key: string;
    channelName: string;
    programName: string;
    timeText: string;
}

/**
 * 放送中の番組ウィジェット: 放送中の番組を放送波・ジャンルで絞って出す
 * 放送中の番組は socket.io の EIT[p/f] 更新で入れ替わるため、同じ通知で取り直す
 */
@Component({
    components: {
        WidgetStatus,
    },
})
class OnAirProgramsWidget extends Vue {
    @Prop({ required: true })
    public settings!: OnAirProgramsSettings;

    public status: 'loading' | 'ready' | 'empty' | 'error' = 'loading';
    public message: string = '';
    public rows: OnAirRow[] = [];

    private scheduleApiModel: IScheduleApiModel = container.get<IScheduleApiModel>('IScheduleApiModel');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');

    public created(): void {
        void this.fetchData();
    }

    @Watch('settings', { deep: true })
    public onSettingsChanged(): void {
        void this.fetchData();
    }

    /**
     * 放送中の番組を取得し、放送波とジャンルで絞る
     */
    public async fetchData(): Promise<void> {
        this.status = 'loading';
        const isHalfWidth = this.setting.getSavedValue().isHalfWidthDisplayed;
        try {
            const schedules = await this.scheduleApiModel.getScheduleOnAir({ isHalfWidth });
            const rows: OnAirRow[] = [];
            for (const schedule of schedules) {
                if (matchesChannelType(this.settings.channelType, schedule.channel) === false) {
                    continue;
                }
                const program = schedule.programs.find(p => this.matchesGenre(p));
                if (program === undefined) {
                    continue;
                }
                rows.push(this.createRow(schedule.channel, program));
                if (rows.length >= this.settings.limit) {
                    break;
                }
            }

            this.rows = rows;
            this.status = rows.length === 0 ? 'empty' : 'ready';
            this.message = rows.length === 0 ? '条件に合う放送中の番組はありません' : '';
        } catch (err) {
            console.error(err);
            this.rows = [];
            this.status = 'error';
            this.message = '放送中の番組を取得できませんでした';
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

    private createRow(channel: apid.ScheduleChannleItem, program: apid.ScheduleProgramItem): OnAirRow {
        return {
            key: `${channel.id}-${program.id}`,
            channelName: channel.name,
            programName: program.name,
            timeText: `${DateUtil.format(DateUtil.getJaDate(new Date(program.startAt)), 'hh:mm')} ~ ${DateUtil.format(
                DateUtil.getJaDate(new Date(program.endAt)),
                'hh:mm',
            )}`,
        };
    }

    public gotoOnAir(): void {
        Util.move(this.$router, { path: '/onair' });
    }
}

export default toNative(OnAirProgramsWidget);
</script>
