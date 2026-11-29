<template>
    <v-dialog v-model="dialogModel" max-width="640" :fullscreen="isMobile === true" scrollable>
        <v-card v-if="item !== null" class="detail-card">
            <v-card-item>
                <v-card-title class="detail-title">{{ item.title }}</v-card-title>
                <v-card-subtitle>{{ deviceName }}</v-card-subtitle>
            </v-card-item>
            <v-card-text class="detail-body">
                <dl class="detail-list text-body-2">
                    <dt>放送日時</dt>
                    <dd>{{ broadcastText }}</dd>
                    <dt>長さ</dt>
                    <dd>{{ durationText }}</dd>
                    <dt>放送局</dt>
                    <dd>{{ item.channelName ?? '取得できません' }}</dd>
                    <dt>残りコピー回数</dt>
                    <dd>
                        {{ copyLabel }}
                        <span v-if="copySourceText !== ''" class="text-caption text-medium-emphasis">（取得元: {{ copySourceText }}）</span>
                    </dd>
                    <dt>書き込み状態</dt>
                    <dd>{{ item.metadata.writeStatus ?? '機器が返していません' }}</dd>
                    <dt>移動</dt>
                    <dd>
                        <span v-if="blockReason === null">{{
                            item.metadata.moveSupport.status === 'unknown' ? '移動を試行できます (機器の対応は未確認)' : '移動できます'
                        }}</span>
                        <span v-else class="text-error">{{ blockReason }}</span>
                    </dd>
                    <dt>機器の移動対応</dt>
                    <dd>{{ moveSupportText }}</dd>
                </dl>

                <div class="text-subtitle-2 mt-3 mb-1">画質 (配信リソース)</div>
                <v-table v-if="item.resources.length > 0" density="compact">
                    <thead>
                        <tr>
                            <th>番号</th>
                            <th>画質</th>
                            <th>原本</th>
                            <th v-if="isMobile === false">サイズ</th>
                            <th v-if="isMobile === false">保護</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="resource in item.resources" :key="resource.index">
                            <td>{{ resource.index }}</td>
                            <td>{{ resource.qualityLabel ?? '画質不明' }}</td>
                            <td>{{ originText(resource.isOriginal) }}</td>
                            <td v-if="isMobile === false">{{ formatTransferBytes(resource.sizeBytes) }}</td>
                            <td v-if="isMobile === false">{{ resource.isDtcp === true ? 'あり' : 'なし' }}</td>
                        </tr>
                    </tbody>
                </v-table>
                <div v-else class="text-body-2">配信リソースがありません</div>

                <div class="text-subtitle-2 mt-3 mb-1">章・サムネイル</div>
                <div class="text-body-2 text-medium-emphasis">
                    機器からの章・サムネイルの取得は、まだ WebGUI に実装していません (pydtcpip の機器別拡張が必要)。
                </div>
            </v-card-text>
            <v-card-actions class="flex-wrap">
                <v-spacer></v-spacer>
                <v-btn variant="text" v-on:click="dialogModel = false">閉じる</v-btn>
                <v-btn
                    color="primary"
                    variant="flat"
                    :disabled="blockReason !== null"
                    prepend-icon="mdi-swap-horizontal"
                    v-on:click="onTransfer"
                >転送</v-btn>
            </v-card-actions>
        </v-card>
    </v-dialog>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import { DlnaItemView, DlnaResourceSummary } from '@/model/api/dlna/DlnaTypes';
import IDlnaBrowseState from '@/model/state/dlna/IDlnaBrowseState';
import {
    describeMoveSupport,
    formatBroadcastStart,
    formatCopyControl,
    formatDurationLabel,
    getMoveBlockReason,
} from '@/util/DlnaItemUtil';
import { formatTransferBytes } from '@/util/TransferUtil';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

@Component({})
class DlnaItemDetailDialog extends Vue {
    @Prop({ required: true })
    public isOpen!: boolean;

    @Prop({ default: null })
    public item!: DlnaItemView | null;

    @Prop({ default: '' })
    public deviceName!: string;

    public dlnaBrowseState: IDlnaBrowseState = container.get<IDlnaBrowseState>('IDlnaBrowseState');

    get dialogModel(): boolean {
        return this.isOpen;
    }
    set dialogModel(value: boolean) {
        this.$emit('update:isOpen', value);
    }

    get isMobile(): boolean {
        return this.$vuetify.display.smAndDown;
    }

    get blockReason(): string | null {
        return this.item === null ? '録画が選ばれていません' : getMoveBlockReason(this.item);
    }

    get broadcastText(): string {
        if (this.item === null) {
            return '—';
        }

        return formatBroadcastStart(this.item.startAt, this.item.metadata.date);
    }

    get durationText(): string {
        return this.item === null ? '—' : formatDurationLabel(this.item.durationSec);
    }

    get moveSupportText(): string {
        return this.item === null ? '—' : describeMoveSupport(this.item.metadata.moveSupport);
    }

    get copyLabel(): string {
        return formatCopyControl(this.item?.protection ?? null).label;
    }

    get copySourceText(): string {
        return this.item?.protection?.source ?? '';
    }

    public formatTransferBytes(bytes: number | null): string {
        return formatTransferBytes(bytes);
    }

    public originText(isOriginal: DlnaResourceSummary['isOriginal']): string {
        if (isOriginal === true) {
            return '原本';
        }
        if (isOriginal === false) {
            return '変換版';
        }

        return '不明';
    }

    public onTransfer(): void {
        if (this.item === null || this.blockReason !== null) {
            return;
        }
        this.$emit('transfer', this.item);
    }
}

export default toNative(DlnaItemDetailDialog);
</script>

<style lang="sass" scoped>
.detail-title
    white-space: normal
    overflow-wrap: anywhere

.detail-list
    display: grid
    grid-template-columns: minmax(96px, auto) 1fr
    row-gap: 6px
    column-gap: 12px

    dt
        color: rgba(var(--v-theme-on-surface), 0.7)
    dd
        margin: 0
        overflow-wrap: anywhere
</style>
