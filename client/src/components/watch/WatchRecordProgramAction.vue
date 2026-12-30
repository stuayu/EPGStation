<template>
    <div class="watch-record-program-action">
        <!-- 録画予約: 既存の番組詳細ダイアログ (ProgramDialog) を開く。予約・取り消しはダイアログの操作で行う -->
        <v-btn
            block
            variant="tonal"
            color="primary"
            class="record-button"
            prepend-icon="mdi-record-circle-outline"
            :disabled="program === null || isLoading === true"
            :loading="isLoading === true"
            data-testid="watch-record-program"
            v-on:click="openDialog"
        >
            この番組を録画
        </v-btn>
        <div v-if="program === null && isLoading === false" class="text-caption status">番組情報を取得できないため、録画の予約はできません</div>
        <div v-else-if="reserve !== null" class="text-caption status" data-testid="watch-record-reserved">録画予約済み</div>
        <!-- 録画が始まっていれば、録画を頭から見られる画面へ移る (視聴中の配信は止まる。利用者がこのボタンを押したときだけ移る) -->
        <v-btn
            v-if="recordedId !== null"
            block
            variant="outlined"
            color="primary"
            class="follow-button"
            prepend-icon="mdi-play-circle-outline"
            data-testid="watch-follow-recording"
            v-on:click="gotoRecording"
        >
            録画を追いかけ再生
        </v-btn>
    </div>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import IGuideProgramDialogState, { ProgramDialogReseveItem } from '@/model/state/guide/IGuideProgramDialogState';
import IGuideReserveUtil from '@/model/state/guide/IGuideReserveUtil';
import IRecordingApiModel from '@/model/api/recording/IRecordingApiModel';
import IScheduleApiModel from '@/model/api/schedule/IScheduleApiModel';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import { findAiringProgram, findRecordingIdOfProgram } from '@/util/WatchProgramRecordUtil';
import Util from '@/util/Util';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

/**
 * ライブ視聴画面の「この番組を録画」と、録画中の追いかけ再生への導線。
 * 番組情報の取得・予約状態の確認だけを行い、再生には触らない (映像の再生成は起こさない)
 */
@Component({})
class WatchRecordProgramAction extends Vue {
    /** 視聴中の放送局 */
    @Prop({ required: true })
    public channelId!: apid.ChannelId;

    /** 視聴中の番組の開始時刻 (ストリーム情報)。無いときは現在時刻の放送中番組を使う */
    @Prop({ required: false, default: null })
    public startAt!: apid.UnixtimeMS | null;

    /** 番組情報を取り直すたびに増やす。増えたら予約・録画の状態を取り直す */
    @Prop({ required: false, default: 0 })
    public refreshKey!: number;

    public program: apid.ScheduleProgramItem | null = null;
    public channel: apid.ScheduleChannleItem | null = null;
    public reserve: ProgramDialogReseveItem | null = null;
    /** 録画中のときの録画 ID (追いかけ再生の遷移先) */
    public recordedId: apid.RecordedId | null = null;
    public isLoading: boolean = false;

    private dialogState: IGuideProgramDialogState = container.get<IGuideProgramDialogState>('IGuideProgramDialogState');
    private scheduleApi: IScheduleApiModel = container.get<IScheduleApiModel>('IScheduleApiModel');
    private reserveUtil: IGuideReserveUtil = container.get<IGuideReserveUtil>('IGuideReserveUtil');
    private recordingApi: IRecordingApiModel = container.get<IRecordingApiModel>('IRecordingApiModel');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');

    /** 取り直しの世代。古い応答を捨てるため (視聴する放送局・番組が変わったとき) */
    private generation: number = 0;

    public created(): void {
        void this.refresh();
    }

    /** 取り直すきっかけ (放送局・番組の開始時刻・更新回数のどれかが変わったら) */
    get targetKey(): string {
        return `${this.channelId}-${this.startAt ?? 'now'}-${this.refreshKey}`;
    }

    @Watch('targetKey')
    public onTargetChanged(): void {
        void this.refresh();
    }

    /** ダイアログを閉じたら (予約・取り消しをしたかもしれないので) 状態を取り直す */
    @Watch('dialogState.isOpen')
    public onDialogStateChanged(isOpen: boolean, wasOpen: boolean): void {
        if (isOpen === false && wasOpen === true) void this.refresh();
    }

    /**
     * 放送中の番組・予約状態・録画中かを取り直す。失敗しても視聴は続ける (ボタンを出さないだけ)
     */
    public async refresh(): Promise<void> {
        const generation = ++this.generation;
        const isHalfWidth = this.setting.getSavedValue().isHalfWidthDisplayed;
        const now = Date.now();
        this.isLoading = true;
        try {
            const schedules = await this.scheduleApi.getChannelSchedule({
                channelId: this.channelId,
                startAt: this.startAt ?? now,
                days: 1,
                isHalfWidth,
            });
            if (generation !== this.generation) return;
            const schedule = schedules.find(item => item.channel.id === this.channelId) ?? schedules[0];
            const program = findAiringProgram(schedule?.programs ?? [], this.startAt, now);
            this.program = program;
            this.channel = schedule?.channel ?? null;
            if (program === null) {
                this.reserve = null;
                this.recordedId = null;
                return;
            }

            const reserveIndex = await this.reserveUtil.getReserveIndex({ startAt: now, endAt: now + 3600 * 1000 });
            if (generation !== this.generation) return;
            const state = reserveIndex[program.id];
            this.reserve =
                typeof state === 'undefined'
                    ? null
                    : {
                          type: state.type,
                          reserveId: state.item.reserveId,
                          ...(typeof state.item.ruleId === 'undefined' ? {} : { ruleId: state.item.ruleId }),
                      };

            const recording = await this.recordingApi.gets({ isHalfWidth, offset: 0, limit: 100 });
            if (generation !== this.generation) return;
            this.recordedId = findRecordingIdOfProgram(recording.records, program.id);
        } catch (err) {
            if (generation !== this.generation) return;
            console.error(err);
            this.program = null;
            this.reserve = null;
            this.recordedId = null;
        } finally {
            if (generation === this.generation) this.isLoading = false;
        }
    }

    /**
     * 既存の番組詳細ダイアログを、視聴中の番組で開く (同時放送の候補は、ダイアログが自分で取る)
     */
    public openDialog(): void {
        if (this.program === null) return;
        this.dialogState.open({
            channel: this.channel,
            program: this.program,
            ...(this.reserve === null ? {} : { reserve: this.reserve }),
        });
    }

    /** 録画の詳細 (視聴の選択あり) へ移る。視聴中の配信はここで止まる */
    public gotoRecording(): void {
        if (this.recordedId === null) return;
        void Util.move(this.$router, { path: `/recorded/detail/${this.recordedId.toString(10)}` });
    }
}

export default toNative(WatchRecordProgramAction);
</script>

<style lang="sass" scoped>
.watch-record-program-action
    display: flex
    flex-direction: column
    gap: 8px

    .record-button,
    .follow-button
        min-height: 44px

    .status
        color: var(--watch-fg-dim)
</style>
