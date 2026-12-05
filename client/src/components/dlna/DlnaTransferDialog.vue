<template>
    <v-dialog v-model="dialogModel" max-width="600" :fullscreen="isMobile === true" scrollable>
        <v-card class="transfer-card">
            <v-card-item>
                <v-card-title class="transfer-title">転送の確認</v-card-title>
                <v-card-subtitle>{{ deviceName }} から {{ items.length }} 件を取り込みます</v-card-subtitle>
            </v-card-item>
            <v-card-text>
                <p class="text-body-2 mb-3">
                    方式はストリーム保存です。機器が配信する原本画質のストリームを保存するので、機器の録画も残りコピー回数も変わりません
                    (コピーは消費しません)。保存した録画は通常の録画として扱え、オフライン保存もできます。
                    機器が許可していない録画 (機器が Move に対応している録画、原本画質でない版など) は保存できません。
                </p>

                <v-select
                    v-if="single !== null"
                    v-model="resourceIndex"
                    :items="resourceOptions"
                    item-title="title"
                    item-value="value"
                    label="画質"
                    density="compact"
                    variant="outlined"
                    hint="通常は原本画質です。変換版を選ぶと画質が下がることがあります"
                    persistent-hint
                    class="mb-2"
                ></v-select>
                <p v-else class="text-caption mb-2">
                    複数選択のため、各録画は原本画質で転送します。画質を選ぶには 1 件だけ選んでください。
                </p>
                <p class="text-caption mb-3">
                    保存先は EPGStation の録画保存先の設定 (空き容量による振り替えを含む) に従います。この画面では変更できません。
                </p>

                <v-progress-linear v-if="previewLoading" indeterminate class="mb-2"></v-progress-linear>
                <v-alert v-if="previewError !== null" type="error" density="compact" class="mb-2">{{ previewError }}</v-alert>

                <v-alert v-if="preview !== null && preview.canCreate === false" type="error" density="compact" class="mb-2">
                    転送できない録画があるため、転送を開始できません。下の理由を確認してください。
                </v-alert>
                <div v-if="preview !== null" class="entries mb-2">
                    <div class="text-subtitle-2">転送できる録画: {{ transferableCount }} / {{ previewItems.length }} 件</div>
                    <div v-for="item in previewItems" :key="item.objectId" class="text-body-2 entry-row">
                        <span class="entry-title">{{ item.title }}</span>
                        <span v-if="item.rejects.length > 0" class="text-error"> ({{ describeRejects(item.rejects) }})</span>
                    </div>
                </div>

                <v-alert v-for="warning in warnings" :key="warning.code" type="warning" variant="tonal" density="compact" class="mb-2">
                    <div class="font-weight-bold warning-title">{{ warning.title }}</div>
                    <div class="text-body-2">{{ warning.description }}</div>
                </v-alert>
                <v-checkbox
                    v-if="warnings.length > 0"
                    v-model="acknowledged"
                    density="compact"
                    hide-details
                    label="上の警告を確認し、そのうえで転送を開始します"
                ></v-checkbox>
            </v-card-text>
            <v-card-actions class="flex-wrap">
                <v-spacer></v-spacer>
                <v-btn variant="text" :disabled="submitting" v-on:click="dialogModel = false">キャンセル</v-btn>
                <v-btn color="primary" variant="flat" :loading="submitting" :disabled="canSubmit === false" v-on:click="onSubmit">
                    転送を開始
                </v-btn>
            </v-card-actions>
        </v-card>
    </v-dialog>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import { DlnaItemView } from '@/model/api/dlna/DlnaTypes';
import ITransferApiModel from '@/model/api/transfer/ITransferApiModel';
import { TransferPreviewItem } from '@/model/api/transfer/TransferTypes';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { describeDlnaResource, getDefaultResourceIndex } from '@/util/DlnaItemUtil';
import {
    buildAcknowledgeWarnings,
    buildTransferWarnings,
    canSubmitTransfer,
    collectWarningCodes,
    describeRejects,
    TransferWarningView,
} from '@/util/TransferWarningUtil';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import type * as apid from '../../../../api';

@Component({})
class DlnaTransferDialog extends Vue {
    @Prop({ required: true })
    public isOpen!: boolean;

    @Prop({ required: true })
    public deviceId!: number;

    @Prop({ default: '' })
    public deviceName!: string;

    @Prop({ default: () => [] })
    public items!: DlnaItemView[];

