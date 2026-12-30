<template>
    <div class="on-air pa-2">
        <template v-if="items.length > 0">
            <!-- カードのグリッド (既定)。幅に応じて 1〜3 列 (列数は .on-air の幅で決める) -->
            <div v-if="compact === false" class="on-air-grid">
                <v-card
                    v-for="item in items"
                    :key="item.display.channelId"
                    class="on-air-card"
                    role="button"
                    tabindex="0"
                    :aria-label="`${item.display.channelName} を視聴`"
                    v-on:click="openStreamSelector(item.schedule.channel)"
                    v-on:keydown.enter.self="openStreamSelector(item.schedule.channel)"
                >
                    <div class="card-head">
                        <div class="channel-head" v-on:click="openGuideProgramDialog(item.schedule, $event)">
                            <img v-if="typeof item.display.logoSrc !== 'undefined' && failedLogos[item.display.logoSrc] !== true" :src="item.display.logoSrc" class="channel-logo" v-on:error="onLogoError(item.display.logoSrc)" />
                            <div class="channel-name text-subtitle-2 font-weight-black">{{ item.display.channelName }}</div>
                        </div>
                        <v-btn
                            icon
                            variant="text"
                            size="x-small"
                            :title="isPinned(item.display.channelId) === true ? 'ピン留めを解除' : 'ピン留めする'"
                            v-on:click.stop="togglePin(item.display.channelId)"
                        >
                            <v-icon size="small">{{ isPinned(item.display.channelId) === true ? 'mdi-pin' : 'mdi-pin-outline' }}</v-icon>
                        </v-btn>
                    </div>

                    <div v-if="showToru === true && item.schedule.programs.length > 0" class="toru-line">
                        <ToruBadge :item="getToruItem(item.schedule.programs[0])" :hideUnavailable="false"></ToruBadge>
                    </div>

                    <div class="program-name text-subtitle-1 font-weight-bold">{{ item.display.name }}</div>
                    <div v-if="item.display.time.length > 0" class="text-caption text-medium-emphasis program-time">
                        {{ item.display.time }}
                        <span v-if="item.schedule.programs.length > 0">・ 進捗 {{ Math.round(item.display.digestibility) }}%</span>
                    </div>
                    <v-progress-linear buffer-value="100" :model-value="item.display.digestibility" height="4" color="primary" class="my-2"></v-progress-linear>

                    <div v-if="getNextProgram(item) !== null" class="next-program text-caption">
                        <span class="next-label">NEXT ▶</span>
                        <span class="next-name">{{ getNextProgram(item)?.name }}</span>
                        <span class="next-time text-medium-emphasis">{{ formatNextTime(getNextProgram(item)) }}</span>
                    </div>
                </v-card>
            </div>

            <!-- コンパクト表示 (1 列の一覧。端末ごとの設定で切り替える) -->
            <v-card v-else class="mx-auto pa-4 on-air-compact" max-width="800">
                <div v-for="item in items" v-bind:key="item.display.channelId" v-on:click="openStreamSelector(item.schedule.channel)">
                    <div class="py-2" style="cursor: pointer">
                        <div class="d-flex align-center mb-1">
                            <div v-on:click="openGuideProgramDialog(item.schedule, $event)" class="d-flex align-center flex-grow-1 channel-head">
                                <img v-if="typeof item.display.logoSrc !== 'undefined' && failedLogos[item.display.logoSrc] !== true" :src="item.display.logoSrc" height="24" class="pr-2" v-on:error="onLogoError(item.display.logoSrc)" />
                                <div class="pt-1 text-subtitle-1 font-weight-black channel-name">{{ item.display.channelName }}</div>
                            </div>
                            <v-btn
                                icon
                                variant="text"
                                size="x-small"
                                :title="isPinned(item.display.channelId) === true ? 'ピン留めを解除' : 'ピン留めする'"
                                v-on:click.stop="togglePin(item.display.channelId)"
                            >
                                <v-icon size="small">{{ isPinned(item.display.channelId) === true ? 'mdi-pin' : 'mdi-pin-outline' }}</v-icon>
                            </v-btn>
                        </div>
                        <div v-if="showToru === true && item.schedule.programs.length > 0" class="mb-1">
                            <ToruBadge :item="getToruItem(item.schedule.programs[0])" :compact="true" :hideUnavailable="false"></ToruBadge>
                        </div>
                        <div v-if="item.display.time.length > 0" class="text-caption font-weight-light">{{ item.display.time }}</div>
                        <div class="mb-1 text-subtitle-2">
                            {{ item.display.name }}
                        </div>
                        <div v-if="typeof item.display.description !== 'undefined'" class="text-body-2 font-weight-light">{{ item.display.description }}</div>

                        <div class="pt-3">
                            <v-progress-linear buffer-value="100" :model-value="item.display.digestibility"></v-progress-linear>
                        </div>
                    </div>
                </div>
            </v-card>
        </template>
    </div>
