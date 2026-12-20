<template>
    <DashboardWidgetFrame :widgetType="type" :defaultTitle="defaultTitle" :customTitle="customTitle" :showTitle="showTitle">
        <template v-if="type === 'upcomingPrograms' && settingsShortcut" #tools>
            <v-btn icon="mdi-tune" variant="text" size="small" min-width="44" min-height="44" aria-label="放送予定の表示設定" @click="$emit('configure')"></v-btn>
        </template>
        <component :is="component" v-if="component !== null && normalized !== null" :settings="normalized" :dashboard-data="dashboardData"></component>
        <WidgetStatus v-else state="disabled" message="この表示は利用できません"></WidgetStatus>
    </DashboardWidgetFrame>
</template>

<script lang="ts">
import DashboardWidgetFrame from '@/components/dashboard/DashboardWidgetFrame.vue';
import { DASHBOARD_WIDGET_COMPONENTS, DASHBOARD_WIDGET_TITLES } from '@/components/dashboard/widgets';
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import { DashboardWidgetKind, WidgetSettings, isDashboardWidgetKind, normalizeWidgetSettings } from '@/components/dashboard/widgets/widgetSettings';
import type { Component as VueComponent } from 'vue';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

/**
 * 1 ウィジェットの描画 (枠 + 種別の本体)。閲覧画面とビルダーのプレビューで共通に使う。
 * 設定は必ず normalizeWidgetSettings を通してから本体へ渡す (保存値の型違いで本体が壊れないように)。
 * 未知の種別は本体を描かず「利用できません」を出す (保存値は触らない)。
 */
@Component({
    emits: ['configure'],
    components: {
        DashboardWidgetFrame,
        WidgetStatus,
    },
})
class DashboardWidgetItem extends Vue {
    @Prop({ required: true, type: String })
    public type!: string;

    /** 保存値のまま受ける (未検証) */
    @Prop({ default: null })
    public settings!: unknown;

    @Prop({ default: false })
    public settingsShortcut!: boolean;

    @Prop({ default: null })
    public dashboardData!: apid.DashboardData | null;

    get kind(): DashboardWidgetKind | null {
        return isDashboardWidgetKind(this.type) ? this.type : null;
    }

    get normalized(): WidgetSettings | null {
        return this.kind === null ? null : normalizeWidgetSettings(this.kind, this.settings);
    }

    get component(): VueComponent | null {
        return this.kind === null ? null : DASHBOARD_WIDGET_COMPONENTS[this.kind];
    }

    get defaultTitle(): string {
        return this.kind === null ? '' : DASHBOARD_WIDGET_TITLES[this.kind];
    }

    get showTitle(): boolean {
        return this.kind !== 'section';
    }

    get customTitle(): string {
        return this.normalized === null ? '' : this.normalized.customTitle;
    }
}

export default toNative(DashboardWidgetItem);
</script>
