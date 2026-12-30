<template>
    <v-card class="ranking-item-card mb-2">
        <div class="d-flex align-stretch">
            <div v-if="rank !== null" class="rank" :class="rank <= 3 ? `rank-${rank}` : ''" :aria-label="`${rank}位`">{{ rank }}</div>
            <div class="flex-grow-1 min-w-0 pa-3">
                <div class="d-flex align-center ga-2 text-caption text-medium-emphasis">
                    <img v-if="logoSrc !== null" :src="logoSrc" class="channel-logo" alt="" @error="logoFailed = true" />
                    <span>{{ channelName }}・{{ timeText }}</span>
                </div>
                <div class="text-subtitle-1 font-weight-bold program-name">{{ item.program.name }}</div>
                <div class="d-flex align-end ga-3 mt-1">
                    <div class="d-flex flex-wrap align-center ga-2 flex-grow-1 min-w-0">
                        <span v-if="levelLabel" class="text-caption font-weight-bold" :class="levelClass">{{ levelLabel }}</span>
                        <span v-if="ratioText" class="text-caption text-medium-emphasis">{{ ratioText }}</span>
                        <v-chip v-if="item.toru && item.toru.stale" size="x-small" variant="outlined">古い可能性</v-chip>
                        <ReserveStatusChip v-if="rowReservation.summary !== null" :summary="rowReservation.summary"></ReserveStatusChip>
                        <v-chip v-if="rowReservation.edcb" size="small" color="primary" variant="tonal">EDCB予約済み</v-chip>
                        <span v-if="onAirNow" class="text-caption text-success">放送中</span>
                    </div>
                    <div class="toru-box">
                        <span class="toru-number">{{ countText }}</span>
                        <span class="toru-unit">トル</span>
                    </div>
                </div>
                <v-btn
                    v-if="hasBroadcasts"
                    size="small"
                    variant="text"
                    class="mt-1 px-1"
                    :append-icon="isExpanded ? 'mdi-chevron-up' : 'mdi-chevron-down'"
                    :aria-expanded="isExpanded"
                    @click="isExpanded = !isExpanded"
                >
                    同時放送 {{ item.broadcasts?.length }} 局
                </v-btn>
                <div v-if="hasBroadcasts && isExpanded" class="broadcast-details mt-2">
                    <div v-for="broadcast in item.broadcasts" :key="broadcast.program.id" class="broadcast-row text-caption">
                        <span>{{ broadcastChannelName(broadcast.program.channelId) }}・{{ broadcastTimeText(broadcast.program.startAt, broadcast.program.endAt) }}</span>
                        <ToruBadge :item="broadcast.toru" :compact="true"></ToruBadge>
                        <ReserveStatusChip
                            v-if="broadcastReservation(broadcast).summary !== null"
                            :summary="broadcastReservation(broadcast).summary"
                        ></ReserveStatusChip>
                        <v-chip v-if="broadcastReservation(broadcast).edcb" size="x-small" color="primary" variant="tonal">EDCB予約済み</v-chip>
                        <v-btn size="x-small" variant="text" color="primary" :aria-label="`${broadcastChannelName(broadcast.program.channelId)} の詳細・予約`" @click="$emit('detail', item, broadcast)">詳細・予約</v-btn>
                    </div>
                </div>
            </div>
        </div>
        <v-divider></v-divider>
        <div class="d-flex flex-wrap ga-1 pa-2 justify-end">
            <v-btn size="small" variant="text" color="primary" @click="$emit('detail', item)">詳細・予約</v-btn>
            <v-btn size="small" variant="text" color="primary" @click="gotoGuide">番組表</v-btn>
            <v-btn v-if="onAirNow" size="small" variant="text" color="primary" @click="gotoOnAir">視聴</v-btn>
            <v-btn v-if="recordedId !== null" size="small" variant="text" color="primary" @click="gotoRecorded">録画を見る</v-btn>
        </div>
    </v-card>
</template>

