<template>
    <v-dialog v-model="dialogModel" max-width="640" :fullscreen="isMobile === true" scrollable>
        <v-card v-if="item !== null" class="detail-card">
            <v-card-item>
                <div class="d-flex align-start ga-2">
                    <div class="title-block">
                        <v-card-title class="detail-title">{{ item.title }}</v-card-title>
                        <v-card-subtitle>{{ deviceName }}</v-card-subtitle>
                    </div>
                    <v-spacer></v-spacer>
                    <v-btn icon variant="text" class="touch-target flex-grow-0" aria-label="閉じる" v-on:click="dialogModel = false">
                        <v-icon>mdi-close</v-icon>
                    </v-btn>
                </div>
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

                <div class="text-subtitle-2 mt-3 mb-1">再生</div>
                <v-alert v-if="playbackError !== null" type="error" density="compact" class="mb-2">{{ playbackError }}</v-alert>
                <v-progress-linear v-else-if="playbackLoading === true" indeterminate class="mb-2"></v-progress-linear>
                <template v-else-if="playback !== null">
                    <v-alert :type="playback.tone" density="compact" variant="tonal" class="mb-2">
                        {{ playback.message }}<span v-if="playback.detail !== null">（{{ playback.detail }}）</span>
                    </v-alert>
                    <v-select
                        v-if="playback.resources.length > 0"
                        v-model="selectedResource"
                        class="resource-select"
                        :items="resourceItems"
                        item-title="title"
                        item-value="value"
                        label="画質"
                        density="comfortable"
                        variant="outlined"
                        hide-details
                    ></v-select>
                </template>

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
                <v-btn variant="text" class="touch-target" v-on:click="dialogModel = false">閉じる</v-btn>
                <v-btn
                    variant="tonal"
                    class="touch-target"
                    :disabled="canPlay === false"
                    prepend-icon="mdi-play"
                    v-on:click="onPlay"
                >再生</v-btn>
                <v-btn
                    color="primary"
                    variant="flat"
                    class="touch-target"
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
import IDlnaApiModel from '@/model/api/dlna/IDlnaApiModel';
import IDlnaBrowseState from '@/model/state/dlna/IDlnaBrowseState';
import {
    describeMoveSupport,
    describeDlnaResource,
    formatBroadcastStart,
    formatCopyControl,
    formatDurationLabel,
    getMoveBlockReason,
} from '@/util/DlnaItemUtil';
import {
    buildDlnaWatchLocation,
    DlnaPlaybackView,
    getDefaultPlaybackResource,
    getPlaybackAvailability,
    playbackResourceToSummary,
} from '@/util/DlnaPlaybackUtil';
import { formatTransferBytes } from '@/util/TransferUtil';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';

@Component({})
class DlnaItemDetailDialog extends Vue {
    @Prop({ required: true })
    public isOpen!: boolean;

    @Prop({ default: null })
    public item!: DlnaItemView | null;

    @Prop({ default: '' })
    public deviceName!: string;

    public dlnaBrowseState: IDlnaBrowseState = container.get<IDlnaBrowseState>('IDlnaBrowseState');
    private dlnaApiModel: IDlnaApiModel = container.get<IDlnaApiModel>('IDlnaApiModel');

    /** 再生可否 (詳細を開いたときにサーバへ問い合わせる。一覧では取らない) */
    public playback: DlnaPlaybackView | null = null;
    public playbackLoading: boolean = false;
    public playbackError: string | null = null;
    /** 選んでいる再生リソース番号 (1 始まり) */
    public selectedResource: number | null = null;
    /** 古い応答で新しい表示を上書きしないための連番 */
    private playbackSeq: number = 0;

    get dialogModel(): boolean {
        return this.isOpen;
    }
    set dialogModel(value: boolean) {
        this.$emit('update:isOpen', value);
    }

    get isMobile(): boolean {
        return this.$vuetify.display.smAndDown;
    }

    /** 再生ボタンを有効にしてよいか (再生可否・リソースの選択・読み込み中でないこと) */
    get canPlay(): boolean {
        return this.item !== null && this.playback !== null && this.playback.canPlay === true && this.selectedResource !== null && this.playbackLoading === false;
    }

    /** 画質の選択肢。表示は画質一覧と同じ describeDlnaResource に揃える */
    get resourceItems(): { title: string; value: number }[] {
        if (this.playback === null) {
            return [];
        }

        return this.playback.resources.map(resource => ({
            title: describeDlnaResource(playbackResourceToSummary(resource)),
            value: resource.index,
        }));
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

    /** 詳細を開いたとき、または録画を選び直したときに再生可否を取り直す */
    @Watch('isOpen')
    public onOpenChanged(): void {
        if (this.isOpen === true) {
            void this.loadPlayback();
        }
    }

    @Watch('item')
    public onItemChanged(): void {
        if (this.isOpen === true) {
            void this.loadPlayback();
        }
    }

    /**
     * 再生可否をサーバから取得し、既定のリソース (原本優先) を選ぶ
     */
    public async loadPlayback(): Promise<void> {
        const item = this.item;
        const seq = ++this.playbackSeq;
        this.playback = null;
        this.selectedResource = null;
        this.playbackError = null;
        if (item === null || item.kind !== 'item') {
            return;
        }
        this.playbackLoading = true;
        try {
            const view = getPlaybackAvailability(await this.dlnaApiModel.getPlaybackAvailability(item.deviceId, item.id));
            if (seq !== this.playbackSeq) {
                return;
            }
            this.playback = view;
            this.selectedResource = getDefaultPlaybackResource(view.resources)?.index ?? null;
        } catch (err) {
            console.error(err);
            if (seq === this.playbackSeq) {
                this.playbackError = '再生可否の確認に失敗しました。機器の状態を確認してください';
            }
        } finally {
            if (seq === this.playbackSeq) {
                this.playbackLoading = false;
            }
        }
    }

    /**
     * 選んだリソースで視聴画面を開く。ダイアログは閉じる
     */
    public onPlay(): void {
        if (this.item === null || this.selectedResource === null || this.canPlay === false) {
            return;
        }
        this.dialogModel = false;
        void this.$router.push(buildDlnaWatchLocation(this.item, this.selectedResource));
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

.title-block
    min-width: 0
    flex: 1 1 auto

.touch-target
    min-width: 44px
    min-height: 44px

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
