<template>
    <v-card variant="outlined" class="edcb-card">
        <v-table class="edcb-table">
            <template v-slot:default>
                <thead>
                    <tr>
                        <th class="title-col">番組名</th>
                        <th class="num-col">drops</th>
                        <th class="num-col">scrambles</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="row in rows" :key="row.item.recordedId">
                        <td class="title-col">
                            <div class="title-text">{{ row.item.title }}</div>
                            <div class="text-caption text-medium-emphasis meta-line">録画 {{ row.item.recordedId }} ・ {{ row.item.fileName }}</div>
                        </td>
                        <td class="num-col" v-bind:class="{ 'is-zero': row.item.drops === 0 }">{{ row.dropsText }}</td>
                        <td class="num-col" v-bind:class="{ 'is-zero': row.item.scrambles === 0 }">{{ row.scramblesText }}</td>
                    </tr>
                </tbody>
            </template>
        </v-table>

        <div v-if="rows.length === 0" class="pa-4 text-body-2 text-medium-emphasis">{{ emptyText }}</div>

        <div class="d-flex flex-column align-center pa-2">
            <div class="text-caption text-medium-emphasis mb-1">{{ rangeText }}</div>
            <v-pagination
                v-if="totalPages > 1"
                :model-value="page"
                :circle="false"
                :length="totalPages"
                :total-visible="isMobile === true ? 3 : 7"
                :show-first-last-page="isMobile === false"
                :density="isMobile === true ? 'comfortable' : 'default'"
                aria-label="ページ切り替え"
                @update:model-value="onMovePage"
            ></v-pagination>
        </div>
    </v-card>
</template>

<script lang="ts">
import { EdcbDropRow } from '@/model/api/edcb/EdcbViewTypes';
import { resolveEdcbTotalPages } from '@/util/EdcbViewUtil';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

@Component({})
class EdcbDropTable extends Vue {
    @Prop({ required: true })
    public rows!: EdcbDropRow[];

    @Prop({ required: true })
    public total!: number;

    @Prop({ required: true })
    public page!: number;

    @Prop({ required: true })
    public pageSize!: number;

    @Prop({ required: false, default: '' })
    public emptyText!: string;

    get isMobile(): boolean {
        return this.$vuetify.display.smAndDown;
    }

    get totalPages(): number {
        return resolveEdcbTotalPages(this.total, this.pageSize);
    }

    get rangeText(): string {
        if (this.total === 0) return '0 件';
        const from = (this.page - 1) * this.pageSize + 1;
        const to = Math.min(this.page * this.pageSize, this.total);

        return `${from.toLocaleString('ja-JP')}〜${to.toLocaleString('ja-JP')} 件 / 全 ${this.total.toLocaleString('ja-JP')} 件`;
    }

    public onMovePage(value: number): void {
        if (value < 1 || value > this.totalPages || value === this.page) return;
        this.$emit('page', value);
    }
}

export default toNative(EdcbDropTable);
</script>

<style lang="sass" scoped>
.edcb-card
    overflow: hidden

.edcb-table
    .title-col
        min-width: 0

    .num-col
        width: 96px
        text-align: right
        white-space: nowrap
        font-variant-numeric: tabular-nums

    .num-col.is-zero
        color: rgba(var(--v-theme-on-surface), 0.6)

    .title-text
        word-break: break-word

    .meta-line
        word-break: break-all

    tbody > tr > td
        padding-top: 6px !important
        padding-bottom: 6px !important
        vertical-align: top
</style>
