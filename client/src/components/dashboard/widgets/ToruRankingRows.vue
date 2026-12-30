<template>
    <div v-if="sort !== null" class="ranking-sort-label text-caption text-medium-emphasis">{{ sortLabel }}</div>
    <v-list density="compact" class="py-0 toru-ranking-rows">
        <v-list-item
            v-for="(row, index) in rows"
            :key="row.item.program.id"
            class="px-2 toru-ranking-row"
            :class="{ 'is-on-air': row.isOnAir }"
            :aria-label="row.ariaLabel"
            @click="open(row.item)"
        >
            <template v-if="showRank" #prepend>
                <span class="ranking-number" aria-hidden="true">{{ index + 1 }}</span>
            </template>
            <div class="d-flex align-start ga-2 min-w-0 flex-grow-1 toru-row-body">
                <div class="toru-logo" aria-hidden="true">
                    <img v-if="row.logoSrc !== null" :src="row.logoSrc" loading="lazy" decoding="async" alt="" class="toru-logo__img" @error="onLogoError(row.logoSrc)">
                    <v-icon v-else size="18" class="toru-logo__fallback">mdi-television</v-icon>
                </div>
                <div class="min-w-0 flex-grow-1">
                    <div class="text-body-2 font-weight-medium toru-row-title">{{ row.item.program.name }}</div>
                    <div class="text-caption text-medium-emphasis toru-row-meta">{{ row.channelName }}・{{ row.timeText }}</div>
                    <div v-if="row.broadcasts.length > 1" class="toru-broadcasts text-caption">
                        <div v-for="broadcast in row.broadcasts" :key="broadcast.item.program.id" class="toru-broadcast">
                            <span>{{ broadcast.channelName }}・{{ broadcast.timeText }}・{{ broadcast.countText }}</span>
                            <ReserveStatusChip :summary="broadcast.item.reservation" size="x-small"></ReserveStatusChip>
                        </div>
                    </div>
                    <div class="d-flex flex-wrap align-center ga-1 mt-1">
                        <div v-if="row.barRatio !== null" class="toru-bar flex-grow-1" aria-hidden="true">
                            <v-progress-linear :model-value="row.barRatio * 100" height="4" rounded color="primary"></v-progress-linear>
                        </div>
                        <span class="text-caption toru-count">{{ row.countText }}</span>
                        <v-chip v-if="row.isOnAir" size="x-small" color="success" variant="flat" class="toru-onair">放送中</v-chip>
                        <ReserveStatusChip :summary="row.item.reservation" size="x-small"></ReserveStatusChip>
                        <span v-if="row.genreText !== null" class="text-caption text-medium-emphasis toru-genre">{{ row.genreText }}</span>
                    </div>
                </div>
            </div>
            <!-- 放送中の進捗 (KonomiTV のホームと同じく、カード下端の細い帯で示す) -->
            <div v-if="row.progressPercent !== null" class="toru-progress" aria-hidden="true">
                <div class="toru-progress__bar" :style="{ width: `${row.progressPercent}%` }"></div>
            </div>
        </v-list-item>
    </v-list>
</template>

<script lang="ts">
import ReserveStatusChip from '@/components/toru/ReserveStatusChip.vue';
import container from '@/model/ModelContainer';
import IChannelModel from '@/model/channels/IChannelModel';
import { ToruRankingItem } from '@/model/api/toru/ToruTypes';
import IGuideProgramDialogState, { ProgramDialogOpenOption } from '@/model/state/guide/IGuideProgramDialogState';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import GenreUtil from '@/util/GenreUtil';
import { getChannelLogoSrc } from '@/util/ChannelLogoUtil';
import { toDialogReserve, formatToruCount, resolveToruDisplayValues } from '@/util/ToruDisplayUtil.mjs';
import { IToruDisplaySettingStorageModel } from '@/model/storage/toru/IToruDisplaySettingStorageModel';
import { TORU_DISPLAY_SETTING_CHANGE_EVENT, ToruCountDisplayMode } from '@/util/ToruDisplayTypes';
import {
    dedupeRankingItems,
    formatRankingTimeText,
    isRankingProgramOnAir,
    resolveProgramProgressPercent,
    resolveRankingChannelLabel,
    resolveToruBarRatio,
} from '@/util/ToruRankingRowUtil';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

