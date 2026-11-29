<template>
    <v-main>
        <TitleBar :title="versionState.getVersionString()"></TitleBar>
        <div class="app-content mx-auto">
            <div class="dashboard-actions d-flex justify-end align-center ga-2 px-3 pt-2">
                <v-chip v-if="layoutSource !== ''" size="small" variant="tonal">{{ layoutSource }}</v-chip>
                <v-btn v-if="isEditing === false" size="small" variant="outlined" prepend-icon="mdi-pencil" :disabled="layoutLoading" @click="openEditor">編集</v-btn>
                <v-btn v-if="isEditing === false" size="small" variant="text" prepend-icon="mdi-restore" :disabled="layoutLoading || isInherited" @click="resetOpen = true">標準に戻す</v-btn>
                <v-btn v-if="hasConflict" size="small" variant="tonal" color="warning" @click="conflictOpen = true">同期の競合</v-btn>
            </div>
            <transition name="page">
                <div v-if="isShow" class="dashboard" :class="dashboardClass" data-testid="dashboard">
                    <DashboardBuilder
                        v-if="isEditing"
                        context="personal"
                        :layouts="editingLayouts"
                        :reset-token="resetToken"
                        :saving="saving"
                        :initial-device="device"
                        :inheritance="inheritance"
                        @save="onSave"
                        @cancel="closeEditor"
                        @reset-device="onInheritDevice"
                        @reset-all="onInheritAll"
                        @device-change="onBuilderDeviceChange"
                    >
                        <template #widget="slotProps">
                            <DashboardWidgetItem :type="slotProps.widget.type" :settings="slotProps.widget.settings" :dashboard-data="dashboardData"></DashboardWidgetItem>
                        </template>
                        <template #settings="slotProps">
                            <FollowedSeriesSettingsForm
                                v-if="slotProps.widget?.type === 'followedSeries'"
                                :model-value="slotProps.widget.settings"
                                @update:model-value="slotProps.apply"
                            ></FollowedSeriesSettingsForm>
                            <WidgetSettingsForm
                                v-else-if="isKnownKind(slotProps.widget?.type)"
                                :kind="slotProps.widget.type"
                                :model-value="slotProps.widget.settings"
                                @update:model-value="slotProps.apply"
                            ></WidgetSettingsForm>
                        </template>
                    </DashboardBuilder>
                    <DashboardWidgetRenderer v-else :widgets="placements" :device="device" :dashboard-data="dashboardData"></DashboardWidgetRenderer>
                </div>
            </transition>
        </div>

        <v-dialog v-model="resetOpen" max-width="420">
            <v-card>
                <v-card-title>標準レイアウトに戻しますか</v-card-title>
                <v-card-text>この端末の個人レイアウトを継承状態に戻します。</v-card-text>
                <v-card-actions><v-spacer></v-spacer><v-btn variant="text" @click="resetOpen = false">キャンセル</v-btn><v-btn color="primary" @click="resetCurrentDevice">戻す</v-btn></v-card-actions>
            </v-card>
        </v-dialog>
        <v-dialog v-model="conflictOpen" max-width="480">
            <v-card>
                <v-card-title>この端末の設定が別の場所で更新されました</v-card-title>
                <v-card-text>ローカルの編集を続けるか、サーバーの設定を使うか選べます。</v-card-text>
                <v-card-actions class="flex-wrap">
                    <v-btn variant="text" @click="resolveConflict('continueEditing')">編集を続ける</v-btn>
                    <v-spacer></v-spacer>
                    <v-btn variant="outlined" @click="resolveConflict('acceptServer')">サーバーを使う</v-btn>
                    <v-btn color="primary" @click="resolveConflict('keepLocal')">ローカルを保存</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </v-main>
</template>

