<template>
    <v-main>
        <TitleBar title="ストレージ"></TitleBar>
        <transition name="page">
            <div v-if="storageState.getInfos().length > 0 || retiredReferences !== undefined" ref="appContent" class="app-content">
                <v-container>
                    <v-alert v-if="retiredReferences && retiredReferences.journalUnavailable"
                        type="warning" variant="tonal" density="compact" class="mb-3">
                        参照記録を利用できません。再生中やエンコード中の録画を保護せずに動作しています。
                    </v-alert>
                    <v-alert v-else-if="retiredReferences && (retiredReferences.all || retiredReferences.recordedIds.length > 0)"
                        type="warning" variant="tonal" density="compact" class="mb-3">
                        異常終了で残った参照により、自動削除とファイル整理を保留しています。
                        {{ retiredReferences.all ? '所属不明の参照' : '対象録画 ' + retiredReferences.recordedIds.length + ' 件' }}。
                        保留はOperator再起動後も維持されます。解除手順は設定マニュアルを参照してください。
                        <div v-if="!retiredReferences.all" style="overflow-wrap:anywhere">
                            録画ID: {{ retiredReferences.recordedIds.slice(0, 20).join(', ') }}{{ retiredReferences.recordedIds.length > 20 ? ' …' : '' }}
                        </div>
                    </v-alert>
                    <v-alert v-else-if="retiredReferences === undefined" type="info" variant="tonal" density="compact" class="mb-3">
                        Service終了時の参照保留状態は未取得です。
                    </v-alert>
                    <div v-for="info in storageState.getInfos()" v-bind:key="info.name" class="pa-2">
                        <h3 class="text-high-emphasis">{{ info.name }}<template v-if="info.status !== 'unavailable'"> - {{ info.total }}</template></h3>
                        <v-alert v-if="info.status === 'unavailable'" type="warning" variant="tonal" density="compact" class="mt-2">
                            {{ info.unavailableReason === 'mount' ? 'マウント未確認' : '容量情報を取得できません' }}
                        </v-alert>
                        <template v-else>
                        <v-progress-linear :model-value="info.useRate" height="25"></v-progress-linear>
                        <div class="d-flex text-body-2 text-medium-emphasis pt-1">
                            <div>{{ info.used }} 使用済み ({{ info.useRate }}%)</div>
                            <v-spacer></v-spacer>
                            <div>{{ info.available }} 空き</div>
                        </div>
                        <div v-if="formatEstimatedSize(info.reservedEstimatedSize) !== null" class="text-body-2 pt-2">
                            予約で使う見込み: {{ formatEstimatedSize(info.reservedEstimatedSize) }}
                        </div>
                        <v-alert v-if="info.firstShortfallReserveId !== undefined" type="warning" variant="tonal" density="compact" class="mt-2">
                            {{ formatStartAt(info.firstShortfallReserveStartAt) }} {{ info.firstShortfallReserveName }} から空きが足りなくなる見込み
                        </v-alert>
                        </template>
                        <v-alert v-if="(info.publicationPendingCount ?? 0) > 0" type="warning" variant="tonal" density="compact" class="mt-2">
                            保存先への移動保留: {{ info.publicationPendingCount }} 件（手動確認対象を含む）
                        </v-alert>
                        <div v-if="info.publicationReceiptCount !== undefined" class="text-body-2 pt-2">
                            コピー復旧の証跡: {{ info.publicationReceiptCount }} 件（原本の現存数ではありません）
                        </div>
                        <div v-if="info.publicationReclaimReceipt" class="text-body-2 pt-2">
                            <div>{{ info.publicationReclaimReceipt.state === 'republished' ? '復旧の確認用証跡' : '原本回収の確認用証跡' }} #{{ info.publicationReclaimReceipt.id }}（録画 #{{ info.publicationReclaimReceipt.recordedId }}）</div>
                            <div>状態: {{ reclaimStateLabel(info.publicationReclaimReceipt.state) }}</div>
                            <div v-if="info.publicationReclaimReceipt.republishReceiptId !== undefined">再公開証跡 #{{ info.publicationReclaimReceipt.republishReceiptId }}・旧復旧先は使用しません</div>
                            <div v-if="info.publicationReclaimReceipt.reviewedAt !== undefined">確認日時: {{ formatStartAt(info.publicationReclaimReceipt.reviewedAt) }}</div>
                            <div style="overflow-wrap: anywhere">SHA-256: {{ info.publicationReclaimReceipt.sha256 }}</div>
                            <div v-if="info.publicationReclaimReceipt.inspection">
                                原本: {{ presenceLabel(info.publicationReclaimReceipt.inspection.source) }} /
                                {{ info.publicationReclaimReceipt.state === 'republished' ? '再公開先' : '復旧先' }}: {{ presenceLabel(info.publicationReclaimReceipt.inspection.destination) }}
                                <div>メタデータ照合のみ。削除完了や内容一致の証明ではありません。</div>
                            </div>
                        </div>
                    </div>
                </v-container>
            </div>
        </transition>
    </v-main>
