<template>
    <div class="toru-badge d-inline-flex align-center flex-wrap" :class="{ 'is-compact': compact }">
        <template v-if="item !== null && item !== undefined">
            <v-chip :size="compact ? 'x-small' : 'small'" variant="tonal" :class="['toru-chip', getToruLevelClass(display.popularityLevel)]" :title="tooltip" :aria-label="tooltip">
                <v-icon start :size="compact ? 'small' : 'default'" aria-hidden="true">{{ getToruLevelIcon(display.popularityLevel) }}</v-icon>
                <span class="toru-count">{{ formatToruCount(display.count) }} トル</span>
                <span v-if="levelLabel !== '' && compact === false" class="toru-level-label ml-1">{{ levelLabel }}</span>
            </v-chip>
            <span v-if="ratioText !== null && compact === false" class="text-caption ml-1 toru-ratio">{{ ratioText }}</span>
            <v-chip v-if="item.stale === true" size="x-small" variant="outlined" class="ml-1 toru-stale">古い可能性</v-chip>
        </template>
        <!-- 未取得は 0 として描かない (hideUnavailable のときは何も出さない) -->
        <span v-else-if="hideUnavailable === false" class="text-caption text-medium-emphasis toru-unavailable">トル数: 未取得</span>
    </div>
</template>

<script lang="ts">
import { ToruCountItem } from '@/model/api/toru/ToruTypes';
import container from '@/model/ModelContainer';
import { IToruDisplaySettingStorageModel } from '@/model/storage/toru/IToruDisplaySettingStorageModel';
import { TORU_DISPLAY_SETTING_CHANGE_EVENT, ToruCountDisplayMode } from '@/util/ToruDisplayTypes';
import { formatToruCount, formatToruRatio, getToruGroupLabel, getToruLevelClass, getToruLevelIcon, getToruLevelLabel, resolveToruDisplayValues } from '@/util/ToruDisplayUtil.mjs';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/**
 * トル数の共通表示 (番組表の詳細・ランキング・予約・録画済み・視聴画面で使う)。
 * 人気度は色・アイコン・文字の 3 つで示す (色だけに頼らない)。
 */
@Component({})
class ToruBadge extends Vue {
    @Prop({ type: Object, default: null }) public item!: ToruCountItem | null | undefined;
    @Prop({ type: Boolean, default: false }) public compact!: boolean;
    // 未取得のとき何も出さない (一覧の補助表示向け)
    @Prop({ type: Boolean, default: false }) public hideUnavailable!: boolean;
    public countMode: ToruCountDisplayMode = 'national';
    private setting: IToruDisplaySettingStorageModel = container.get<IToruDisplaySettingStorageModel>('IToruDisplaySettingStorageModel');

    public formatToruCount = formatToruCount;
    public getToruLevelClass = getToruLevelClass;
    public getToruLevelIcon = getToruLevelIcon;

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
        this.countMode = this.setting.getSavedValue().countMode ?? 'national';
    }

    public onStorageChange(event: StorageEvent): void {
        if (event.key === this.setting.getStorageKey()) this.syncCountMode();
    }

    get display() {
        return resolveToruDisplayValues(this.item, this.countMode);
    }

    get levelLabel(): string {
        return getToruLevelLabel(this.display.popularityLevel);
    }

    get ratioText(): string | null {
        return formatToruRatio(this.display.ratio);
    }

    get tooltip(): string {
        if (this.item === null || this.item === undefined) return 'トル数は未取得です';
        const parts = [`トル数 ${formatToruCount(this.display.count)}`, getToruGroupLabel(this.item.groupId)];
        if (this.display.highlightBase !== null) parts.push(`基準値 ${formatToruCount(this.display.highlightBase)}`);
        const ratio = formatToruRatio(this.display.ratio);
        if (ratio !== null) parts.push(ratio);
        if (this.levelLabel !== '') parts.push(this.levelLabel);
        if (this.item.stale === true) parts.push('古い可能性があります');
        return parts.join(' / ');
    }
}

export default toNative(ToruBadge);
</script>

<style lang="sass" scoped>
.toru-badge
    gap: 2px
.toru-chip
    font-weight: bold
.toru-level-many
    color: #1565c0
.toru-level-so-many
    color: #e65100
.toru-level-festival
    color: #c62828
</style>