interface RankingRow {
    item: ToruRankingItem;
    channelName: string;
    timeText: string;
    countText: string;
    barRatio: number | null;
    isOnAir: boolean;
    progressPercent: number | null;
    genreText: string | null;
    logoSrc: string | null;
    ariaLabel: string;
    broadcasts: { item: ToruRankingItem; channelName: string; timeText: string; countText: string }[];
}

/**
 * トル数ランキングの行 (人気番組・注目の番組で共通)。
 * 同じ番組 ID は 1 件にまとめ、局ロゴ・局名 (解決できなければ NID / SID 表記)・時刻・トル数バー・放送中の進捗・予約状態を出す。
 * タップで番組詳細 (予約・録画の操作はそこで行う) を開く。
 */
@Component({
    components: { ReserveStatusChip },
})
class ToruRankingRows extends Vue {
    @Prop({ type: Array, required: true }) public items!: ToruRankingItem[];
    @Prop({ type: Boolean, default: false }) public showRank!: boolean;
    @Prop({ type: String, default: null }) public sort!: 'popularity' | 'toru' | 'startAt' | null;

    get sortLabel(): string {
        if (this.sort === 'startAt') return '放送開始順';
        if (this.sort === 'toru') return 'トル数順';
        return '人気度順';
    }

    /** ロゴの読み込みに失敗した局 ID (失敗した局は文字の代わりにアイコンを出す) */
    public failedLogoIds: number[] = [];
    public now = Date.now();
    private clockTimer: ReturnType<typeof setInterval> | null = null;

    private channelModel: IChannelModel = container.get<IChannelModel>('IChannelModel');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private toruDisplaySetting: IToruDisplaySettingStorageModel = container.get<IToruDisplaySettingStorageModel>('IToruDisplaySettingStorageModel');
    private dialog: IGuideProgramDialogState = container.get<IGuideProgramDialogState>('IGuideProgramDialogState');
    public countMode: ToruCountDisplayMode = 'national';

    public created(): void {
        this.syncCountMode();
        window.addEventListener(TORU_DISPLAY_SETTING_CHANGE_EVENT, this.syncCountMode);
        window.addEventListener('storage', this.onStorageChange);
        this.clockTimer = setInterval(() => {
            this.now = Date.now();
        }, 30_000);
    }

    public beforeUnmount(): void {
        if (this.clockTimer !== null) clearInterval(this.clockTimer);
        window.removeEventListener(TORU_DISPLAY_SETTING_CHANGE_EVENT, this.syncCountMode);
        window.removeEventListener('storage', this.onStorageChange);
    }

    public syncCountMode(): void {
        this.countMode = this.toruDisplaySetting.getSavedValue().countMode ?? 'national';
    }

    public onStorageChange(event: StorageEvent): void {
        if (event.key === this.toruDisplaySetting.getStorageKey()) this.syncCountMode();
    }

    /** 表示行。30 秒ごとの時計更新を使い放送中と進捗を再描画する */
    get rows(): RankingRow[] {
        const items = dedupeRankingItems(this.items);
        const displayValues = items.map(item => resolveToruDisplayValues(item.toru, this.countMode));
        const max = this.sort === 'popularity'
            ? Math.max(0, ...displayValues.map(item => item.ratio ?? 0))
            : Math.max(0, ...displayValues.map(item => item.count ?? 0));
        const now = this.now;
        const isHalfWidth = this.setting.getSavedValue().isHalfWidthDisplayed;
        return items.map(item => {
            const display = resolveToruDisplayValues(item.toru, this.countMode);
            const channel = this.channelModel.findChannel(item.program.channelId, isHalfWidth);
            const channelName = resolveRankingChannelLabel(item.program.channelId, channel?.name ?? null);
            const timeText = formatRankingTimeText(item.program, now);
            const countText = this.sort === 'popularity'
                ? (typeof display.ratio === 'number' ? `人気度 ${display.ratio.toFixed(1)} 倍` : '人気度未取得')
                : (item.toru === null || item.toru === undefined ? '未取得' : `${formatToruCount(display.count)} トル`);
            const genre = item.program.genre1 === undefined || item.program.genre1 === null ? null : GenreUtil.getGenre(item.program.genre1);
            const isOnAir = isRankingProgramOnAir(item.program, now);
            const logoSrc = channel?.hasLogoData === true && !this.failedLogoIds.includes(channel.id) ? getChannelLogoSrc(channel.id) : null;
            return {
                item,
                channelName,
                timeText,
                countText,
                barRatio: this.sort === 'startAt' ? null : resolveToruBarRatio(this.sort === 'popularity' ? display.ratio : display.count, max),
                isOnAir,
                progressPercent: resolveProgramProgressPercent(item.program, now),
                genreText: genre,
                logoSrc,
                ariaLabel: `${item.program.name}、${channelName}、${timeText}、${countText}${isOnAir ? '、放送中' : ''}`,
                broadcasts: (item.broadcasts ?? []).map(broadcast => {
                    const broadcastDisplay = resolveToruDisplayValues(broadcast.toru, this.countMode);
                    const broadcastChannel = this.channelModel.findChannel(broadcast.program.channelId, isHalfWidth);
                    const broadcastName = resolveRankingChannelLabel(broadcast.program.channelId, broadcastChannel?.name ?? null);
                    const broadcastCount =
                        typeof broadcastDisplay.count === 'number'
                            ? `${formatToruCount(broadcastDisplay.count)} トル`
                            : '未取得';
                    return {
                        item: broadcast,
                        channelName: broadcastName,
                        timeText: formatRankingTimeText(broadcast.program, now),
                        countText: broadcastCount,
                    };
                }),
            };
        });
    }

