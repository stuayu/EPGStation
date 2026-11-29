<template>
    <div class="dash-canvas" :class="[`is-${device}`, { 'is-editing': editing }]" v-on:click.self="onBackgroundClick">
        <div class="dash-device-frame" :style="frameStyle">
            <div class="dash-device-caption text-caption text-medium-emphasis">{{ frameCaption }}</div>

            <div
                ref="surface"
                class="dash-canvas-surface"
                v-on:dragover="onDragOver"
                v-on:drop="onDrop"
                v-on:click.self="onBackgroundClick"
            >
                <GridStackAdapter
                    v-if="editing"
                    :key="device"
                    :columns="columns"
                    :items="gridItems"
                    :editable="true"
                    :touch-mode="touchMode"
                    v-on:commit="onGridCommit"
                >
                    <div
                        v-for="cell in visibleCells"
                        :key="cell.widget.id"
                        class="grid-stack-item"
                        :gs-id="cell.widget.id"
                        :gs-x="cell.rect.x"
                        :gs-y="cell.rect.y"
                        :gs-w="cell.rect.w"
                        :gs-h="cell.rect.h"
                        :gs-min-w="cell.limits.minW"
                        :gs-max-w="cell.limits.maxW"
                        :gs-min-h="cell.limits.minH"
                        :gs-max-h="cell.limits.maxH"
                        :data-widget-id="cell.widget.id"
                    >
                        <div
                            class="dash-cell"
                            :class="{ 'is-selected': cell.widget.id === selectedId, 'is-hidden': isHidden(cell.widget) }"
                            tabindex="0"
                            role="button"
                            :aria-label="cellLabel(cell)"
                            :aria-pressed="cell.widget.id === selectedId ? 'true' : 'false'"
                            v-on:click.stop="onSelect(cell.widget.id)"
                            v-on:keydown="onCellKeydown($event, cell)"
                        >
                            <div class="dash-cell-head">
                                <v-icon class="dash-drag-handle" icon="mdi-drag-horizontal-variant" size="small"></v-icon>
                                <span class="dash-cell-title text-body-2">{{ cellTitle(cell) }}</span>
                                <span class="dash-cell-size text-caption text-medium-emphasis">{{ cell.rect.w }}×{{ cell.rect.h }}</span>
                            </div>
                            <div class="dash-cell-placeholder">
                                <v-icon :icon="cell.definition?.icon ?? 'mdi-help-box-outline'" size="small"></v-icon>
                                <span class="text-caption text-medium-emphasis">{{ cellSubtitle(cell) }}</span>
                            </div>
                        </div>
                    </div>
                </GridStackAdapter>

                <div v-else class="dash-static-grid" :style="staticGridStyle">
                    <div
                        v-for="cell in visibleCells"
                        :key="cell.widget.id"
                        class="dash-static-item"
                        :style="{ gridColumn: `${cell.rect.x + 1} / span ${cell.rect.w}`, gridRow: `${cell.rect.y + 1} / span ${cell.rect.h}` }"
                        :data-widget-id="cell.widget.id"
                    >
                        <div class="dash-cell">
                            <slot name="widget" :widget="cell.widget" :definition="cell.definition" :device="device">
                                <div class="dash-cell-placeholder">
                                    <v-icon :icon="cell.definition?.icon ?? 'mdi-help-box-outline'" size="small"></v-icon>
                                    <span class="text-caption text-medium-emphasis">{{ cellTitle(cell) }}</span>
                                </div>
                            </slot>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>

<script lang="ts">
/**
 * 配置キャンバス。編集中は GridStackAdapter、通常・プレビューは CSS Grid で描く。
 * 両者は同じ列数・同じ行高・同じ余白 (0) を使うため、配置は一致する。
 * 保存済みの値は変更しない。表示用には列数の範囲へ収めた値を使う。
 */
import type { DashboardDevice, DashboardWidget, DashboardWidgetDefinition } from './DashboardBuilderTypes';
import type { GridAdapterItem, GridCommitPayload } from './GridStackAdapter.vue';
import GridStackAdapter from './GridStackAdapter.vue';
import {
    DASHBOARD_CELL_HEIGHT_PX,
    DASHBOARD_COLUMN_COUNT,
    DEVICE_FRAME_MAX_WIDTH_PX,
    PALETTE_DRAG_MIME,
    isWidgetHidden,
    clampRect,
    getSizeLimits,
    type DashboardRect,
} from './DashboardEditOps';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

