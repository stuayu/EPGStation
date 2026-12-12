<template>
    <v-card v-if="visible === true" variant="outlined" class="mb-4 edcb-tuner-timeline" data-testid="edcb-tuner-timeline">
        <v-card-title class="text-subtitle-1 d-flex flex-wrap align-center ga-2">
            <span>EDCB のチューナー別の予約</span>
            <v-spacer></v-spacer>
            <v-btn-toggle v-model="hours" mandatory density="compact" variant="outlined" divided aria-label="表示範囲" v-on:update:model-value="onHoursChange">
                <v-btn v-for="option in hourOptions" :key="option" :value="option" size="small">{{ option }}時間</v-btn>
            </v-btn-toggle>
        </v-card-title>
        <v-card-text>
            <div v-if="isStale === true" class="text-caption text-error mb-2" role="status">更新できません (前回の内容を表示中)</div>

            <!-- 地域別 (BonDriver 名ごと) の要約 -->
            <div v-if="groups.length > 0" class="d-flex flex-wrap ga-1 mb-3">
                <template v-for="group in groups" :key="group.name">
                    <v-chip size="small" variant="tonal">{{ group.name }} 使用中 {{ group.inUseCount }}/{{ group.total }}</v-chip>
                    <v-chip v-if="group.problemCount > 0" size="small" variant="flat" color="error">重なり {{ group.problemCount }}</v-chip>
                </template>
            </div>

            <v-progress-linear v-if="loading === true" indeterminate class="mb-2"></v-progress-linear>

            <div v-if="data !== null && data.tuners.length === 0 && loading === false" class="text-body-2 text-medium-emphasis">表示できるチューナーはありません</div>

            <!-- グループごとに見出しと、各チューナー 1 行ずつの時間割 -->
            <div v-for="entry in groupRows" :key="entry.group.name" class="group-block">
                <div class="text-body-2 font-weight-medium mb-1">{{ entry.group.name }}</div>
                <div class="tick-labels" aria-hidden="true">
                    <span v-for="(tick, index) in ticks" :key="index" class="tick-label" :style="{ left: `${tick.leftPercent}%` }">{{ tick.label }}</span>
                </div>
                <div v-for="row in entry.rows" :key="row.tuner.tunerId" class="tuner-row">
                    <div class="tuner-label">
                        <span v-if="row.tuner.inUse === true" class="in-use-dot" aria-hidden="true"></span>
                        <span class="tuner-id">{{ hexId(row.tuner.tunerId) }}</span>
                    </div>
                    <div class="bar-area">
                        <span v-for="tick in ticks" :key="`tick-${tick.leftPercent}`" class="tick-line" :style="{ left: `${tick.leftPercent}%` }" aria-hidden="true"></span>
                        <span
                            v-for="bar in row.bars"
                            :key="bar.reserveId"
                            class="bar"
                            :class="`bar-${bar.kind}`"
                            :style="{ left: `${bar.leftPercent}%`, width: `${bar.widthPercent}%` }"
                            :title="describeBar(bar)"
                        ></span>
                        <span v-if="row.bars.length === 0" class="no-reserve">予約なし</span>
                    </div>
                </div>
            </div>
        </v-card-text>
    </v-card>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import {
    buildEdcbTimelineBars,
    buildEdcbTimelineTicks,
    describeEdcbTimelineBar,
    groupEdcbTuners,
} from '@/util/EdcbTunerTimelineUtil';
import { shouldShowEdcbInfoPanels } from '@/util/EdcbViewUtil';
import { isOfflineStartup } from '@/util/OfflineStartup';
import { Component, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

type EdcbTunerGroup = ReturnType<typeof groupEdcbTuners>[number];
type EdcbTimelineBar = ReturnType<typeof buildEdcbTimelineBars>[number];

/** 再取得の間隔 (30 秒) */
const EDCB_TIMELINE_POLL_MS = 30 * 1000;

/**
 * EDCB 連携ページに出す「EDCB のチューナー別の予約」。チューナーごとの予約の時間割を
 * 現在から 12 / 24 / 48 時間の範囲で横軸のバーとして出す。地域 (BonDriver 名) ごとに
 * 使用中の台数と重なり (一部のみ録画・チューナー不足) の要約チップも出す。
 * edcb.allowControl が true のときだけ出し、取得に失敗したら欄を出さない。
 * 非表示のタブでは更新しない
 */
@Component({})
class EdcbTunerTimeline extends Vue {
    private apiModel: IEdcbApiModel = container.get<IEdcbApiModel>('IEdcbApiModel');

    public visible: boolean = false;
    public data: apid.EdcbTunerTimeline | null = null;
    /** 最新の取得に失敗しているか (前回の内容は残す) */
    public isStale: boolean = false;
    public hours: number = 24;
    public loading: boolean = false;
    public readonly hourOptions: readonly number[] = [12, 24, 48];

    private timer: ReturnType<typeof setInterval> | null = null;
    /** 古い応答で表示を上書きしないための世代番号 */
    private generation: number = 0;

    /** BonDriver 名ごとのグループ (名前の昇順) */
    get groups(): EdcbTunerGroup[] {
        if (this.data === null) return [];

        return groupEdcbTuners(this.data.tuners);
    }

    /** グループごとに見出しとチューナー行 (バーつき) を並べる */
    get groupRows(): { group: EdcbTunerGroup; rows: { tuner: apid.EdcbTunerTimelineTuner; bars: EdcbTimelineBar[] }[] }[] {
        const data = this.data;
        if (data === null) return [];

        return this.groups.map(group => ({
            group,
            rows: group.tuners.map(tuner => ({ tuner, bars: buildEdcbTimelineBars(tuner, data.now, this.hours) })),
        }));
    }

    /** 時間軸の目盛 (グループすべてで共通) */
    get ticks(): { leftPercent: number; label: string }[] {
        if (this.data === null) return [];

        return buildEdcbTimelineTicks(this.data.now, this.hours);
    }

    public hexId(tunerId: number): string {
        return tunerId.toString(16).toUpperCase();
    }

    public describeBar(bar: EdcbTimelineBar): string {
        return describeEdcbTimelineBar(bar);
    }

    public onHoursChange(): void {
        void this.load(false);
    }

    public async mounted(): Promise<void> {
        if (isOfflineStartup() === true) return;
        try {
            if (shouldShowEdcbInfoPanels(await this.apiModel.getStatus()) === false) return;
        } catch (err) {
            console.error(err);

            return;
        }
        await this.load(true);
        // 最初の取得に失敗したら欄を出さない
        if (this.visible === false) return;
        this.timer = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden === true) return;
            void this.load(false);
        }, EDCB_TIMELINE_POLL_MS);
    }

    public beforeUnmount(): void {
        if (this.timer !== null) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    /**
     * 時間割を取り直す。最初の取得に失敗したら欄を出さず、あとの失敗は前回の内容を残して知らせる
     * @param isFirst: boolean 最初の取得か
     */
    private async load(isFirst: boolean): Promise<void> {
        const generation = ++this.generation;
        this.loading = true;
        try {
            const data = await this.apiModel.getControlTunerTimeline(this.hours);
            if (generation !== this.generation) return;
            this.data = data;
            this.isStale = false;
            this.visible = true;
        } catch (err) {
            if (generation !== this.generation) return;
            console.error(err);
            if (isFirst === true) {
                this.visible = false;
            } else {
                this.isStale = true;
            }
        } finally {
            if (generation === this.generation) this.loading = false;
        }
    }
}