    private transferApi: ITransferApiModel = container.get<ITransferApiModel>('ITransferApiModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public resourceIndex: number | null = null;
    /** サーバの事前確認の結果 (転送はしていない)。作成できるかは canCreate が決める */
    public preview: apid.TransferPreviewResult | null = null;
    public previewLoading: boolean = false;
    public previewError: string | null = null;
    public acknowledged: boolean = false;
    public submitting: boolean = false;
    // 古い事前確認の応答で新しい画質の表示を上書きしないための世代
    private previewGeneration: number = 0;

    get dialogModel(): boolean {
        return this.isOpen;
    }
    set dialogModel(value: boolean) {
        this.$emit('update:isOpen', value);
    }

    get isMobile(): boolean {
        return this.$vuetify.display.smAndDown;
    }

    /** 1 件だけ選んだときの録画 (画質を選べる) */
    get single(): DlnaItemView | null {
        return this.items.length === 1 ? this.items[0] : null;
    }

    get resourceOptions(): { title: string; value: number }[] {
        if (this.single === null) {
            return [];
        }

        return this.single.resources.map(resource => ({ title: describeDlnaResource(resource), value: resource.index }));
    }

    get previewItems(): TransferPreviewItem[] {
        return this.preview?.items ?? [];
    }

    get warnings(): TransferWarningView[] {
        return buildTransferWarnings(collectWarningCodes(this.previewItems));
    }

    /** 拒否の無い録画の件数 (サーバは 1 件でも拒否があると作成全体を拒否する) */
    get transferableCount(): number {
        return this.previewItems.filter(item => item.rejects.length === 0).length;
    }

    get canSubmit(): boolean {
        return canSubmitTransfer({
            entryCount: this.preview?.canCreate === true ? this.transferableCount : 0,
            warnings: this.warnings,
            acknowledged: this.acknowledged,
            busy: this.submitting || this.previewLoading,
        });
    }

    @Watch('isOpen', { immediate: true })
    public onOpenChange(value: boolean): void {
        if (value === false) {
            return;
        }
        this.acknowledged = false;
        this.preview = null;
        this.previewError = null;
        this.resourceIndex = this.single === null ? null : getDefaultResourceIndex(this.single);
        void this.loadPreview();
    }

    @Watch('resourceIndex')
    public onResourceChange(): void {
        if (this.isOpen === true && this.single !== null) {
            this.acknowledged = false;
            void this.loadPreview();
        }
    }

    /**
     * 転送要求の本体。1 件だけのときは選んだ画質を添える (省略すると機器の既定 = 原本)
     * @return apid.TransferPreviewOption
     */
    public buildBody(): apid.TransferPreviewOption {
        const body: apid.TransferPreviewOption = {
            deviceId: this.deviceId,
            objectIds: this.items.map(item => item.objectId),
            // コピーを消費する Move は使わない。機器の録画もコピー回数も変えないストリーム保存だけを使う
            mode: 'stream',
        };
        if (this.single !== null && this.resourceIndex !== null) {
            body.resourceIndex = this.resourceIndex;
        }

        return body;
    }

    /**
     * 警告を含む事前確認を取る。実行はしない
     */
    public async loadPreview(): Promise<void> {
        const generation = ++this.previewGeneration;
        this.previewLoading = true;
        this.previewError = null;
        try {
            const result = await this.transferApi.preview(this.buildBody());
            if (generation === this.previewGeneration) {
                this.preview = result;
            }
        } catch (err) {
            console.error(err);
            if (generation === this.previewGeneration) {
                this.preview = null;
                this.previewError = '転送の事前確認に失敗しました。機器が応答しているか確認してください。';
            }
        } finally {
            if (generation === this.previewGeneration) {
                this.previewLoading = false;
            }
        }
    }

    /**
     * 拒否理由を表示文にする
     * @param rejects: 拒否コードの一覧
     * @return string
     */
    public describeRejects(rejects: TransferPreviewItem['rejects']): string {
        return describeRejects(rejects).join('、');
    }

    public async onSubmit(): Promise<void> {
        if (this.canSubmit === false) {
            return;
        }

        this.submitting = true;
        try {
            await this.transferApi.create({
                ...this.buildBody(),
                acknowledgeWarnings: buildAcknowledgeWarnings(this.warnings, this.acknowledged),
            });
            this.snackbarState.open({ color: 'success', text: `${this.transferableCount} 件の転送を開始しました。進捗は転送管理で確認できます` });
            this.$emit('submitted');
            this.dialogModel = false;
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: '転送の開始に失敗しました' });
        } finally {
            this.submitting = false;
        }
    }
}

export default toNative(DlnaTransferDialog);
</script>

<style lang="sass" scoped>
.transfer-title
    white-space: normal

.entry-row
    overflow-wrap: anywhere

.warning-title
    white-space: normal
</style>
