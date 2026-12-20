<template>
    <div class="edcb-autoadd-matches" data-testid="edcb-autoadd-matches">
        <div class="d-flex flex-wrap align-center ga-2 mb-1">
            <div class="text-subtitle-2">この条件で予約される番組</div>
            <v-btn size="small" variant="tonal" :loading="loading === true" :disabled="loading === true" aria-label="選ばれる番組を確認" v-on:click="check">確認する</v-btn>
        </div>
        <div class="text-caption text-medium-emphasis mb-2">
            EDCB 自身の番組検索で、これから放送される番組を調べます (何も変更しません)。録画済みの番組を除く指定は反映されません。{{ stale === true ? '条件を変えたので、もう一度確認してください。' : '' }}
        </div>
        <v-alert v-if="errorMessage !== ''" type="warning" density="compact" variant="tonal" class="mb-2" role="status">{{ errorMessage }}</v-alert>
        <template v-if="matches !== null">
            <div class="text-body-2 mb-1" :class="{ 'text-medium-emphasis': stale === true }" role="status">{{ summary }}</div>
            <ul class="match-list" :class="{ stale: stale === true }">
                <li v-for="item in matches.items" :key="`${item.eventId}-${item.startAt}-${item.channelId}`" class="match-item">
                    <div class="match-title">{{ item.title !== '' ? item.title : '(番組名なし)' }}</div>
                    <div class="text-caption text-medium-emphasis">{{ formatTime(item) }}</div>
                </li>
            </ul>
        </template>
    </div>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import { describeEdcbControlError, describeEdcbMatchesSummary, formatEdcbMatchTime } from '@/util/EdcbViewUtil';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

/**
 * 自動予約の条件で選ばれる番組の確認。EDCB 自身の番組検索で、これから放送される番組を最大 50 件と総数で出す。
 * 編集中 (保存前) の条件も確認できる。確認したあとに条件が変わったら、結果は薄くして「もう一度確認」を促す
 */
@Component({})
class EdcbAutoAddMatches extends Vue {
    private apiModel: IEdcbApiModel = container.get<IEdcbApiModel>('IEdcbApiModel');

    /** 条件の元にする EDCB の自動予約 ID */
    @Prop({ required: true }) public autoAddId!: number;
    /** 保存前の編集 (変更した項目だけ。なければ現在の条件) */
    @Prop({ default: null }) public edits!: apid.EdcbAutoAddChgOption | null;

    public matches: apid.EdcbAutoAddMatches | null = null;
    public loading: boolean = false;
    public errorMessage: string = '';
    /** 確認したあとに条件が変わったか */
    public stale: boolean = false;

    private generation: number = 0;

    get summary(): string {
        return this.matches === null ? '' : describeEdcbMatchesSummary(this.matches);
    }

    public formatTime(item: apid.EdcbAutoAddMatchItem): string {
        return formatEdcbMatchTime(item);
    }

    @Watch('edits', { deep: true })
    public onEditsChange(): void {
        if (this.matches !== null) this.stale = true;
    }

    /** 確認する。古い応答で表示を上書きしないよう世代番号を持つ。入力の問題 (400) などは理由を出す */
    public async check(): Promise<void> {
        if (this.loading === true) return;
        const generation = ++this.generation;
        this.loading = true;
        this.errorMessage = '';
        try {
            const matches = await this.apiModel.previewControlAutoAddMatches({ ...(this.edits ?? {}), id: this.autoAddId });
            if (generation !== this.generation) return;
            this.matches = matches;
            this.stale = false;
        } catch (err) {
            console.error(err);
            if (generation === this.generation) {
                const view = describeEdcbControlError(err);
                // 汎用の文言 (予約の操作に失敗…) は、この確認には合わないので言い換える
                this.errorMessage = view.kind === 'other' ? '選ばれる番組を確認できませんでした。' : view.message;
            }
        } finally {
            if (generation === this.generation) this.loading = false;
        }
    }
}

export default toNative(EdcbAutoAddMatches);
</script>

<style lang="sass" scoped>
.match-list
    list-style: none
    padding: 0
    margin: 0
    max-height: 280px
    overflow: auto

    &.stale
        opacity: 0.5

.match-item
    padding: 4px 0
    border-top: 1px solid rgba(128, 128, 128, 0.2)

.match-title
    overflow-wrap: anywhere
    font-size: 0.875rem
</style>
