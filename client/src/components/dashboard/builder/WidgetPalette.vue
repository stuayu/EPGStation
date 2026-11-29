<template>
    <div class="widget-palette d-flex flex-column">
        <div class="pa-3 pb-2">
            <v-text-field
                v-model="keyword"
                density="compact"
                variant="outlined"
                hide-details
                clearable
                prepend-inner-icon="mdi-magnify"
                placeholder="ウィジェットを検索"
                aria-label="ウィジェットを検索"
            ></v-text-field>
        </div>

        <div class="palette-list overflow-y-auto px-3 pb-3">
            <div v-if="groups.length === 0" class="text-body-2 text-medium-emphasis py-4 text-center">
                一致するウィジェットはありません
            </div>

            <div v-for="group in groups" :key="group.category" class="mb-3">
                <div class="text-overline text-medium-emphasis px-1 mb-1">{{ group.category }}</div>
                <div v-for="item in group.items" :key="item.definition.type" class="palette-item-wrap mb-2">
                    <div
                        class="palette-item d-flex align-center pa-2"
                        :class="{ 'is-disabled': item.disabledReason !== null }"
                        :draggable="item.disabledReason === null && draggable"
                        :aria-disabled="item.disabledReason !== null ? 'true' : 'false'"
                        v-on:dragstart="onDragStart($event, item)"
                    >
                        <v-icon :icon="item.definition.icon" class="mr-2" size="small"></v-icon>
                        <div class="flex-grow-1 min-w-0">
                            <div class="text-body-2 font-weight-medium palette-name">{{ item.definition.name }}</div>
                            <div class="text-caption text-medium-emphasis palette-desc">
                                {{ item.disabledReason ?? item.definition.description }}
                            </div>
                        </div>
                        <v-btn
                            class="ml-2 palette-add"
                            variant="tonal"
                            color="primary"
                            size="small"
                            min-width="44"
                            min-height="44"
                            :disabled="item.disabledReason !== null"
                            :aria-label="`${item.definition.name}を追加`"
                            v-on:click="onAdd(item)"
                        >
                            <v-icon icon="mdi-plus"></v-icon>
                        </v-btn>
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>

<script lang="ts">
/**
 * 利用できるウィジェットの一覧。カテゴリ別・検索付き。
 * クリックで追加、PC ではキャンバスへドラッグして配置できる (タッチ端末はクリックで代用する)。
 */
import { PALETTE_DRAG_MIME } from './DashboardEditOps';
import type { DashboardDevice, DashboardWidget, DashboardWidgetDefinition, DashboardWidgetType } from './DashboardBuilderTypes';
import { DASHBOARD_MAX_WIDGETS } from './DashboardBuilderTypes';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

interface PaletteItem {
    definition: DashboardWidgetDefinition;
    /** 追加できない理由 (追加可能なら null) */
    disabledReason: string | null;
}

interface PaletteGroup {
    category: string;
    items: PaletteItem[];
}

@Component({
    emits: ['add'],
})
class WidgetPalette extends Vue {
    @Prop({ required: true, type: Array })
    public definitions!: DashboardWidgetDefinition[];

    @Prop({ required: true, type: Array })
    public widgets!: DashboardWidget[];

    @Prop({ required: true, type: String })
    public device!: DashboardDevice;

    /** PC のみドラッグ配置を有効にする */
    @Prop({ default: true, type: Boolean })
    public draggable!: boolean;

    public keyword: string = '';

    public get groups(): PaletteGroup[] {
        const keyword = this.keyword.trim().toLowerCase();
        const matched = this.definitions.filter(def => {
            if (!def.devices.includes(this.device)) {
                return false;
            }
            if (keyword === '') {
                return true;
            }
            return def.name.toLowerCase().includes(keyword) || def.description.toLowerCase().includes(keyword) || def.category.toLowerCase().includes(keyword);
        });

        const groups = new Map<string, PaletteItem[]>();
        for (const definition of matched) {
            const list = groups.get(definition.category) ?? [];
            list.push({ definition, disabledReason: this.disabledReasonOf(definition.type, definition.multiple) });
            groups.set(definition.category, list);
        }
        return [...groups.entries()].map(([category, items]) => ({ category, items }));
    }

    /**
     * 追加できない理由。単一配置の重複・上限を先に判定する
     * @param type ウィジェット種別
     * @param multiple 複数配置できるか
     */
    private disabledReasonOf(type: DashboardWidgetType, multiple: boolean): string | null {
        if (this.widgets.length >= DASHBOARD_MAX_WIDGETS) {
            return `${DASHBOARD_MAX_WIDGETS} 件まで配置できます`;
        }
        if (!multiple && this.widgets.some(widget => widget.type === type)) {
            return '配置済み (1 つだけ配置できます)';
        }
        return null;
    }

    public onAdd(item: PaletteItem): void {
        if (item.disabledReason !== null) {
            return;
        }
        this.$emit('add', item.definition.type);
    }

    public onDragStart(event: DragEvent, item: PaletteItem): void {
        if (item.disabledReason !== null || !event.dataTransfer) {
            event.preventDefault();
            return;
        }
        event.dataTransfer.setData(PALETTE_DRAG_MIME, item.definition.type);
        event.dataTransfer.effectAllowed = 'copy';
    }
}

export default toNative(WidgetPalette);
</script>

<style lang="sass" scoped>
.widget-palette
    height: 100%
    min-height: 0

.palette-list
    flex: 1 1 auto
    min-height: 0

.palette-item
    border: 1px solid rgba(var(--v-theme-on-surface), 0.12)
    border-radius: 8px
    cursor: grab
    user-select: none
    &.is-disabled
        opacity: 0.5
        cursor: default

.palette-name, .palette-desc
    white-space: normal
    overflow-wrap: anywhere

.min-w-0
    min-width: 0
</style>