interface CanvasCell {
    widget: DashboardWidget;
    definition: DashboardWidgetDefinition | undefined;
    rect: DashboardRect;
    limits: { minW: number; maxW: number; minH: number; maxH: number };
}

const DEVICE_LABEL: Record<DashboardDevice, string> = {
    desktop: 'PC',
    tablet: 'タブレット',
    mobile: 'スマートフォン',
};

@Component({
    components: { GridStackAdapter },
    emits: ['select', 'commit', 'drop-widget', 'move', 'resize', 'remove'],
})
class DashboardCanvas extends Vue {
    @Prop({ required: true, type: String })
    public device!: DashboardDevice;

    @Prop({ required: true, type: Array })
    public widgets!: DashboardWidget[];

    @Prop({ required: true, type: Array })
    public definitions!: DashboardWidgetDefinition[];

    @Prop({ default: null })
    public selectedId!: string | null;

    @Prop({ default: true, type: Boolean })
    public editing!: boolean;

    @Prop({ default: false, type: Boolean })
    public touchMode!: boolean;

    public get columns(): number {
        return DASHBOARD_COLUMN_COUNT[this.device];
    }

    public get frameStyle(): Record<string, string> {
        const max = DEVICE_FRAME_MAX_WIDTH_PX[this.device];
        return max === null ? { width: '100%' } : { width: '100%', maxWidth: `${max}px` };
    }

    public get frameCaption(): string {
        const max = DEVICE_FRAME_MAX_WIDTH_PX[this.device];
        const label = DEVICE_LABEL[this.device];
        return max === null ? `${label} (${this.columns} 列)` : `${label} 表示幅 約 ${max}px (${this.columns} 列)`;
    }

    public get staticGridStyle(): Record<string, string> {
        return {
            gridTemplateColumns: `repeat(${this.columns}, minmax(0, 1fr))`,
            gridAutoRows: `${DASHBOARD_CELL_HEIGHT_PX}px`,
        };
    }

    /** 列数の範囲へ収めた全件 (保存値は変えない) */
    public get cells(): CanvasCell[] {
        // 保存値の type は未知の種別も含む文字列。未登録なら definition は undefined になる
        const definitionByType = new Map<string, DashboardWidgetDefinition>(this.definitions.map(def => [def.type, def]));
        return this.widgets.map(widget => {
            const definition = definitionByType.get(widget.type);
            return {
                widget,
                definition,
                rect: clampRect(widget, definition, this.device),
                limits: getSizeLimits(definition, this.device),
            };
        });
    }

    /** 編集中は非表示のウィジェットも薄く残す (選べないと戻せないため)。通常表示では出さない */
    public get visibleCells(): CanvasCell[] {
        return this.editing ? this.cells : this.cells.filter(cell => !isWidgetHidden(cell.widget));
    }

    public get gridItems(): GridAdapterItem[] {
        return this.cells.map(cell => ({
            id: cell.widget.id,
            ...cell.rect,
            minW: cell.limits.minW,
            minH: cell.limits.minH,
            maxW: cell.limits.maxW,
            maxH: cell.limits.maxH,
        }));
    }

    public isHidden(widget: DashboardWidget): boolean {
        return isWidgetHidden(widget);
    }

    public cellTitle(cell: CanvasCell): string {
        const custom = cell.widget.settings.customTitle;
        if (typeof custom === 'string' && custom !== '') {
            return custom;
        }
        return cell.definition?.name ?? '非対応のウィジェット';
    }

    public cellSubtitle(cell: CanvasCell): string {
        return cell.definition ? cell.definition.description : 'この種類は現在利用できません (設定は保持されます)';
    }

    public cellLabel(cell: CanvasCell): string {
        return `${this.cellTitle(cell)} (${cell.rect.w}×${cell.rect.h})`;
    }

    public onSelect(id: string | null): void {
        this.$emit('select', id);
    }

    public onBackgroundClick(): void {
        this.$emit('select', null);
    }

    /** GridStack の操作完了。全件の矩形を親へ渡す */
    public onGridCommit(payload: GridCommitPayload): void {
        this.$emit('commit', payload);
    }

