<template>
    <div class="widget-settings-form">
        <template v-for="field in fields" :key="field.key">
            <v-text-field
                v-if="field.type === 'number'"
                :model-value="numberValue(field.key)"
                :label="field.label"
                type="number"
                :min="field.min"
                :max="field.max"
                density="compact"
                class="mb-2"
                @update:model-value="(v: string | number) => setValue(field.key, toNumber(v))"
            ></v-text-field>
            <v-text-field
                v-else-if="field.type === 'text'"
                :model-value="textValue(field.key)"
                :label="field.label"
                :counter="field.maxLength"
                :maxlength="field.maxLength"
                density="compact"
                class="mb-2"
                @update:model-value="(v: string) => setValue(field.key, v)"
            ></v-text-field>
            <v-switch
                v-else-if="field.type === 'boolean'"
                :model-value="booleanValue(field.key)"
                :label="field.label"
                color="primary"
                density="compact"
                hide-details
                class="mb-2"
                @update:model-value="(v: boolean | null) => setValue(field.key, v === true)"
            ></v-switch>
            <v-select
                v-else-if="field.type === 'select'"
                :model-value="selectValue(field.key)"
                :items="field.options"
                item-title="title"
                item-value="value"
                :label="field.label"
                density="compact"
                class="mb-2"
                @update:model-value="(v: string | number) => setValue(field.key, v)"
            ></v-select>
            <v-select
                v-else-if="field.type === 'multiselect'"
                :model-value="multiValue(field.key)"
                :items="field.options"
                item-title="title"
                item-value="value"
                :label="field.label"
                multiple
                chips
                closable-chips
                density="compact"
                class="mb-2"
                @update:model-value="(v: (string | number)[]) => setValue(field.key, v)"
            ></v-select>
        </template>
    </div>
</template>

<script lang="ts">
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import { DashboardWidgetKind, normalizeWidgetSettings, WIDGET_SETTINGS_SCHEMA, WidgetSettingField, WidgetSettings } from './widgetSettings';

/**
 * ウィジェット固有設定の汎用フォーム
 * 項目定義 (WIDGET_SETTINGS_SCHEMA) から描く。値を変えるたびに normalizeWidgetSettings を通した全体を emit するため、
 * 親が受け取る設定は常に検証済みになる。ウィジェットの追加時はスキーマへ項目を足すだけで設定画面に出る。
 */
@Component({})
class WidgetSettingsForm extends Vue {
    @Prop({ required: true })
    public kind!: DashboardWidgetKind;

    @Prop({ required: true })
    public modelValue!: WidgetSettings;

    get fields(): readonly WidgetSettingField[] {
        return WIDGET_SETTINGS_SCHEMA[this.kind];
    }

    /** 保存値で省略された項目も、カード本体と同じ正規化済みの値を表示する。表示だけでは保存しない。 */
    private get displayValues(): Record<string, unknown> {
        return normalizeWidgetSettings(this.kind, this.modelValue) as unknown as Record<string, unknown>;
    }

    public numberValue(key: string): number | null {
        const value = this.displayValues[key];
        return typeof value === 'number' ? value : null;
    }

    public textValue(key: string): string {
        const value = this.displayValues[key];
        return typeof value === 'string' ? value : '';
    }

    public booleanValue(key: string): boolean {
        return this.displayValues[key] === true;
    }

    public selectValue(key: string): string | number | null {
        const value = this.displayValues[key];
        return typeof value === 'string' || typeof value === 'number' ? value : null;
    }

    public multiValue(key: string): (string | number)[] {
        const value = this.displayValues[key];
        return Array.isArray(value) ? (value as (string | number)[]) : [];
    }

    /**
     * 入力中の空文字・不正値は数値にしない (正規化で既定値へ戻る)
     */
    public toNumber(value: string | number): number {
        return typeof value === 'number' ? value : Number(value);
    }

    /**
     * 1 項目を書き換え、検証済みの設定全体を親へ返す
     * @param key: 項目キー
     * @param value: 新しい値
     */
    public setValue(key: string, value: unknown): void {
        const draft: Record<string, unknown> = { ...(this.modelValue as unknown as Record<string, unknown>), [key]: value };
        const normalized = normalizeWidgetSettings(this.kind, draft);
        this.$emit('update:modelValue', normalized);
    }
}

export default toNative(WidgetSettingsForm);
</script>
