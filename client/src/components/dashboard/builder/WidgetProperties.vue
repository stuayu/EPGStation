<template>
    <div class="widget-properties d-flex flex-column">
        <div v-if="widget === null" class="pa-4 text-body-2 text-medium-emphasis">
            ウィジェットを選ぶと、表示名・移動・サイズ・固有設定を編集できます。
        </div>

        <template v-else>
            <div v-if="!settingsOnly" class="pa-4 pb-2">
                <div class="d-flex align-center">
                    <v-icon :icon="definition?.icon ?? 'mdi-help-box-outline'" class="mr-2"></v-icon>
                    <div class="text-subtitle-1 font-weight-medium prop-name">{{ definition?.name ?? '非対応のウィジェット' }}</div>
                </div>
                <div class="text-caption text-medium-emphasis mt-1 prop-desc">
                    {{ definition?.description ?? 'この種類は現在利用できません。設定は保持されます。' }}
                </div>
            </div>

            <div class="px-4 pb-4">
                <section v-if="!settingsOnly" class="prop-section">
                    <v-text-field
                        v-model="titleDraft"
                        label="表示名"
                        density="compact"
                        variant="outlined"
                        :placeholder="definition?.name ?? ''"
                        hint="空欄にすると既定の表示名を使います"
                        persistent-hint
                        maxlength="40"
                        counter="40"
                        aria-label="表示名"
                        v-on:update:focused="onTitleFocus"
                        v-on:keydown.enter="commitTitle"
                    ></v-text-field>
                </section>

                <section v-if="!settingsOnly" class="prop-section">
                    <div class="text-subtitle-2 mb-2">移動</div>
                    <div class="d-flex align-center flex-wrap ga-3">
                        <div class="move-pad">
                            <v-btn class="pad-up" icon="mdi-arrow-up" variant="tonal" min-width="44" min-height="44" aria-label="上へ移動" :disabled="widget.y <= 0" v-on:click="moveBy(0, -1)"></v-btn>
                            <v-btn class="pad-left" icon="mdi-arrow-left" variant="tonal" min-width="44" min-height="44" aria-label="左へ移動" :disabled="widget.x <= 0" v-on:click="moveBy(-1, 0)"></v-btn>
                            <div class="pad-center text-caption text-medium-emphasis">{{ widget.x + 1 }},{{ widget.y + 1 }}</div>
                            <v-btn class="pad-right" icon="mdi-arrow-right" variant="tonal" min-width="44" min-height="44" aria-label="右へ移動" :disabled="widget.x + widget.w >= columns" v-on:click="moveBy(1, 0)"></v-btn>
                            <v-btn class="pad-down" icon="mdi-arrow-down" variant="tonal" min-width="44" min-height="44" aria-label="下へ移動" v-on:click="moveBy(0, 1)"></v-btn>
                        </div>
                        <div class="text-caption text-medium-emphasis flex-grow-1 min-w-0">
                            ボタンで 1 マスずつ動かします。重なる場合は他のウィジェットが下へ押し下げられます。
                        </div>
                    </div>
                </section>

                <section v-if="!settingsOnly" class="prop-section">
                    <div class="text-subtitle-2 mb-2">サイズ</div>
                    <div class="size-row d-flex align-center mb-2">
                        <span class="text-body-2 size-label">幅</span>
                        <v-btn icon="mdi-minus" variant="tonal" min-width="44" min-height="44" aria-label="幅を狭める" :disabled="widget.w <= limits.minW" v-on:click="resizeTo(widget.w - 1, widget.h)"></v-btn>
                        <span class="size-value text-body-1 text-center">{{ widget.w }} / {{ columns }} 列</span>
                        <v-btn icon="mdi-plus" variant="tonal" min-width="44" min-height="44" aria-label="幅を広げる" :disabled="widget.w >= limits.maxW" v-on:click="resizeTo(widget.w + 1, widget.h)"></v-btn>
                    </div>
                    <div class="size-row d-flex align-center">
                        <span class="text-body-2 size-label">高さ</span>
                        <v-btn icon="mdi-minus" variant="tonal" min-width="44" min-height="44" aria-label="高さを下げる" :disabled="widget.h <= limits.minH" v-on:click="resizeTo(widget.w, widget.h - 1)"></v-btn>
                        <span class="size-value text-body-1 text-center">{{ widget.h }} 行</span>
                        <v-btn icon="mdi-plus" variant="tonal" min-width="44" min-height="44" aria-label="高さを上げる" :disabled="widget.h >= limits.maxH" v-on:click="resizeTo(widget.w, widget.h + 1)"></v-btn>
                    </div>
                </section>

                <section v-if="!settingsOnly" class="prop-section">
                    <v-switch
                        :model-value="!isHidden(widget)"
                        color="primary"
                        density="compact"
                        hide-details
                        inset
                        label="ホーム画面に表示する"
                        v-on:update:model-value="onVisibleChange"
                    ></v-switch>
                    <div class="text-caption text-medium-emphasis mt-1">オフの間も配置は保持されます。</div>
                </section>

                <section class="prop-section">
                    <div class="text-subtitle-2 mb-2">ウィジェットの設定</div>
                    <slot name="settings" :widget="widget" :definition="definition" :device="device" :apply="applySettings">
                        <div v-if="genericFields.length === 0" class="text-body-2 text-medium-emphasis">
                            この種類に編集できる項目はありません。
                        </div>
                        <template v-for="field in genericFields" :key="field.key">
                            <v-switch
                                v-if="field.kind === 'boolean'"
                                :model-value="field.value === true"
                                color="primary"
                                density="compact"
                                hide-details
                                inset
                                :label="field.key"
                                class="mb-2"
                                v-on:update:model-value="(value) => emitSetting(field.key, value === true)"
                            ></v-switch>
                            <v-text-field
                                v-else
                                v-model="settingDrafts[field.key]"
                                :label="field.key"
                                :type="field.kind === 'number' ? 'number' : 'text'"
                                density="compact"
                                variant="outlined"
                                class="mb-2"
                                v-on:update:focused="(focused) => onSettingFocus(field.key, focused)"
                            ></v-text-field>
                        </template>
                    </slot>
                </section>

                <section v-if="!settingsOnly" class="prop-section d-flex flex-wrap ga-2">
                    <v-btn variant="tonal" prepend-icon="mdi-content-copy" :disabled="!canDuplicate" v-on:click="$emit('duplicate')">複製</v-btn>
                    <v-btn variant="tonal" color="error" prepend-icon="mdi-delete-outline" v-on:click="$emit('remove')">削除</v-btn>
                </section>
            </div>
        </template>
    </div>