    /**
     * キーボード操作。矢印で移動、Shift + 矢印でサイズ変更、Delete で削除。
     * ドラッグが使えない利用者のための代替操作。
     */
    public onCellKeydown(event: KeyboardEvent, cell: CanvasCell): void {
        if (!this.editing) {
            return;
        }
        const step: Record<string, [number, number, number, number]> = {
            ArrowLeft: [-1, 0, 0, 0],
            ArrowRight: [1, 0, 0, 0],
            ArrowUp: [0, -1, 0, 0],
            ArrowDown: [0, 1, 0, 0],
        };
        const delta = step[event.key];
        if (delta) {
            event.preventDefault();
            if (event.shiftKey) {
                // Shift 併用はサイズ変更 (右・下で広げ、左・上で狭める)
                this.$emit('resize', { id: cell.widget.id, dw: delta[0], dh: delta[1] });
            } else {
                this.$emit('move', { id: cell.widget.id, dx: delta[0], dy: delta[1] });
            }
            return;
        }
        if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault();
            this.$emit('remove', cell.widget.id);
            return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            this.onSelect(cell.widget.id);
        }
    }

    public onDragOver(event: DragEvent): void {
        if (!this.editing || !event.dataTransfer?.types.includes(PALETTE_DRAG_MIME)) {
            return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
    }

    /** パレットからのドロップ位置を列・行へ換算して親へ渡す */
    public onDrop(event: DragEvent): void {
        if (!this.editing) {
            return;
        }
        const type = event.dataTransfer?.getData(PALETTE_DRAG_MIME);
        const surface = this.$refs.surface as HTMLElement | undefined;
        if (!type || !surface) {
            return;
        }
        event.preventDefault();
        const box = surface.getBoundingClientRect();
        const columnWidth = box.width / this.columns;
        const x = Math.min(this.columns - 1, Math.max(0, Math.floor((event.clientX - box.left) / columnWidth)));
        const y = Math.max(0, Math.floor((event.clientY - box.top) / DASHBOARD_CELL_HEIGHT_PX));
        this.$emit('drop-widget', { type, x, y });
    }
}

export default toNative(DashboardCanvas);
</script>

<style lang="sass" scoped>
.dash-canvas
    width: 100%
    display: flex
    justify-content: center

.dash-device-frame
    margin: 0 auto
    min-width: 0

.dash-device-caption
    padding: 0 0 6px 2px

.dash-canvas-surface
    position: relative
    width: 100%
    min-height: 240px
    border-radius: 8px
    background: rgba(var(--v-theme-on-surface), 0.03)
    border: 1px dashed rgba(var(--v-theme-on-surface), 0.18)

.dash-static-grid
    display: grid
    gap: 0
    padding: 0

.dash-static-item,
.grid-stack-item
    min-width: 0

.dash-cell
    height: 100%
    box-sizing: border-box
    padding: 6px
    display: flex
    flex-direction: column
    min-width: 0
    outline: none

.dash-cell
    .dash-cell-head
        display: flex
        align-items: center
        gap: 4px
        min-height: 28px
        min-width: 0
        background: rgb(var(--v-theme-surface))
        border-radius: 6px
        padding: 0 6px
        border: 1px solid rgba(var(--v-theme-on-surface), 0.12)
    .dash-cell-title
        flex: 1 1 auto
        min-width: 0
        overflow: hidden
        text-overflow: ellipsis
        white-space: nowrap
    .dash-cell-size
        flex: 0 0 auto
    .dash-cell-placeholder
        flex: 1 1 auto
        min-height: 0
        display: flex
        align-items: center
        gap: 6px
        padding: 6px
        overflow: hidden
        background: rgb(var(--v-theme-surface))
        border-radius: 6px
        border: 1px solid rgba(var(--v-theme-on-surface), 0.12)
    &.is-selected
        .dash-cell-head, .dash-cell-placeholder
            border-color: rgb(var(--v-theme-primary))
            box-shadow: 0 0 0 2px rgba(var(--v-theme-primary), 0.35)
    &.is-hidden
        opacity: 0.45

.dash-drag-handle
    cursor: grab
    touch-action: none
    min-width: 28px
    min-height: 28px
    display: inline-flex
    align-items: center
    justify-content: center

.is-editing
    .dash-cell
        cursor: pointer
</style>