    /**
     * ロゴの読み込みに失敗したら、その局だけアイコンに切り替える
     * @param src 失敗した画像 URL
     */
    public onLogoError(src: string | null): void {
        if (src === null) return;
        const id = Number(src.split('/').at(-2));
        if (Number.isFinite(id) && !this.failedLogoIds.includes(id)) this.failedLogoIds = [...this.failedLogoIds, id];
    }

    /**
     * 番組詳細を開く。局情報が引ける場合は局を渡し、予約済みなら予約の操作を出す
     * @param item ランキングの 1 件
     */
    public open(item: ToruRankingItem): void {
        const isHalfWidth = this.setting.getSavedValue().isHalfWidthDisplayed;
        const channel = this.channelModel.findChannel(item.program.channelId, isHalfWidth);
        // toDialogReserve は JS の純粋関数で型を持たないため、ダイアログの型へ明示的に合わせる
        const reserve = toDialogReserve(item.reservation) as ProgramDialogOpenOption['reserve'] | undefined;
        this.dialog.open({
            channel,
            program: item.program,
            ...(reserve !== undefined ? { reserve } : {}),
        });
    }
}

export default toNative(ToruRankingRows);
</script>

<style lang="sass" scoped>
// KonomiTV のホームに倣い、行は角丸の面として見せる。タッチ端末では hover の色変化を出さない
.toru-ranking-row
    position: relative
    min-height: 56px
    border-radius: 10px
    overflow: hidden
    margin-bottom: 2px
    @media (hover: none)
        &:hover
            background: transparent
    &.is-on-air
        background: rgba(var(--v-theme-success), 0.06)
.toru-logo
    flex: 0 0 auto
    width: 36px
    height: 36px
    border-radius: 8px
    display: flex
    align-items: center
    justify-content: center
    background: rgb(var(--v-theme-surface-variant))
    overflow: hidden
    margin-top: 2px
    &__img
        width: 100%
        height: 100%
        object-fit: contain
    &__fallback
        opacity: 0.6
.toru-row-body
    padding: 6px 0
.toru-row-title
    white-space: normal
    display: -webkit-box
    -webkit-line-clamp: 2
    -webkit-box-orient: vertical
    overflow: hidden
    overflow-wrap: anywhere
    line-height: 1.35
.toru-broadcasts
    display: grid
    gap: 2px
    margin-top: 3px
    overflow-wrap: anywhere
.toru-broadcast
    display: flex
    flex-wrap: wrap
    align-items: center
    gap: 4px
.toru-row-meta
    white-space: normal
    overflow-wrap: anywhere
    line-height: 1.35
.toru-bar
    min-width: 48px
    max-width: 120px
.toru-progress
    position: absolute
    left: 0
    right: 0
    bottom: 0
    height: 3px
    background: rgba(var(--v-theme-on-surface), 0.08)
    &__bar
        height: 100%
        background: rgb(var(--v-theme-success))
        transition: width 0.3s ease
.ranking-sort-label
    padding: 4px 8px 0
.ranking-number
    width: 28px
    color: rgb(var(--v-theme-primary))
    font-weight: 700
    text-align: center
.min-w-0
    min-width: 0
</style>
