<template>
    <v-alert :type="failed === 0 ? 'success' : 'warning'" variant="tonal" class="mb-3">
        <div class="text-body-2 font-weight-medium">{{ title }}: {{ succeededLabel }} {{ succeededText }} 件 / {{ failedLabel }} {{ failedText }} 件 (全 {{ totalText }} 件)</div>
        <div v-if="failures.length > 0" class="mt-2">
            <v-expansion-panels class="edcb-failures">
                <v-expansion-panel :title="`${failedLabel}の理由 (${failures.length} 件)`" :value="1">
                    <v-expansion-panel-text>
                        <ul class="pl-4 mb-0 failure-list">
                            <li v-for="failure in visibleFailures" :key="failure.idLabel" class="text-body-2 mb-1">
                                <span class="font-weight-medium">{{ failure.idLabel }}</span>: {{ failure.reason }}
                            </li>
                        </ul>
                        <div v-if="hiddenCount > 0" class="text-caption text-medium-emphasis mt-2">他 {{ hiddenCountText }} 件 (一覧を読み直して状態を確認してください)</div>
                    </v-expansion-panel-text>
                </v-expansion-panel>
            </v-expansion-panels>
        </div>
        <div class="d-flex justify-end mt-2">
            <v-btn size="small" variant="text" @click="$emit('dismiss')">閉じる</v-btn>
        </div>
    </v-alert>
</template>

<script lang="ts">
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/** 失敗理由を一度に並べる上限。数千件の失敗でも画面が長くなりすぎないようにする */
const MAX_VISIBLE_FAILURES = 50;

@Component({})
class EdcbResultPanel extends Vue {
    /** 何の実行結果か (例: 予約の取り込み) */
    @Prop({ required: true })
    public title!: string;

    @Prop({ required: true })
    public succeeded!: number;

    /** 成功側の項目名 (予約の取り込みは「成功」、ドロップの同期は「保存」が自然なため) */
    @Prop({ required: false, default: '成功' })
    public succeededLabel!: string;

    @Prop({ required: true })
    public failed!: number;

    /** 失敗とまとめて見せる項目の名前 (例: 失敗 / 未保存) */
    @Prop({ required: true })
    public failedLabel!: string;

    @Prop({ required: true })
    public failures!: { idLabel: string; reason: string }[];

    get total(): number {
        return this.succeeded + this.failed;
    }

    get succeededText(): string {
        return this.succeeded.toLocaleString('ja-JP');
    }

    get failedText(): string {
        return this.failed.toLocaleString('ja-JP');
    }

    get totalText(): string {
        return this.total.toLocaleString('ja-JP');
    }

    get visibleFailures(): { idLabel: string; reason: string }[] {
        return this.failures.slice(0, MAX_VISIBLE_FAILURES);
    }

    get hiddenCount(): number {
        return Math.max(0, this.failures.length - MAX_VISIBLE_FAILURES);
    }

    get hiddenCountText(): string {
        return this.hiddenCount.toLocaleString('ja-JP');
    }
}

export default toNative(EdcbResultPanel);
</script>

<style lang="sass" scoped>
.edcb-failures
    --v-expansion-panel-text-line-height: 1.5

.failure-list
    max-height: 260px
    overflow-y: auto
    word-break: break-word
</style>
