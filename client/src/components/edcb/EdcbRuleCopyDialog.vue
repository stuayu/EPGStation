<template>
    <v-dialog :model-value="modelValue" max-width="560" v-on:update:model-value="onUpdateOpen">
        <v-card data-testid="edcb-rule-copy-dialog">
            <v-card-title class="text-subtitle-1">{{ title }}</v-card-title>
            <v-card-text>
                <v-progress-linear v-if="loading === true" indeterminate class="mb-2"></v-progress-linear>
                <v-alert v-if="errorMessage !== ''" type="warning" density="compact" variant="tonal" class="mb-2">{{ errorMessage }}</v-alert>

                <!-- 下見: コピーされる内容 -->
                <template v-if="preview !== null && outcome === null">
                    <div class="text-body-2 mb-1">コピー元: {{ sourceLabel }}</div>
                    <ul class="preview-list mb-3">
                        <li v-for="line in previewLines" :key="line" class="text-body-2">{{ line }}</li>
                    </ul>

                    <v-alert v-if="preview.ok === false" type="error" density="compact" variant="tonal" class="mb-2">
                        <div class="font-weight-medium">コピーできない条件があります</div>
                        <ul class="unsupported-list">
                            <li v-for="reason in preview.unsupported" :key="reason">{{ reason }}</li>
                        </ul>
                    </v-alert>
                    <template v-else>
                        <v-alert type="warning" density="compact" variant="tonal" class="mb-2">
                            {{ targetName }}はコピー後すぐ予約を作り、録画が始まります。
                        </v-alert>
                        <v-checkbox v-model="disableSource" density="compact" hide-details :label="`コピー元の${sourceName}を無効にする (二重録画を避ける)`"></v-checkbox>
                    </template>
                </template>

                <!-- 結果 -->
                <v-alert v-if="outcome !== null" :type="outcome.severity" density="compact" variant="tonal" role="status">{{ outcome.message }}</v-alert>
            </v-card-text>
            <v-card-actions>
                <v-spacer></v-spacer>
                <v-btn variant="text" v-on:click="close">{{ outcome !== null ? '閉じる' : 'キャンセル' }}</v-btn>
                <v-btn
                    v-if="outcome === null"
                    color="primary"
                    variant="text"
                    :loading="busy === true"
                    :disabled="busy === true || preview === null || preview.ok === false"
                    v-on:click="onCopy"
                >
                    コピーする
                </v-btn>
            </v-card-actions>
        </v-card>
    </v-dialog>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import {
    describeEdcbControlError,
    describeEdcbRuleCopyPreview,
    describeEdcbRuleCopyResult,
    EdcbOperationOutcomeView,
} from '@/util/EdcbViewUtil';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

/**
 * ルールと EDCB の自動予約のコピーの確認ダイアログ。開くと下見 (変換できるか・できない理由・内容の要約) を出し、
 * コピー元を無効にするか (既定 はい。二重録画を避ける) を選んで実行する。結果 (完了・元のまま・巻き戻し・二重録画の恐れ) を
 * 文で出し、完了したら done を送る (一覧の読み直し用)。変換できないときはコピーのボタンを押せない
 */
@Component({ emits: ['update:modelValue', 'done'] })
class EdcbRuleCopyDialog extends Vue {
    private apiModel: IEdcbApiModel = container.get<IEdcbApiModel>('IEdcbApiModel');

    @Prop({ required: true }) public modelValue!: boolean;
    @Prop({ required: true }) public direction!: apid.EdcbRuleCopyDirection;
    /** コピー元の ID (ruleToEdcb は EPGStation のルール ID、edcbToRule は EDCB の自動予約 ID) */
    @Prop({ required: true }) public sourceId!: number;
    /** コピー元の表示名 (キーワードなど) */
    @Prop({ default: '' }) public sourceLabel!: string;

    public preview: apid.EdcbRuleCopyPreview | null = null;
    public loading: boolean = false;
    public busy: boolean = false;
    public errorMessage: string = '';
    public disableSource: boolean = true;
    public outcome: EdcbOperationOutcomeView | null = null;

    private generation: number = 0;

    get title(): string {
        return this.direction === 'ruleToEdcb' ? 'ルールを EDCB の自動予約にコピー' : 'EDCB の自動予約を EPGStation のルールにコピー';
    }

    get targetName(): string {
        return this.direction === 'ruleToEdcb' ? 'EDCB の自動予約' : 'EPGStation のルール';
    }

    get sourceName(): string {
        return this.direction === 'ruleToEdcb' ? 'EPGStation のルール' : 'EDCB の自動予約';
    }

    get previewLines(): string[] {
        return this.preview === null ? [] : describeEdcbRuleCopyPreview(this.preview);
    }

    /** 開くたびに状態を戻して下見を取る */
    @Watch('modelValue', { immediate: true })
    public async onOpenChange(open: boolean): Promise<void> {
        if (open === false) return;
        const generation = ++this.generation;
        this.preview = null;
        this.outcome = null;
        this.errorMessage = '';
        this.disableSource = true;
        this.loading = true;
        try {
            const preview = await this.apiModel.previewControlRuleCopy(this.direction, this.sourceId);
            if (generation === this.generation) this.preview = preview;
        } catch (err) {
            console.error(err);
            if (generation === this.generation) this.errorMessage = describeEdcbControlError(err).message;
        } finally {
            if (generation === this.generation) this.loading = false;
        }
    }

    public onUpdateOpen(value: boolean): void {
        if (this.busy === true) return;
        this.$emit('update:modelValue', value);
    }

    public close(): void {
        if (this.busy === true) return;
        this.$emit('update:modelValue', false);
    }

    /**
     * コピーを実行する。結果は常に 200 で返るので、copied / failure で説明する。通信の失敗などは理由つきで出す
     */
    public async onCopy(): Promise<void> {
        if (this.busy === true || this.preview === null || this.preview.ok === false) return;
        this.busy = true;
        this.errorMessage = '';
        try {
            const result = await this.apiModel.copyControlRule({ direction: this.direction, id: this.sourceId, disableSource: this.disableSource });
            this.outcome = describeEdcbRuleCopyResult(result, this.direction, this.disableSource);
            if (result.copied === true || result.failure === 'DuplicateRisk') {
                this.$emit('done', result);
            }
        } catch (err) {
            console.error(err);
            this.errorMessage = describeEdcbControlError(err).message;
        } finally {
            this.busy = false;
        }
    }
}

export default toNative(EdcbRuleCopyDialog);
</script>

<style lang="sass" scoped>
.preview-list
    list-style: none
    padding: 0
    margin: 0

.unsupported-list
    margin: 4px 0 0
    padding-left: 20px
    font-size: 0.8125rem
</style>
