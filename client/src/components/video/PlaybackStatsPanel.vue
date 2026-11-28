<template>
    <div class="playback-stats" role="region" aria-label="詳細統計">
        <div class="playback-stats-head">
            <span>詳細統計</span>
            <button type="button" class="playback-stats-close" aria-label="詳細統計を閉じる" v-on:click="$emit('close')">×</button>
        </div>
        <dl class="playback-stats-rows">
            <div v-for="row in rows" v-bind:key="row.label" class="playback-stats-row">
                <dt>{{ row.label }}</dt>
                <dd>{{ row.value }}</dd>
            </div>
        </dl>
        <div class="playback-stats-recent-title">直近の診断</div>
        <ul class="playback-stats-recent">
            <li v-for="(line, index) in recentLines" v-bind:key="index">{{ line }}</li>
            <li v-if="recentLines.length === 0">(なし)</li>
        </ul>
        <div class="playback-stats-actions">
            <button type="button" class="playback-stats-action" v-on:click="$emit('copy')">診断情報をコピー</button>
        </div>
    </div>
</template>

<script lang="ts">
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import type { PlaybackStatRow } from '@/util/PlaybackStatsUtil';

/**
 * 詳細統計パネル (YouTube の「詳細統計情報」相当)。開いている間だけ親が値を更新する。
 * 値は PlaybackStatsUtil で整形済みで、取れない項目は「不明」と出る。
 */
@Component({})
class PlaybackStatsPanel extends Vue {
    @Prop({ required: true })
    public rows!: PlaybackStatRow[];

    // 直近の診断を 1 行ずつにしたもの (新しい順)
    @Prop({ default: () => [] })
    public recentLines!: string[];
}

export default toNative(PlaybackStatsPanel);
</script>

<style lang="sass" scoped>
.playback-stats
    position: absolute
    top: 40px
    right: 8px
    z-index: 3
    width: min(340px, calc(100% - 16px))
    max-height: calc(100% - 56px)
    overflow-y: auto
    padding: 8px 10px
    border-radius: 6px
    background: rgba(0, 0, 0, 0.8)
    color: #fff
    font-size: 11px
    line-height: 1.4
    pointer-events: auto

    .playback-stats-head
        display: flex
        align-items: center
        justify-content: space-between
        font-weight: bold

    .playback-stats-close
        min-width: 24px
        min-height: 24px
        color: inherit
        background: transparent
        border: 0
        font-size: 15px
        cursor: pointer

    .playback-stats-rows
        margin: 4px 0 0

    .playback-stats-row
        display: flex
        gap: 8px
        dt
            flex: 0 0 auto
            opacity: 0.7
            min-width: 7.5em
        dd
            margin: 0
            flex: 1 1 auto
            min-width: 0
            overflow-wrap: anywhere

    .playback-stats-recent-title
        margin-top: 6px
        opacity: 0.8

    .playback-stats-recent
        margin: 2px 0 0
        padding-left: 16px
        li
            overflow-wrap: anywhere

    .playback-stats-actions
        margin-top: 6px

    .playback-stats-action
        padding: 3px 8px
        border-radius: 4px
        border: 1px solid rgba(255, 255, 255, 0.5)
        background: rgba(255, 255, 255, 0.12)
        color: #fff
        font-size: 11px
        cursor: pointer
</style>
