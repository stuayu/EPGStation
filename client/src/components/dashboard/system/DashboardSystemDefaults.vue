<template>
    <div class="dashboard-system-defaults">
        <v-alert type="info" variant="tonal" density="compact" class="mb-4">
            ここで編集する標準レイアウトは、個人レイアウトを持たない利用者へ適用されます。下書きは「公開」するまで利用者に反映されません。
        </v-alert>

        <div v-if="isLoading === true" class="d-flex justify-center pa-8">
            <v-progress-circular indeterminate></v-progress-circular>
        </div>

        <v-alert v-else-if="loadError !== null" type="error" variant="tonal" class="mb-4">
            <div class="d-flex align-center flex-wrap ga-2">
                <span class="text-body-2">{{ loadError }}</span>
                <v-spacer></v-spacer>
                <v-btn size="small" variant="outlined" @click="load">再読み込み</v-btn>
            </div>
        </v-alert>

        <template v-else-if="state !== null">
            <v-card class="mb-4" variant="outlined">
                <v-card-text class="d-flex align-center flex-wrap ga-2">
                    <v-chip size="small" color="primary" variant="flat">公開中 版 {{ state.published.revision }}</v-chip>
                    <span class="text-caption text-medium-emphasis">{{ formatUpdated(state.published.updatedAt, state.published.updatedBy) }}</span>
                    <v-chip v-if="state.draft !== null" size="small" color="warning" variant="tonal" class="ml-2">下書き あり (版 {{ state.draft.revision }})</v-chip>
                    <v-chip v-else size="small" variant="tonal" class="ml-2">下書き なし</v-chip>
                    <v-spacer></v-spacer>
                    <v-btn variant="flat" color="primary" :disabled="state.draft === null || busy" :loading="publishing" prepend-icon="mdi-publish" @click="confirmPublish">
                        下書きを公開
                    </v-btn>
                    <v-btn variant="outlined" :disabled="busy" prepend-icon="mdi-history" @click="historyOpen = !historyOpen">公開履歴</v-btn>
                </v-card-text>

                <v-expand-transition>
                    <div v-if="historyOpen === true">
                        <v-divider></v-divider>
                        <v-list v-if="state.history.length > 0" density="compact">
                            <v-list-item v-for="entry in state.history" :key="entry.id" :title="`版 ${entry.revision}`" :subtitle="formatUpdated(entry.updatedAt, entry.updatedBy)">
                                <template v-slot:append>
                                    <v-btn size="small" variant="text" :disabled="busy" @click="confirmRollback(entry.id, entry.revision)">この版へ戻す</v-btn>
                                </template>
                            </v-list-item>
                        </v-list>
                        <div v-else class="pa-4 text-body-2 text-medium-emphasis">公開履歴はまだありません</div>
                    </div>
                </v-expand-transition>
            </v-card>

            <DashboardBuilder
                context="system"
                :layouts="workingLayouts"
                :reset-token="resetToken"
                :saving="saving"
                :definitions="definitions"
                v-on:save="onSave"
                v-on:cancel="load"
                v-on:reset-device="onResetDevice"
                v-on:reset-all="onResetAll"
            >
                <template v-slot:widget="slotProps">
                    <DashboardWidgetItem :type="slotProps.widget.type" :settings="slotProps.widget.settings"></DashboardWidgetItem>
                </template>
                <template v-slot:settings="slotProps">
                    <WidgetSettingsForm
                        v-if="isKnownKind(slotProps.widget?.type) && slotProps.widget.type !== 'followedSeries'"
                        :kind="slotProps.widget.type"
                        :modelValue="slotProps.widget.settings"
                        @update:modelValue="slotProps.apply"
                    ></WidgetSettingsForm>
                    <WidgetSettingsForm
                        v-else-if="slotProps.widget?.type === 'followedSeries'"
                        kind="followedSeries"
                        :modelValue="slotProps.widget.settings"
                        @update:modelValue="slotProps.apply"
                    ></WidgetSettingsForm>
                </template>
            </DashboardBuilder>
        </template>

        <v-dialog v-model="confirmOpen" max-width="480">
            <v-card>
                <v-card-title class="text-subtitle-1">{{ confirmTitle }}</v-card-title>
                <v-card-text class="text-body-2">{{ confirmText }}</v-card-text>
                <v-card-actions>
                    <v-spacer></v-spacer>
                    <v-btn variant="text" @click="confirmOpen = false">キャンセル</v-btn>
                    <v-btn color="primary" variant="flat" :loading="publishing" @click="runConfirmed">{{ confirmLabel }}</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>

        <v-dialog v-model="conflictOpen" max-width="480">
            <v-card>
                <v-card-title class="text-subtitle-1">標準レイアウトが別の管理者に更新されました</v-card-title>
                <v-card-text class="text-body-2">
                    この画面の編集は、新しい版を基準にしていません。最新の版を読み込むと、この画面の未保存の変更は破棄されます。
                </v-card-text>
                <v-card-actions class="flex-wrap">
                    <v-spacer></v-spacer>
                    <v-btn variant="text" @click="conflictOpen = false">編集を続ける</v-btn>
                    <v-btn color="primary" variant="flat" @click="reloadAfterConflict">最新の版を読み込む</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </div>