</template>

<script lang="ts">
import TitleBar from '@/components/titleBar/TitleBar.vue';
import container from '@/model/ModelContainer';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import IScrollPositionState from '@/model/state/IScrollPositionState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import IStorageState from '@/model/state/storage/IStorageState';
import EstimatedSizeUtil from '@/util/EstimatedSizeUtil';
import DateUtil from '@/util/DateUtil';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';
import type { RouteLocationNormalized as Route } from 'vue-router';


@Component({
    components: {
        TitleBar,
    },
})
class Storages extends Vue {
    public knowledge = 33;

    public storageState = container.get<IStorageState>('IStorageState');
    public get retiredReferences(): ReturnType<IStorageState['getRetiredReferences']> {
        return this.storageState.getRetiredReferences();
    }

    public reclaimStateLabel(state: string): string {
        return ({
            retained: '保持中・回収可否未判定',
            reclaiming: '要手動確認・自動再試行なし',
            reclaimed: '回収記録済み',
            'review-retained': '確認済み・原本保持（再回収しない）',
            'review-missing': '確認済み・原本の所在なし（削除完了の証明ではない）',
            republished: '別保存先へ再公開済み（旧証跡で回収しない）',
        } as Record<string, string>)[state] ?? '不明';
    }

    public presenceLabel(status: string): string {
        return ({ matched: '記録と一致', missing: '所在なし', changed: '変更あり', unavailable: '確認不能' } as Record<string, string>)[status] ?? '確認不能';
    }

    public formatEstimatedSize(size: number | undefined): string | null {
        return EstimatedSizeUtil.format(size);
    }

    public formatStartAt(startAt: number | undefined): string {
        return typeof startAt === 'number' ? DateUtil.format(DateUtil.getJaDate(new Date(startAt)), 'yyyy/MM/dd hh:mm') : '開始時刻不明';
    }
    private scrollState: IScrollPositionState = container.get<IScrollPositionState>('IScrollPositionState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    // socket.io の通知はメソッドで受ける (クラスフィールドのコールバックだと this が Vue インスタンスにならず、画面へ反映されない)
    public async onUpdateStatus(): Promise<void> {
        await this.storageState.fetchData();
    }

    public created(): void {
        // socket.io イベント
        this.socketIoModel.onUpdateState(this.onUpdateStatus);
    }

    public beforeUnmount(): void {
        // socket.io イベント
        this.socketIoModel.offUpdateState(this.onUpdateStatus);
    }

    @Watch('$route', { immediate: true, deep: true })
    public onUrlChange(): void {
        this.storageState.clearData();
        this.$nextTick(async () => {
            await this.storageState.fetchData().catch(err => {
                this.snackbarState.open({
                    color: 'error',
                    text: 'ストレージ情報取得に失敗',
                });
                console.error(err);
            });

            // データ取得完了を通知
            await this.scrollState.emitDoneGetData();
        });
    }
}

export default toNative(Storages);
</script>