<script lang="ts">
import ReserveStatusChip from '@/components/toru/ReserveStatusChip.vue';
import ToruBadge from '@/components/toru/ToruBadge.vue';
import { ToruRankingBroadcast, ToruRankingItem } from '@/model/api/toru/ToruTypes';
import { rankingReservationDisplay } from '@/util/RankingEdcbDisplay.mjs';
import { formatToruCount, formatToruRatio, getToruLevelClass, getToruLevelLabel, resolveToruDisplayValues } from '@/util/ToruDisplayUtil.mjs';
import container from '@/model/ModelContainer';
import IChannelModel from '@/model/channels/IChannelModel';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import { IToruDisplaySettingStorageModel } from '@/model/storage/toru/IToruDisplaySettingStorageModel';
import { TORU_DISPLAY_SETTING_CHANGE_EVENT, ToruCountDisplayMode } from '@/util/ToruDisplayTypes';
import DateUtil from '@/util/DateUtil';
import { getChannelLogoSrc } from '@/util/ChannelLogoUtil';
import Util from '@/util/Util';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/**
 * ランキングの 1 件。予約状態は ReserveStatusChip、トル数は ToruBadge で示す
 */
@Component({
    components: { ToruBadge, ReserveStatusChip },
})
class RankingItemCard extends Vue {
    @Prop({ type: Object, required: true }) public item!: ToruRankingItem;
    private channelModel = container.get<IChannelModel>('IChannelModel');
    private settingModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private toruDisplaySetting = container.get<IToruDisplaySettingStorageModel>('IToruDisplaySettingStorageModel');
    public countMode: ToruCountDisplayMode = 'national';
    @Prop({ type: String, default: '' }) public channelName!: string;

    // 順位を出さない並び順 (放送開始時刻順) では null
    @Prop({ type: Number, default: null }) public rank!: number | null;

    public logoFailed = false;

    // 全国の同時ネットは数十局になるため、局の一覧は畳んでおく
    public isExpanded = false;

    get hasBroadcasts(): boolean {
        return (this.item.broadcasts?.length ?? 0) > 1;
    }

    public created(): void {
        this.syncCountMode();
        window.addEventListener(TORU_DISPLAY_SETTING_CHANGE_EVENT, this.syncCountMode);
        window.addEventListener('storage', this.onStorageChange);
    }

    public beforeUnmount(): void {
        window.removeEventListener(TORU_DISPLAY_SETTING_CHANGE_EVENT, this.syncCountMode);
        window.removeEventListener('storage', this.onStorageChange);
    }

    public syncCountMode(): void {
        this.countMode = this.toruDisplaySetting.getSavedValue().countMode ?? 'national';
    }

    public onStorageChange(event: StorageEvent): void {
        if (event.key === this.toruDisplaySetting.getStorageKey()) this.syncCountMode();
    }

    get display() {
        return resolveToruDisplayValues(this.item.toru, this.countMode);
    }

    get logoSrc(): string | null {
        const channel = this.channelModel.findChannel(this.item.program.channelId, true);
        return channel?.hasLogoData === true && this.logoFailed === false ? getChannelLogoSrc(channel.id) : null;
    }

    get countText(): string {
        return this.item.toru ? String(formatToruCount(this.display.count)) : '—';
    }

    get levelLabel(): string {
        return getToruLevelLabel(this.display.popularityLevel);
    }

    get levelClass(): string {
        return String(getToruLevelClass(this.display.popularityLevel));
    }

    get ratioText(): string | null {
        return formatToruRatio(this.display.ratio);
    }

    @Prop({ default: null }) public edcbProgramIds!: ReadonlySet<number> | null;

    get rowReservation() {
        return rankingReservationDisplay(
            this.item.reservation, this.edcbProgramIds,
            [this.item.program.id, ...(this.item.broadcasts ?? []).map(row => row.program.id)],
        );
    }

    public broadcastReservation(broadcast: ToruRankingBroadcast) {
        return rankingReservationDisplay(broadcast.reservation, this.edcbProgramIds, [broadcast.program.id]);
    }

    get timeText(): string {
        const start = DateUtil.getJaDate(new Date(this.item.program.startAt));
        const end = DateUtil.getJaDate(new Date(this.item.program.endAt));
        return `${DateUtil.format(start, 'MM/dd hh:mm')} ～ ${DateUtil.format(end, 'hh:mm')}`;
    }