</template>

<script lang="ts">
import DashboardWidgetItem from '@/components/dashboard/DashboardWidgetItem.vue';
import { createBuiltinDashboardLayout } from '@/components/dashboard/builtinDashboardLayout';
import { DASHBOARD_WIDGET_KINDS, isDashboardWidgetKind } from '@/components/dashboard/widgets/widgetSettings';
import WidgetSettingsForm from '@/components/dashboard/widgets/WidgetSettingsForm.vue';
import DashboardBuilder from '@/components/dashboard/builder/DashboardBuilder.vue';
import { DashboardWidgetDefinition, dashboardWidgetRegistry } from '@/components/dashboard/builder/DashboardBuilderTypes';
import container from '@/model/ModelContainer';
import IDashboardSystemLayoutApiModel from '@/model/api/dashboardSystemLayout/IDashboardSystemLayoutApiModel';
import {
    DashboardSystemLayoutConflictError,
    SystemDashboardState,
} from '@/model/api/dashboardSystemLayout/DashboardSystemLayoutTypes';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import DateUtil from '@/util/DateUtil';
import { Component, Vue, toNative } from 'vue-facing-decorator';
import type { DashboardDevice, DashboardLayout } from '../../../../../src/shared/dashboard/DashboardLayoutTypes';

type Layouts = Record<DashboardDevice, DashboardLayout>;

type ConfirmAction = 'publish' | 'rollback';

/**
 * システム共通デフォルト (ホーム画面の標準レイアウト) の管理画面
 * ビルダーは個人レイアウトと同じ部品を使い、ここでは下書き・公開・履歴・競合を扱う。
 * 下書きの版 (draft.revision) を CAS の基準にし、他の管理者が先に公開・保存していたら 409 として扱う。
 */
@Component({
    components: {
        DashboardBuilder,
        DashboardWidgetItem,
        WidgetSettingsForm,
    },
})
class DashboardSystemDefaults extends Vue {
    public isLoading: boolean = true;
    public loadError: string | null = null;
    public state: SystemDashboardState | null = null;

    /** ビルダーへ渡す編集の出発点。resetToken を増やしたときだけ下書きが作り直される */
    public workingLayouts: Layouts = createBuiltinDashboardLayouts();
    public resetToken: number = 0;
    /** 編集の基準にしている下書きの版 (保存・公開のたびに更新) */
    public baseRevision: number = 0;

    public saving: boolean = false;
    public publishing: boolean = false;
    public historyOpen: boolean = false;

    public confirmOpen: boolean = false;
    public confirmAction: ConfirmAction = 'publish';
    public confirmTitle: string = '';
    public confirmText: string = '';
    public confirmLabel: string = '';
    public confirmHistoryId: number | null = null;

    public conflictOpen: boolean = false;

