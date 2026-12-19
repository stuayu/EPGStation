<template>
    <div class="dashboard-widget-renderer" :class="`device-${device}`" :style="{ '--dashboard-columns': columns }">
        <div class="dashboard-grid">
            <div v-for="item in items" :key="item.id" class="dashboard-grid-item" :data-widget-id="item.id" :data-widget-type="item.type" :style="item.style">
                <DashboardWidgetItem :type="item.type" :settings="item.settings" :dashboard-data="dashboardData" :settings-shortcut="settingsAvailable" @configure="$emit('configure', item.id)"></DashboardWidgetItem>
            </div>
        </div>
    </div>
</template>

<script lang="ts">
import DashboardWidgetItem from '@/components/dashboard/DashboardWidgetItem.vue';
import { DashboardGridDevice, DashboardWidgetPlacement, DASHBOARD_GRID_COLUMNS, toGridPlacement } from '@/components/dashboard/dashboardGridPlacement';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

interface RenderItem {
    id: string;
    type: string;
    settings: unknown;
    style: { gridColumn: string; gridRow: string };
}

/**
 * ダッシュボードの通常表示 (閲覧モード)
 * CSS grid で配置するだけで、ドラッグ・リサイズは行わない (意図しない移動を起こさないため)。
 * 非表示 (hidden) のウィジェットは描かない。未知の種別も削除せず、保存値は変更しない。
 */
@Component({
    emits: ['configure'],
    components: {
        DashboardWidgetItem,
    },
})
class DashboardWidgetRenderer extends Vue {
    @Prop({ required: true })
    public widgets!: readonly DashboardWidgetPlacement[];

    @Prop({ default: 'desktop' })
    public device!: DashboardGridDevice;

    @Prop({ default: false })
    public settingsAvailable!: boolean;

    @Prop({ default: null })
    public dashboardData!: apid.DashboardData | null;

    get columns(): number {
        return DASHBOARD_GRID_COLUMNS[this.device];
    }

    get items(): RenderItem[] {
        return this.widgets.filter(w => w.hidden !== true).map(w => this.toRenderItem(w));
    }

    private toRenderItem(widget: DashboardWidgetPlacement): RenderItem {
        const placement = toGridPlacement(widget, this.columns);
        return {
            id: widget.id,
            type: widget.type,
            settings: widget.settings,
            style: {
                gridColumn: `${placement.column} / span ${placement.columnSpan}`,
                gridRow: `${placement.row} / span ${placement.rowSpan}`,
            },
        };
    }
}

export default toNative(DashboardWidgetRenderer);
</script>

<style lang="sass" scoped>
.dashboard-grid
    display: grid
    grid-template-columns: repeat(var(--dashboard-columns), minmax(0, 1fr))
    // 行は最低高さを持ち、内容が多いウィジェットに合わせて伸びる (固定だと内容が切れて内側スクロールになる)
    grid-auto-rows: minmax(72px, auto)
    gap: 8px
    padding: 8px

.dashboard-grid-item
    min-width: 0
    min-height: 0
    overflow: hidden

// 狭い端末では行を少し高くして、カードの本文が潰れないようにする
.device-mobile .dashboard-grid
    grid-auto-rows: minmax(88px, auto)
</style>