    public broadcastChannelName(channelId: number): string {
        const isHalfWidth = this.settingModel.getSavedValue().isHalfWidthDisplayed;
        return this.channelModel.findChannel(channelId, isHalfWidth)?.name ?? String(channelId);
    }

    public broadcastTimeText(startAt: number, endAt: number): string {
        const start = DateUtil.getJaDate(new Date(startAt));
        const end = DateUtil.getJaDate(new Date(endAt));
        return `${DateUtil.format(start, 'MM/dd hh:mm')} ～ ${DateUtil.format(end, 'hh:mm')}`;
    }

    get onAirNow(): boolean {
        const now = Date.now();
        return this.item.program.startAt <= now && now < this.item.program.endAt;
    }

    /**
     * 録画済みの番組 ID (録画を見る導線用)。無ければ null
     */
    get recordedId(): number | null {
        if (typeof this.item.reservation !== 'object') return null;
        const ids = this.item.reservation.recordedIds;
        return Array.isArray(ids) && ids.length > 0 ? ids[0] : null;
    }

    /**
     * 番組表の該当時刻を開く
     */
    public async gotoGuide(): Promise<void> {
        // 放送波別表示のときは、その番組の放送波の番組表を開く。programId で該当の番組へ合わせる
        const query: { [key: string]: string } = {
            time: DateUtil.format(DateUtil.getJaDate(new Date(this.item.program.startAt)), 'YYMMddhh'),
            programId: this.item.program.id.toString(10),
        };
        if (this.settingModel.getSavedValue().isEnableDisplayForEachBroadcastWave === true) {
            const channel = this.channelModel.findChannel(this.item.program.channelId, true);
            if (channel !== null) {
                query.type = channel.channelType;
            }
        }
        await Util.move(this.$router, { path: '/guide', query });
    }

    /**
     * 放映中の番組を見る (配信先の選択は放映中画面で行う)
     */
    public async gotoOnAir(): Promise<void> {
        await Util.move(this.$router, { path: '/onair' });
    }

    /**
     * 録画済みの詳細を開く
     */
    public async gotoRecorded(): Promise<void> {
        if (this.recordedId === null) return;
        await Util.move(this.$router, { path: `/recorded/detail/${this.recordedId}` });
    }
}

export default toNative(RankingItemCard);
</script>

<style lang="sass" scoped>
.ranking-item-card
    .program-name
        white-space: normal
        display: -webkit-box
        -webkit-line-clamp: 2
        -webkit-box-orient: vertical
        overflow: hidden
.min-w-0
    min-width: 0
.channel-logo
    width: 43px
    height: 24px
    flex: 0 0 auto
    object-fit: contain
.rank
    display: flex
    align-items: center
    justify-content: center
    flex: 0 0 56px
    font-size: 1.5rem
    font-weight: 700
    font-variant-numeric: tabular-nums
    color: rgb(var(--v-theme-primary))
    background: rgba(var(--v-theme-primary), 0.08)
.rank-1
    color: #212121
    background: #e5b93c
.rank-2
    color: #212121
    background: #b8c0c8
.rank-3
    color: #212121
    background: #cd8d5c
.toru-box
    flex: 0 0 auto
    min-width: 112px
    padding: 2px 10px
    text-align: right
    white-space: nowrap
    border-radius: 4px
    color: rgb(var(--v-theme-on-surface))
    background: rgba(var(--v-theme-primary), 0.12)
.toru-number
    font-size: 1.5rem
    font-weight: 700
    font-variant-numeric: tabular-nums
.toru-unit
    margin-left: 4px
    font-size: 0.75rem
.toru-level-many
    color: rgb(var(--v-theme-primary))
.toru-level-so-many
    color: #ef6c00
.toru-level-festival
    color: #e53935
@media (max-width: 480px)
    .rank
        flex-basis: 40px
        font-size: 1.1rem
    .toru-box
        min-width: 0
    .toru-number
        font-size: 1.15rem
.broadcast-details
    display: grid
    gap: 4px
.broadcast-row
    display: flex
    flex-wrap: wrap
    align-items: center
    gap: 6px
    overflow-wrap: anywhere
</style>