    private apiModel: IDashboardSystemLayoutApiModel = container.get<IDashboardSystemLayoutApiModel>('IDashboardSystemLayoutApiModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    /** 実装済みのウィジェットだけをパレットへ出す (未実装の種別を並べない) */
    public get definitions(): readonly DashboardWidgetDefinition[] {
        return Object.values(dashboardWidgetRegistry).filter(d => (DASHBOARD_WIDGET_KINDS as readonly string[]).includes(d.type));
    }

    /** 保存・公開のどちらかが進行中は他の操作を止める */
    get busy(): boolean {
        return this.saving === true || this.publishing === true;
    }

    public created(): void {
        void this.load();
    }

    /**
     * 公開版・下書き・履歴を読み込む。編集中の下書きは、読み込みを明示した場合だけ置き換える
     */
    public async load(): Promise<void> {
        this.isLoading = true;
        this.loadError = null;
        try {
            this.applyState(await this.apiModel.get());
        } catch (err) {
            console.error(err);
            this.loadError = '標準レイアウトを取得できませんでした';
        } finally {
            this.isLoading = false;
        }
    }

    /**
     * 取得した状態を画面へ反映する。下書きが無ければ公開版を編集の出発点にする
     * @param state: サーバーの状態
     */
    private applyState(state: SystemDashboardState): void {
        this.state = state;
        this.workingLayouts = cloneLayouts(state.draft !== null ? state.draft.layouts : state.published.layouts);
        this.baseRevision = state.draft !== null ? state.draft.revision : 0;
        this.resetToken++;
    }

    /**
     * ビルダーの保存 → 下書きとして保存する (公開はしない)
     * @param payload: ビルダーが返す全端末の下書き
     */
    public async onSave(payload: { layouts: Layouts }): Promise<void> {
        this.saving = true;
        try {
            this.applyState(await this.apiModel.saveDraft(payload.layouts, this.baseRevision));
            this.snackbarState.open({ color: 'success', text: '下書きを保存しました (公開するまで利用者へは反映されません)' });
        } catch (err) {
            this.handleError(err, '下書きを保存できませんでした');
        } finally {
            this.saving = false;
        }
    }

    /**
     * 組み込み初期値へ戻す (下書きの該当端末だけ。保存するまで確定しない)
     * @param device: 端末区分
     */
    public onResetDevice(device: DashboardDevice): void {
        this.workingLayouts = { ...this.workingLayouts, [device]: createBuiltinDashboardLayout(device) };
        this.resetToken++;
    }

    /**
     * 全端末を組み込み初期値へ戻す (保存するまで確定しない)
     */
    public onResetAll(): void {
        this.workingLayouts = createBuiltinDashboardLayouts();
        this.resetToken++;
    }

    public confirmPublish(): void {
        this.confirmAction = 'publish';
        this.confirmTitle = '標準レイアウトを公開しますか';
        this.confirmText = '公開すると、個人レイアウトを持たない利用者の画面へすぐに反映されます。個人レイアウトは変わりません。';
        this.confirmLabel = '公開する';
        this.confirmHistoryId = null;
        this.confirmOpen = true;
    }

    public confirmRollback(historyId: number, revision: number): void {
        this.confirmAction = 'rollback';
        this.confirmTitle = `版 ${revision} を復元しますか`;
        this.confirmText = 'その版の内容を下書きへ複製し、新しい版として公開します。公開履歴は残ります。';
        this.confirmLabel = '復元して公開';
        this.confirmHistoryId = historyId;
        this.confirmOpen = true;
    }

    public async runConfirmed(): Promise<void> {
        if (this.state === null) {
            return;
        }
        this.publishing = true;
        try {
            if (this.confirmAction === 'publish') {
                const draft = this.state.draft;
                if (draft === null) {
                    return;
                }
                this.applyState(await this.apiModel.publish(draft.revision));
            } else if (this.confirmHistoryId !== null) {
                this.applyState(await this.apiModel.rollback(this.confirmHistoryId, this.baseRevision));
            }
            this.confirmOpen = false;
            this.snackbarState.open({ color: 'success', text: '標準レイアウトを公開しました' });
        } catch (err) {
            this.confirmOpen = false;
            this.handleError(err, '公開できませんでした');
        } finally {
            this.publishing = false;
        }
    }

    /**
     * 競合 (409) は最新の版を読み込むかどうかを選ばせる。それ以外はメッセージを出す
     */
    private handleError(err: unknown, message: string): void {
        console.error(err);
        if (err instanceof DashboardSystemLayoutConflictError) {
            this.conflictOpen = true;
            return;
        }
        this.snackbarState.open({ color: 'error', text: message });
    }

    public async reloadAfterConflict(): Promise<void> {
        this.conflictOpen = false;
        await this.load();
    }

    public formatUpdated(updatedAt: number, updatedBy: number | null): string {
        const date = DateUtil.format(DateUtil.getJaDate(new Date(updatedAt)), 'yyyy/MM/dd hh:mm');
        return updatedBy === null ? date : `${date} ・ 更新者 ${updatedBy}`;
    }

    public isKnownKind(type: unknown): boolean {
        return isDashboardWidgetKind(type);
    }
}

function createBuiltinDashboardLayouts(): Layouts {
    return {
        desktop: createBuiltinDashboardLayout('desktop'),
        tablet: createBuiltinDashboardLayout('tablet'),
        mobile: createBuiltinDashboardLayout('mobile'),
    };
}

function cloneLayouts(layouts: Layouts): Layouts {
    return JSON.parse(JSON.stringify(layouts)) as Layouts;
}

export default toNative(DashboardSystemDefaults);
</script>