</template>

<script lang="ts">
/**
 * 選択中ウィジェットのプロパティ。表示名・移動・サイズ・表示切替・固有設定を編集する。
 * 固有設定は `settings` スロットで差し替えられる。スロットが無いときは定義の既定値の型から汎用フォームを作る。
 * テキスト入力は離れたとき (update:focused) に確定する。1 文字ごとに履歴を積まないため。
 */
import { DASHBOARD_COLUMN_COUNT, getSizeLimits, isWidgetHidden } from './DashboardEditOps';
import type { DashboardDevice, DashboardWidget, DashboardWidgetDefinition, WidgetSettings } from './DashboardBuilderTypes';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';

interface GenericField {
    key: string;
    kind: 'boolean' | 'number' | 'string';
    value: unknown;
}

@Component({
    emits: ['title', 'update-rect', 'toggle-hidden', 'settings', 'duplicate', 'remove'],
})
class WidgetProperties extends Vue {
    @Prop({ default: null })
    public widget!: DashboardWidget | null;

    @Prop({ default: null })
    public definition!: DashboardWidgetDefinition | null;

    @Prop({ required: true, type: String })
    public device!: DashboardDevice;

    /** 複製できるか (上限・単一配置の判定は親が行い、結果を返す) */
    @Prop({ default: true, type: Boolean })
    public canDuplicate!: boolean;

    @Prop({ default: false, type: Boolean })
    public settingsOnly!: boolean;

    public titleDraft: string = '';
    public settingDrafts: Record<string, string> = {};

    public isHidden(widget: DashboardWidget): boolean {
        return isWidgetHidden(widget);
    }

    public get columns(): number {
        return DASHBOARD_COLUMN_COUNT[this.device];
    }

    public get limits(): { minW: number; maxW: number; minH: number; maxH: number } {
        return getSizeLimits(this.definition ?? undefined, this.device);
    }