<script lang="ts">
import { DashboardGridDevice, DashboardWidgetPlacement, resolveDashboardDevice } from '@/components/dashboard/dashboardGridPlacement';
import { createBuiltinDashboardPlacements } from '@/components/dashboard/builtinDashboardLayout';
import DashboardWidgetRenderer from '@/components/dashboard/DashboardWidgetRenderer.vue';
import DashboardBuilder from '@/components/dashboard/builder/DashboardBuilder.vue';
import DashboardWidgetItem from '@/components/dashboard/DashboardWidgetItem.vue';
import WidgetSettingsForm from '@/components/dashboard/widgets/WidgetSettingsForm.vue';
import FollowedSeriesSettingsForm from '@/components/dashboard/widgets/FollowedSeriesSettingsForm.vue';
import { isDashboardWidgetKind } from '@/components/dashboard/widgets/widgetSettings';
import TitleBar from '@/components/titleBar/TitleBar.vue';
import container from '@/model/ModelContainer';
import IDashboardState from '@/model/state/dashboard/IDashboardState';
import IDashboardContinueWatchingState from '@/model/state/dashboard/IDashboardContinueWatchingState';
import IAuthApiModel from '@/model/api/auth/IAuthApiModel';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import DashboardLayoutSyncModel, { DashboardLayoutConflictChoice, DashboardLayoutSettingsResponse, VersionedUserDashboardLayout } from '@/model/storage/dashboard/DashboardLayoutSyncModel';
import DashboardLayoutStorageModel from '@/model/storage/dashboard/DashboardLayoutStorageModel';
import type { DashboardLayout } from '../../../src/shared/dashboard/DashboardLayoutTypes';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import IScrollPositionState from '@/model/state/IScrollPositionState';
import IVersionState from '@/model/state/version/IVersionState';
import UaUtil from '@/util/UaUtil';
import Util from '@/util/Util';
import ResizeObserver from 'resize-observer-polyfill';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';
import type { RouteLocationNormalized as Route } from 'vue-router';

/**
 * 機能フラグ dashboard が無効のときは出さないウィジェット種別 (旧ホーム画面の出し分けと同じ)
 */
const DASHBOARD_FLAG_WIDGETS: readonly string[] = ['storage', 'missingEpisodes'];

/**
 * ホーム画面 (ダッシュボード)
 * 表示する中身はウィジェット単位で各自が取得・更新する。ここは端末区分の判定と配置の受け渡しだけを担う。
 * 配置は組み込み初期レイアウトから始め、保存済みレイアウトの読み込みは設定の層 (共通デフォルト・個人設定) で行う。
 */
@Component({
    components: {
        TitleBar,
        DashboardWidgetRenderer,
        DashboardBuilder,
        DashboardWidgetItem,
        WidgetSettingsForm,
        FollowedSeriesSettingsForm,
    },
})
class Dashboard extends Vue {
    public isShow: boolean = false;
    public device: DashboardGridDevice = 'desktop';
    public placements: DashboardWidgetPlacement[] = [];
    public isEditing: boolean = false;
    public layoutLoading: boolean = true;
    public saving: boolean = false;
    public resetOpen: boolean = false;
    public conflictOpen: boolean = false;
    public resetToken: number = 0;
    public layoutResponse: DashboardLayoutSettingsResponse | null = null;
    public editingLayouts: Record<DashboardGridDevice, DashboardLayout> = createEmptyLayouts();
    public inheritedDevices: string[] = [];
    public conflictDevice: DashboardGridDevice = 'desktop';

    public dashboardState: IDashboardState = container.get<IDashboardState>('IDashboardState');
    private continueWatchingState: IDashboardContinueWatchingState = container.get<IDashboardContinueWatchingState>('IDashboardContinueWatchingState');
    private authApiModel: IAuthApiModel = container.get<IAuthApiModel>('IAuthApiModel');
    private serverConfigModel: IServerConfigModel = container.get<IServerConfigModel>('IServerConfigModel');
    private dashboardLayoutSync: DashboardLayoutSyncModel = container.get<DashboardLayoutSyncModel>('DashboardLayoutSyncModel');
    private dashboardLayoutStorage: DashboardLayoutStorageModel = container.get<DashboardLayoutStorageModel>('DashboardLayoutStorageModel');
    private settingModel: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    private scrollState: IScrollPositionState = container.get<IScrollPositionState>('IScrollPositionState');
    public versionState: IVersionState = container.get<IVersionState>('IVersionState');

    private resizeObserver: ResizeObserver | null = null;

