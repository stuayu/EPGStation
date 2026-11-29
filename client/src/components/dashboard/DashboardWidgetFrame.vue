<template>
    <v-card class="dashboard-widget-frame d-flex flex-column" variant="flat" :data-widget-type="widgetType">
        <div v-if="showTitle === true" class="widget-title text-subtitle-1 px-4 pt-3 pb-2">{{ resolvedTitle }}</div>
        <div class="widget-body flex-grow-1 overflow-auto">
            <slot></slot>
        </div>
    </v-card>
</template>

<script lang="ts">
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/**
 * ダッシュボードウィジェットの共通枠
 * タイトルはカスタムタイトル (空白のみでなければ優先) → 種別の既定名の順で決める。
 * 見出し・区切り線ウィジェットのように独自の見出しを持つものは showTitle=false にする。
 */
@Component({})
class DashboardWidgetFrame extends Vue {
    @Prop({ required: true })
    public widgetType!: string;

    @Prop({ default: '' })
    public defaultTitle!: string;

    @Prop({ default: '' })
    public customTitle!: string;

    @Prop({ default: true })
    public showTitle!: boolean;

    /**
     * 表示するタイトル。カスタムタイトルが空白のみなら既定名へ戻す
     */
    get resolvedTitle(): string {
        const custom = this.customTitle.trim();
        return custom.length > 0 ? custom : this.defaultTitle;
    }
}

export default toNative(DashboardWidgetFrame);
</script>

<style lang="sass" scoped>
.dashboard-widget-frame
    width: 100%
    height: 100%
    min-height: 0
    .widget-title
        cursor: default
        user-select: none
        overflow: hidden
        text-overflow: ellipsis
        white-space: nowrap
    .widget-body
        min-height: 0
</style>
