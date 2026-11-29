<template>
    <div class="playback-diagnostic" role="status" aria-live="polite">
        <div class="playback-diagnostic-head">
            <span class="playback-diagnostic-stage">{{ view.stageLabel }}</span>
            <span v-if="view.count > 1" class="playback-diagnostic-count">{{ view.count }} 回</span>
            <button type="button" class="playback-diagnostic-close" aria-label="この警告を閉じる" v-on:click="$emit('dismiss')">×</button>
        </div>
        <div class="playback-diagnostic-title">{{ view.title }}</div>
        <dl class="playback-diagnostic-meta">
            <div v-if="view.causeLabel !== null" class="playback-diagnostic-meta-row">
                <dt>原因</dt>
                <dd>{{ view.causeLabel }}</dd>
            </div>
            <div v-if="view.certaintyLabel !== ''" class="playback-diagnostic-meta-row">
                <dt>確度</dt>
                <dd>{{ view.certaintyLabel }}</dd>
            </div>
            <div v-if="view.recoveryLabel !== ''" class="playback-diagnostic-meta-row">
                <dt>復旧</dt>
                <dd>{{ view.recoveryLabel }}</dd>
            </div>
        </dl>
        <div class="playback-diagnostic-actions">
            <button v-if="view.retryable && canRetry" type="button" class="playback-diagnostic-action" v-on:click="$emit('retry')">再試行</button>
            <button v-if="canChangeQuality" type="button" class="playback-diagnostic-action" v-on:click="$emit('changeQuality')">
                配信方式を変更
            </button>
            <button type="button" class="playback-diagnostic-action" v-on:click="$emit('copy')">診断情報をコピー</button>
        </div>
    </div>
</template>

<script lang="ts">
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import type { PlaybackStatusView } from '@/util/PlaybackDiagnosticStateUtil';

/**
 * 再生中の状態表示。通常時は出さず、待機が長い・警告が出たときだけ映像の上に小さく出す。
 * 映像は止めない (操作ボタンの領域だけが押せる)。
 */
@Component({})
class PlaybackDiagnosticOverlay extends Vue {
    @Prop({ required: true })
    public view!: PlaybackStatusView;

    // 配信方式の変更 (画質メニューを開く) を出せるか
    @Prop({ default: false })
    public canChangeQuality!: boolean;

    // 再試行を出せるか (ネイティブプレイヤーは映像コンポーネントの再読み込み手段を持たないため出さない)
    @Prop({ default: true })
    public canRetry!: boolean;
}

export default toNative(PlaybackDiagnosticOverlay);
</script>

<style lang="sass" scoped>
.playback-diagnostic
    position: absolute
    top: 40px
    left: 8px
    right: 8px
    z-index: 3
    max-width: 420px
    max-height: calc(100% - 56px)
    overflow-y: auto
    padding: 8px 10px
    border-radius: 6px
    background: rgba(0, 0, 0, 0.78)
    color: #fff
    font-size: 12px
    line-height: 1.45
    pointer-events: auto

    .playback-diagnostic-head
        display: flex
        align-items: center
        gap: 8px

    .playback-diagnostic-stage
        font-weight: bold
        color: #ffd54f

    .playback-diagnostic-count
        opacity: 0.8

    .playback-diagnostic-close
        margin-left: auto
        min-width: 28px
        min-height: 28px
        color: inherit
        background: transparent
        border: 0
        font-size: 16px
        cursor: pointer

    .playback-diagnostic-title
        margin-top: 4px
        overflow-wrap: anywhere

    .playback-diagnostic-meta
        margin: 4px 0 0
        .playback-diagnostic-meta-row
            display: flex
            gap: 6px
        dt
            opacity: 0.7
            min-width: 2.5em
        dd
            margin: 0
            overflow-wrap: anywhere

    .playback-diagnostic-actions
        display: flex
        flex-wrap: wrap
        gap: 6px
        margin-top: 6px

    .playback-diagnostic-action
        padding: 4px 8px
        min-height: 28px
        border-radius: 4px
        border: 1px solid rgba(255, 255, 255, 0.5)
        background: rgba(255, 255, 255, 0.12)
        color: #fff
        font-size: 12px
        cursor: pointer
</style>