    get dashboardData(): import('../../../api').DashboardData | null { return this.dashboardState.getData(); }
    get layoutSource(): string {
        const source = this.layoutResponse?.effective[this.device]?.source;
        return source === 'personal' ? '個人レイアウト' : source === 'system' ? '標準レイアウト' : source === 'builtin' ? '初期レイアウト' : '';
    }
    get isInherited(): boolean { return this.layoutResponse?.personal[this.device]?.mode !== 'custom'; }
    get hasConflict(): boolean { return this.dashboardLayoutSync.getConflict(this.device) !== null; }
    get inheritance(): Partial<Record<DashboardGridDevice, { sourceLabel: string; revision: number }>> {
        const result: Partial<Record<DashboardGridDevice, { sourceLabel: string; revision: number }>> = {};
        for (const device of ['desktop', 'tablet', 'mobile'] as const) {
            const entry = this.layoutResponse?.effective[device];
            if (entry) result[device] = { sourceLabel: entry.source === 'personal' ? '個人設定' : entry.source === 'system' ? '標準設定' : '組み込み初期値', revision: entry.revision };
        }
        return result;
    }

    get dashboardClass(): Record<string, boolean> {
        return {
            'pb-4': UaUtil.isiOS(),
        };
    }

    public created(): void {
        this.device = resolveDashboardDevice(window.innerWidth);
        document.addEventListener('visibilitychange', this.onVisibilityChange);
        this.socketIoModel.onUpdateState(this.onDashboardUpdate);
        void this.loadDashboard();
    }

    public async mounted(): Promise<void> {
        // 端末区分は画面の幅で決める (UA では判定しない)。サイドバーの開閉や画面回転で変わる
        this.resizeObserver = new ResizeObserver(() => this.onResize());
        this.resizeObserver.observe(this.$el);
        this.onResize();

        if (UaUtil.isiOS() === true) {
            if (this.needFixAddressBar() === true) {
                this.addFixAddressBarClass();
            }
        }

        // ホームは一覧のスクロール位置を持たないため、復元待ちの合図だけ片付ける
        await this.scrollState.emitDoneGetData();
        this.scrollState.isNeedRestoreHistory = false;
    }

    public beforeUnmount(): void {
        document.removeEventListener('visibilitychange', this.onVisibilityChange);
        this.socketIoModel.offUpdateState(this.onDashboardUpdate);
        this.dashboardLayoutSync.dispose();
        this.isShow = false;

        if (UaUtil.isiOS() === true) {
            this.removeFixAddressBarClass();
        }

        if (this.resizeObserver !== null) {
            this.resizeObserver.disconnect();
            this.resizeObserver = null;
        }
    }

    /**
     * 画面幅が変わったら端末区分を取り直す。区分が変わったときだけ配置を作り直す
     * (保存済みレイアウトの別端末分は触らない)
     */
    public onResize(): void {
        const width = this.$el instanceof HTMLElement ? this.$el.clientWidth : window.innerWidth;
        const next = resolveDashboardDevice(width > 0 ? width : window.innerWidth);
        if (next !== this.device) {
            this.device = next;
        }
        this.updateAddressBarFix();
    }

    @Watch('device')
    public onDeviceChanged(): void {
        this.updatePlacements();
    }

    /**
     * 組み込み配置から、機能フラグで出さないウィジェットを除く
     * @param device: 端末区分
     */
    private updatePlacements(): void {
        const effective = this.layoutResponse?.effective[this.device]?.layout;
        if (effective) {
            this.placements = effective.widgets.filter(widget => this.dashboardState.isEnabled() === true || DASHBOARD_FLAG_WIDGETS.includes(widget.type) === false) as DashboardWidgetPlacement[];
            return;
        }
        this.placements = [];
    }

    public async loadDashboard(): Promise<void> {
        this.layoutLoading = true;
        const config = this.serverConfigModel.getConfig();
        try {
            const auth = await this.authApiModel.getStatus();
            const serverUrl = new URL(Util.getSubDirectory() || '/', window.location.origin).toString();
            this.dashboardLayoutSync.setScope(serverUrl, auth.enabled && auth.user !== null, auth.user?.id ?? null);
            this.dashboardLayoutSync.initialize();
            try { this.layoutResponse = await this.dashboardLayoutSync.load(); }
            catch (error) {
                console.error(error);
                this.applyLocalLayoutFallback();
            }
        } catch (error) {
            console.error(error);
            this.applyLocalLayoutFallback();
        }
        const isHalfWidth = this.settingModel.getSavedValue().isHalfWidthDisplayed;
        await this.dashboardState.fetchData(isHalfWidth, 50);
        this.updatePlacements();
        this.isShow = true;
        this.layoutLoading = false;
    }