</template>

<script lang="ts">
import ToruBadge from '@/components/toru/ToruBadge.vue';
import { ToruCountItem } from '@/model/api/toru/ToruTypes';
import container from '@/model/ModelContainer';
import IGuideProgramDialogState, { ProgramDialogOpenOption } from '@/model/state/guide/IGuideProgramDialogState';
import { ReserveStateItemIndex } from '@/model/state/guide/IGuideReserveUtil';
import IOnAirSelectStreamState from '@/model/state/onair/IOnAirSelectStreamState';
import IOnAirState, { OnAirDisplayData } from '@/model/state/onair/IOnAirState';
import IToruState from '@/model/state/toru/IToruState';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import DateUtil from '@/util/DateUtil';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

@Component({
    components: {
        ToruBadge,
    },
})
class OnAirCard extends Vue {
    @Prop({ required: true })
    public items!: OnAirDisplayData[];

    @Prop({ required: true })
    public reserveIndex!: ReserveStateItemIndex;

    // コンパクト表示 (1 列の一覧) にするか。既定はカードのグリッド
    @Prop({ type: Boolean, default: false })
    public compact!: boolean;

    // トル数を出すか (トル数機能が無効なときは親が false にする)
    @Prop({ type: Boolean, default: true })
    public showToru!: boolean;

    private streamSelectDialog: IOnAirSelectStreamState = container.get<IOnAirSelectStreamState>('IOnAirSelectStreamState');
    private dialogState: IGuideProgramDialogState = container.get<IGuideProgramDialogState>('IGuideProgramDialogState');
    private onAirState: IOnAirState = container.get<IOnAirState>('IOnAirState');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private toruState: IToruState = container.get<IToruState>('IToruState');

    // トル数が届いたら再描画する (共有キャッシュは Vue の監視対象外のため、通知で番号を進める)
    public toruRevision: number = 0;

    // 読み込めなかったロゴ。壊れた画像のアイコンを出さないために img 自体を外す
    public failedLogos: { [src: string]: boolean } = {};

    public onLogoError(src: string | undefined): void {
        if (typeof src !== 'undefined') {
            this.failedLogos[src] = true;
        }
    }

    public created(): void {
        this.toruState.addChangeListener(this.onToruChanged);
    }

    public beforeUnmount(): void {
        this.toruState.removeChangeListener(this.onToruChanged);
    }

    public onToruChanged(): void {
        this.toruRevision++;
    }

    /**
     * 番組のトル数 (未取得・番組なしは undefined。0 トルとは区別する)
     * @param program: apid.ScheduleProgramItem | undefined
     * @return ToruCountItem | undefined
     */
    public getToruItem(program: apid.ScheduleProgramItem | undefined): ToruCountItem | undefined {
        void this.toruRevision;
        return typeof program === 'undefined' ? undefined : this.toruState.getCount(program.id);
    }

    /**
     * 次の番組 (サーバー応答に含まれていれば返す。無ければ null)
     * @param item: OnAirDisplayData
     * @return apid.ScheduleProgramItem | null
     */
    public getNextProgram(item: OnAirDisplayData): apid.ScheduleProgramItem | null {
        return item.schedule.programs.length < 2 ? null : item.schedule.programs[1];
    }

    /**
     * 次の番組の時刻 (「hh:mm ~ hh:mm」。終了時刻が未定のときは「hh:mm ~ (終了未定)」)
     * @param program: apid.ScheduleProgramItem | null
     * @return string
     */
    public formatNextTime(program: apid.ScheduleProgramItem | null): string {
        if (program === null) return '';
        const startAt = DateUtil.format(DateUtil.getJaDate(new Date(program.startAt)), 'hh:mm');
        if (program.isDurationUndefined === true) return `${startAt} ~ (終了未定)`;
        return `${startAt} ~ ${DateUtil.format(DateUtil.getJaDate(new Date(program.endAt)), 'hh:mm')}`;
    }