export default toNative(EdcbTunerTimeline);
</script>

<style lang="sass" scoped>
.edcb-tuner-timeline
    max-width: 100%
    overflow-x: hidden

.group-block
    margin-bottom: 12px

    &:last-child
        margin-bottom: 0

// 目盛のラベル行。チューナー行の左列 (3.5em + gap 8px) と揃える
.tick-labels
    position: relative
    height: 16px
    margin-left: calc(3.5em + 8px)

.tick-label
    position: absolute
    top: 0
    transform: translateX(-50%)
    font-size: 0.6875rem
    line-height: 1.2
    color: rgba(128, 128, 128, 0.9)
    white-space: nowrap

.tuner-row
    display: flex
    align-items: center
    gap: 8px
    padding: 2px 0

.tuner-label
    flex: 0 0 3.5em
    display: flex
    align-items: center
    justify-content: flex-end
    gap: 4px

.tuner-id
    font-size: 0.75rem
    font-variant-numeric: tabular-nums

.in-use-dot
    flex-shrink: 0
    width: 8px
    height: 8px
    border-radius: 50%
    background: rgb(var(--v-theme-success))

.bar-area
    position: relative
    flex: 1 1 auto
    min-width: 0
    height: 22px
    border-radius: 4px
    background: rgba(128, 128, 128, 0.08)
    overflow: hidden

.tick-line
    position: absolute
    top: 0
    bottom: 0
    width: 1px
    background: rgba(128, 128, 128, 0.25)

.bar
    position: absolute
    top: 2px
    bottom: 2px
    border-radius: 3px

    &.bar-normal
        background: rgb(var(--v-theme-primary))

    &.bar-partial
        background: rgb(var(--v-theme-warning))

    &.bar-conflict
        background: rgb(var(--v-theme-error))

    &.bar-disabled
        background: rgba(128, 128, 128, 0.55)

.no-reserve
    position: absolute
    right: 4px
    top: 50%
    transform: translateY(-50%)
    font-size: 0.6875rem
    color: rgba(128, 128, 128, 0.8)
    white-space: nowrap
</style>