    private applyLocalLayoutFallback(): void {
        try {
            const cache = this.dashboardLayoutStorage.get();
            if (this.layoutResponse !== null) return;
            const custom = {} as Record<DashboardGridDevice, DashboardLayout>;
            for (const device of ['desktop', 'tablet', 'mobile'] as const) {
                const local = cache.layouts[device];
                custom[device] = local.mode === 'custom' && local.layout ? local.layout : { schemaVersion: 1, revision: 0, widgets: [] };
            }
            this.placements = custom[this.device].widgets.length > 0
                ? custom[this.device].widgets as DashboardWidgetPlacement[]
                : createBuiltinDashboardPlacements(this.device);
        } catch { this.placements = createBuiltinDashboardPlacements(this.device); }
    }

    public openEditor(): void {
        const response = this.layoutResponse;
        if (!response) return;
        this.editingLayouts = Object.fromEntries(['desktop', 'tablet', 'mobile'].map(device => [device, cloneLayout(response.effective[device as DashboardGridDevice].layout)])) as Record<DashboardGridDevice, DashboardLayout>;
        this.inheritedDevices = [];
        this.resetToken++;
        this.isEditing = true;
    }

    public async onSave(payload: { layouts: Record<DashboardGridDevice, DashboardLayout>; changedDevices: DashboardGridDevice[] }): Promise<void> {
        if (!this.layoutResponse) return;
        this.saving = true;
        try {
            for (const device of payload.changedDevices) {
                const previous = this.layoutResponse.personal[device];
                const inherited = this.inheritedDevices.includes(device);
                const next: VersionedUserDashboardLayout = inherited
                    ? { mode: 'inherit', layout: null, baseDefaultRevision: this.layoutResponse.defaults.revision, updatedAt: Date.now(), revision: previous.revision }
                    : { mode: 'custom', layout: cloneLayout(payload.layouts[device]), baseDefaultRevision: this.layoutResponse.defaults.revision, updatedAt: Date.now(), revision: previous.revision };
                const result = await this.dashboardLayoutSync.saveDevice(device, next, previous.revision);
                if (result !== null) this.layoutResponse = result;
                else {
                    const effectiveLayout: DashboardLayout = inherited ? this.layoutResponse.defaults.layouts[device] : cloneLayout(payload.layouts[device]);
                    this.layoutResponse = {
                        ...this.layoutResponse,
                        personal: { ...this.layoutResponse.personal, [device]: next },
                        effective: { ...this.layoutResponse.effective, [device]: { source: inherited ? 'system' : 'personal', revision: next.revision, layout: effectiveLayout } },
                    };
                }
                const conflict = this.dashboardLayoutSync.getConflict(device);
                if (conflict !== null) { this.conflictDevice = device; this.conflictOpen = true; return; }
            }
            this.isEditing = false;
            this.updatePlacements();
        } catch (error) {
            console.error(error);
        } finally { this.saving = false; }
    }

    public onInheritDevice(device: DashboardGridDevice): void {
        if (!this.layoutResponse) return;
        this.editingLayouts = { ...this.editingLayouts, [device]: cloneLayout(this.layoutResponse.defaults.layouts[device]) };
        this.inheritedDevices = [...new Set([...this.inheritedDevices, device])];
        this.resetToken++;
    }

    public onInheritAll(): void {
        if (!this.layoutResponse) return;
        this.editingLayouts = Object.fromEntries(['desktop', 'tablet', 'mobile'].map(device => [device, cloneLayout(this.layoutResponse!.defaults.layouts[device as DashboardGridDevice])])) as Record<DashboardGridDevice, DashboardLayout>;
        this.inheritedDevices = ['desktop', 'tablet', 'mobile'];
        this.resetToken++;
    }

    public onBuilderDeviceChange(device: DashboardGridDevice): void { this.conflictDevice = device; }