    /** 固有設定の汎用フォーム。既定値の型 (boolean / number / string) で作り、配列・オブジェクトは対象外 */
    public get genericFields(): GenericField[] {
        if (this.widget === null) {
            return [];
        }
        const keys = new Set<string>([
            ...Object.keys(this.definition?.defaultSettings ?? {}),
            ...Object.keys(this.widget.settings),
        ]);
        keys.delete('customTitle');
        const fields: GenericField[] = [];
        for (const key of keys) {
            const value = this.widget.settings[key] ?? this.definition?.defaultSettings[key];
            if (typeof value === 'boolean') {
                fields.push({ key, kind: 'boolean', value });
            } else if (typeof value === 'number') {
                fields.push({ key, kind: 'number', value });
            } else if (typeof value === 'string') {
                fields.push({ key, kind: 'string', value });
            }
        }
        return fields;
    }

    /** カスタム設定フォームも汎用設定と同じ下書きの更新へ渡す。 */
    public applySettings(settings: WidgetSettings): void {
        if (this.widget !== null) this.$emit('settings', settings);
    }

    /** 選択が変わったら下書きを作り直す */
    @Watch('widget', { immediate: true, deep: true })
    public onWidgetChanged(): void {
        this.titleDraft = typeof this.widget?.settings.customTitle === 'string' ? this.widget.settings.customTitle : '';
        const drafts: Record<string, string> = {};
        for (const field of this.genericFields) {
            if (field.kind !== 'boolean') {
                drafts[field.key] = String(field.value);
            }
        }
        this.settingDrafts = drafts;
    }

    public onTitleFocus(focused: boolean): void {
        if (!focused) {
            this.commitTitle();
        }
    }

    public commitTitle(): void {
        if (this.widget === null) {
            return;
        }
        const current = typeof this.widget.settings.customTitle === 'string' ? this.widget.settings.customTitle : '';
        if (this.titleDraft.trim() !== current.trim()) {
            this.$emit('title', this.titleDraft);
        }
    }

    public moveBy(dx: number, dy: number): void {
        if (this.widget === null) {
            return;
        }
        this.$emit('update-rect', { x: this.widget.x + dx, y: this.widget.y + dy });
    }

    public resizeTo(w: number, h: number): void {
        this.$emit('update-rect', { w, h });
    }

    public onVisibleChange(visible: boolean | null): void {
        this.$emit('toggle-hidden', visible !== true);
    }

    public onSettingFocus(key: string, focused: boolean): void {
        if (focused || this.widget === null) {
            return;
        }
        const field = this.genericFields.find(item => item.key === key);
        const raw = this.settingDrafts[key] ?? '';
        if (!field) {
            return;
        }
        if (field.kind === 'number') {
            const parsed = Number(raw);
            if (raw.trim() !== '' && Number.isFinite(parsed)) {
                this.emitSetting(key, parsed);
            }
            return;
        }
        this.emitSetting(key, raw);
    }

    public emitSetting(key: string, value: unknown): void {
        if (this.widget === null) {
            return;
        }
        const settings: WidgetSettings = { ...this.widget.settings, [key]: value };
        this.$emit('settings', settings);
    }
}

export default toNative(WidgetProperties);
</script>

<style lang="sass" scoped>
.widget-properties
    min-height: 0

.prop-name, .prop-desc
    white-space: normal
    overflow-wrap: anywhere

.prop-section
    padding-top: 12px
    border-top: 1px solid rgba(var(--v-theme-on-surface), 0.1)
    min-width: 0

.move-pad
    display: grid
    grid-template-columns: 44px 44px 44px
    grid-template-rows: 44px 44px 44px
    gap: 4px
    justify-items: center
    align-items: center
    .pad-up
        grid-column: 2
        grid-row: 1
    .pad-left
        grid-column: 1
        grid-row: 2
    .pad-center
        grid-column: 2
        grid-row: 2
    .pad-right
        grid-column: 3
        grid-row: 2
    .pad-down
        grid-column: 2
        grid-row: 3

.size-row
    gap: 8px
    .size-label
        width: 40px
        flex: 0 0 auto
    .size-value
        flex: 1 1 auto
        min-width: 0

.min-w-0
    min-width: 0
</style>
