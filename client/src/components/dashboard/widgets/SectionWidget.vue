<template>
    <div class="section-widget d-flex align-center" :class="`spacing-${settings.spacing}`">
        <h2 v-if="settings.title.length > 0" class="section-title text-medium-emphasis">{{ settings.title }}</h2>
        <v-divider class="section-divider"></v-divider>
    </div>
</template>

<script lang="ts">
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import { SectionSettings } from './widgetSettings';

/**
 * 見出し・区切り線ウィジェット (API を使わない)
 * 見出しは文字列として描くだけで HTML として解釈しない (v-html は使わない)
 */
@Component({})
class SectionWidget extends Vue {
    @Prop({ required: true })
    public settings!: SectionSettings;
}

export default toNative(SectionWidget);
</script>

<style lang="sass" scoped>
.section-widget
    width: 100%
    height: 100%
    gap: 12px
    padding: 0 16px
    &.spacing-compact
        padding-top: 4px
        padding-bottom: 4px
    &.spacing-normal
        padding-top: 8px
        padding-bottom: 8px
    &.spacing-loose
        padding-top: 16px
        padding-bottom: 16px
    .section-title
        flex: 0 0 auto
        white-space: nowrap
        overflow: hidden
        text-overflow: ellipsis
        font-size: 1.1rem
        font-weight: 600
        margin: 0
    .section-divider
        flex: 1 1 auto
</style>
