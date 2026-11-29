<template>
    <div class="followed-series-settings">
        <v-autocomplete
            :model-value="modelValue.seriesIds"
            :items="series"
            item-title="title"
            item-value="id"
            label="表示するシリーズ"
            multiple
            chips
            closable-chips
            clearable
            density="compact"
            :loading="loading"
            :hint="hint"
            persistent-hint
            @update:model-value="onSelection"
        ></v-autocomplete>
        <v-text-field
            :model-value="modelValue.limit"
            label="表示件数"
            type="number"
            min="1"
            max="20"
            density="compact"
            @update:model-value="onLimit"
        ></v-text-field>
    </div>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import ISeriesApiModel, { SeriesListItem } from '@/model/api/series/ISeriesApiModel';
import { FollowedSeriesSettings } from './widgetSettings';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

@Component({})
class FollowedSeriesSettingsForm extends Vue {
    @Prop({ required: true }) public modelValue!: FollowedSeriesSettings;
    public series: SeriesListItem[] = [];
    public loading = false;
    private api = container.get<ISeriesApiModel>('ISeriesApiModel');

    public created(): void { void this.load(); }
    public get hint(): string { return this.loading ? 'シリーズを取得中です' : `${this.series.length} 件の既存シリーズから選択。選択内容は個人レイアウトへ保存されます。`; }
    public async load(): Promise<void> {
        this.loading = true;
        try {
            const result = await this.api.list({ offset: 0, limit: 100, sort: 'updatedAt', order: 'desc' });
            this.series = result.items;
        } catch (error) { console.error(error); this.series = []; }
        finally { this.loading = false; }
    }
    public onSelection(value: unknown): void {
        const seriesIds = Array.isArray(value) ? [...new Set(value.filter((id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0))].slice(0, 100) : [];
        this.$emit('update:modelValue', { ...this.modelValue, seriesIds });
    }
    public onLimit(value: string | number): void {
        const limit = Math.max(1, Math.min(20, Math.trunc(Number(value) || 1)));
        this.$emit('update:modelValue', { ...this.modelValue, limit });
    }
}
export default toNative(FollowedSeriesSettingsForm);
</script>