    public async resetCurrentDevice(): Promise<void> {
        this.resetOpen = false;
        const response = await this.dashboardLayoutSync.resetDevice(this.device);
        if (response) this.layoutResponse = response;
        else if (this.layoutResponse) {
            const current = this.layoutResponse.personal[this.device];
            this.layoutResponse = {
                ...this.layoutResponse,
                personal: { ...this.layoutResponse.personal, [this.device]: { mode: 'inherit', layout: null, baseDefaultRevision: this.layoutResponse.defaults.revision, updatedAt: Date.now(), revision: current.revision } },
                effective: { ...this.layoutResponse.effective, [this.device]: { source: 'system', revision: this.layoutResponse.defaults.revision, layout: this.layoutResponse.defaults.layouts[this.device] } },
            };
        }
        this.updatePlacements();
    }

    public async resolveConflict(choice: DashboardLayoutConflictChoice): Promise<void> {
        await this.dashboardLayoutSync.resolveConflict(this.conflictDevice, choice);
        this.conflictOpen = false;
        if (choice === 'acceptServer') this.layoutResponse = await this.dashboardLayoutSync.load();
        if (choice === 'keepLocal' && this.layoutResponse) this.layoutResponse = await this.dashboardLayoutSync.load();
        if (choice !== 'continueEditing') this.updatePlacements();
    }

    public closeEditor(): void { this.isEditing = false; this.inheritedDevices = []; this.updatePlacements(); }

    public isKnownKind(type: unknown): boolean { return isDashboardWidgetKind(type); }

    public onDashboardUpdate(): void {
        if (this.isShow && this.isEditing === false) void this.dashboardState.fetchData(this.settingModel.getSavedValue().isHalfWidthDisplayed, 50);
    }

    /**
     * 画面に戻ったとき視聴履歴の続きを取り直す (その他のウィジェットは各自が更新を受ける)
     */
    public onVisibilityChange(): void {
        if (document.visibilityState === 'visible') {
            void this.continueWatchingState.fetchData();
            void this.dashboardState.fetchData(this.settingModel.getSavedValue().isHalfWidthDisplayed, 50);
        }
    }

    /**
     * iOS / iPadOS の横向きでアドレスバーの位置を直す判定 (幅の変化ごとに見直す)
     */
    private updateAddressBarFix(): void {
        if (UaUtil.isiOS() === false) {
            return;
        }
        if (this.needFixAddressBar() === true) {
            this.addFixAddressBarClass();
        } else {
            this.removeFixAddressBarClass();
        }
    }

    /**
     * アドレスバー修正が必要か
     * @return boolean 必要なら true を返す
     */
    private needFixAddressBar(): boolean {
        return this.$el.clientWidth >= Dashboard.MIN_MIDTH_OF_SIDE_BY_SIDE;
    }

    /**
     * アドレスバーの修正
     */
    private addFixAddressBarClass(): void {
        const element = document.getElementsByTagName('html')[0];
        element.classList.add('fix-address-bar2');
        element.style.overflow = 'auto';
    }

    /**
     * アドレスバーの修正を消去
     */
    private removeFixAddressBarClass(): void {
        const element = document.getElementsByTagName('html')[0];
        element.classList.remove('fix-address-bar2');
        element.style.overflow = '';
    }

    /**
     * ページ離脱時に呼ばれる (ホームはスクロール位置を保存しない)
     */
    public handleBeforeRouteLeave(to: Route, from: Route, next: () => void): void {
        next();
    }
}

namespace Dashboard {
    export const MIN_MIDTH_OF_SIDE_BY_SIDE = 1023;
}

function createEmptyLayouts(): Record<DashboardGridDevice, DashboardLayout> {
    const empty = (): DashboardLayout => ({ schemaVersion: 1, revision: 0, widgets: [] });
    return { desktop: empty(), tablet: empty(), mobile: empty() };
}

function cloneLayout(layout: DashboardLayout): DashboardLayout {
    return JSON.parse(JSON.stringify(layout)) as DashboardLayout;
}

export default Object.assign(toNative(Dashboard), {
    beforeRouteLeave(this: Dashboard, to: Route, from: Route, next: () => void): void {
        this.handleBeforeRouteLeave(to, from, next);
    },
});
</script>

<style lang="sass" scoped>
// ホームは幅に応じて列数が変わるだけで、ページ全体を通常どおりスクロールさせる
.app-content
    max-width: 1800px
    width: 100%
</style>