    public isPinned(channelId: apid.ChannelId): boolean {
        return this.onAirState.getPinnedChannelIds().includes(channelId);
    }

    /**
     * ピン留めの追加・解除 (視聴画面のチャンネル一覧と同じ設定を編集する)
     * @param channelId: apid.ChannelId
     */
    public togglePin(channelId: apid.ChannelId): void {
        const pinnedIds = [...this.onAirState.getPinnedChannelIds()];
        const index = pinnedIds.indexOf(channelId);
        if (index === -1) {
            pinnedIds.push(channelId);
        } else {
            pinnedIds.splice(index, 1);
        }

        this.setting.tmp.pinnedChannelIds = pinnedIds;
        this.setting.save();
    }

    public openGuideProgramDialog(schedule: apid.Schedule, e: Event): void {
        e.stopPropagation();

        // EPG が取れていない放送局は番組情報が無いのでダイアログを出さない
        // (クリックはカード側のストリーム選択へ委ねる)
        if (schedule.programs.length === 0) {
            this.openStreamSelector(schedule.channel);

            return;
        }

        const option: ProgramDialogOpenOption = {
            channel: schedule.channel,
            program: schedule.programs[0],
        };
        if (typeof this.reserveIndex[schedule.programs[0].id] !== 'undefined') {
            option.reserve = {
                type: this.reserveIndex[schedule.programs[0].id].type,
                reserveId: this.reserveIndex[schedule.programs[0].id].item.reserveId,
                ruleId: this.reserveIndex[schedule.programs[0].id].item.ruleId,
            };
        }

        this.dialogState.open(option);
    }

    /**
     * ストリーム選択ダイアログを開く
     * @param channelItem: apid.ScheduleChannleItem
     */
    public openStreamSelector(channelItem: apid.ScheduleChannleItem): void {
        this.streamSelectDialog.open(channelItem);
    }
}

export default toNative(OnAirCard);
</script>

<style lang="sass" scoped>
// 幅に応じた列数 (.on-air の幅で決める。360px は 1 列、768px 付近は 2 列、1280px 付近は 3 列)
.on-air
    container-type: inline-size

.on-air-grid
    display: grid
    grid-template-columns: minmax(0, 1fr)
    gap: 12px
    max-width: 1200px
    margin: 0 auto

@container (min-width: 600px)
    .on-air-grid
        grid-template-columns: repeat(2, minmax(0, 1fr))

@container (min-width: 960px)
    .on-air-grid
        grid-template-columns: repeat(3, minmax(0, 1fr))

.on-air-card
    display: flex
    flex-direction: column
    min-width: 0
    padding: 12px
    cursor: pointer
    &:focus-visible
        outline: 2px solid rgb(var(--v-theme-primary))
        outline-offset: 2px

.card-head
    display: flex
    align-items: center
    gap: 4px
    min-width: 0

.channel-head
    display: flex
    align-items: center
    gap: 8px
    flex: 1 1 auto
    min-width: 0
    cursor: pointer

.channel-logo
    height: 24px
    width: auto
    max-width: 50%
    object-fit: contain
    flex: 0 0 auto

.channel-name
    min-width: 0
    overflow: hidden
    text-overflow: ellipsis
    white-space: nowrap

.toru-line
    margin-top: 6px

// 番組名は 2 行まで。長い題名で他のカードの高さを揃えたまま溢れないようにする
.program-name
    margin-top: 8px
    line-height: 1.35
    display: -webkit-box
    -webkit-line-clamp: 2
    -webkit-box-orient: vertical
    overflow: hidden
    overflow-wrap: anywhere

.program-time
    overflow-wrap: anywhere

// 次の番組は下端に置き、同じ行のカードの高さが揃うようにする
.next-program
    margin-top: auto
    padding-top: 6px
    border-top: thin solid rgba(var(--v-border-color), var(--v-border-opacity))
    display: flex
    align-items: baseline
    gap: 6px
    min-width: 0
    white-space: nowrap

.next-label
    flex: 0 0 auto
    font-weight: 700
    color: rgb(var(--v-theme-primary))

.next-name
    min-width: 0
    overflow: hidden
    text-overflow: ellipsis

.next-time
    flex: 0 0 auto
</style>
