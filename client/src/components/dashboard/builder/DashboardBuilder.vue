<template>
    <div class="dash-builder d-flex flex-column">
        <DashboardToolbar
            :device="device"
            :context="context"
            :dirty="dirty"
            :can-undo="canUndo"
            :can-redo="canRedo"
            :saving="saving"
            :preview-mode="previewMode"
            v-on:device-change="onDeviceChange"
            v-on:undo="onUndo"
            v-on:redo="onRedo"
            v-on:toggle-preview="previewMode = !previewMode"
            v-on:save="onSave"
            v-on:cancel="onCancel"
            v-on:copy-layout="onCopyLayout"
            v-on:export-json="openJson('export')"
            v-on:import-json="openJson('import')"
            v-on:reset-device="onResetDevice"
            v-on:reset-all="onResetAll"
        ></DashboardToolbar>

        <div v-if="inheritanceLabel !== ''" class="text-caption text-medium-emphasis px-3 pt-2">
            この端末の適用元: {{ inheritanceLabel }}
        </div>

        <div v-if="!isNarrow" class="builder-panes d-flex flex-row ga-3 pa-3">
            <aside class="pane pane-left">
                <WidgetPalette
                    :definitions="definitionList"
                    :widgets="widgets"
                    :device="device"
                    :draggable="!previewMode"
                    v-on:add="onAdd"
                ></WidgetPalette>
            </aside>

            <section class="pane pane-center">
                <DashboardCanvas
                    :device="device"
                    :widgets="widgets"
                    :definitions="definitionList"
                    :selected-id="selectedId"
                    :editing="!previewMode"
                    v-on:select="onSelect"
                    v-on:commit="onGridCommit"
                    v-on:drop-widget="onDrop"
                    v-on:move="onMove"
                    v-on:resize="onResize"
                    v-on:remove="onRemove"
                >
                    <template v-if="$slots.widget" v-slot:widget="slotProps">
                        <slot name="widget" v-bind="slotProps"></slot>
                    </template>
                </DashboardCanvas>
            </section>

            <aside class="pane pane-right">
                <WidgetProperties
                    :widget="selectedWidget"
                    :definition="selectedDefinition"
                    :device="device"
                    :can-duplicate="canDuplicateSelected"
                    :settings-only="isWidgetSettingsShortcut"
                    v-on:title="onTitle"
                    v-on:update-rect="onUpdateRect"
                    v-on:toggle-hidden="onToggleHidden"
                    v-on:settings="onSettings"
                    v-on:duplicate="onDuplicate"
                    v-on:remove="onRemoveSelected"
                >
                    <template v-if="$slots.settings" v-slot:settings="slotProps">
                        <slot name="settings" v-bind="slotProps"></slot>
                    </template>
                </WidgetProperties>
            </aside>
        </div>

        <div v-else class="d-flex flex-column ga-2 pa-2">
            <DashboardCanvas
                :device="device"
                :widgets="widgets"
                :definitions="definitionList"
                :selected-id="selectedId"
                :editing="!previewMode"
                :touch-mode="true"
                v-on:select="onSelect"
                v-on:commit="onGridCommit"
                v-on:drop-widget="onDrop"
                v-on:move="onMove"
                v-on:resize="onResize"
                v-on:remove="onRemove"
            >
                <template v-if="$slots.widget" v-slot:widget="slotProps">
                    <slot name="widget" v-bind="slotProps"></slot>
                </template>
            </DashboardCanvas>

            <div class="mobile-actions d-flex ga-2 pt-1">
                <v-btn class="mobile-action-button" variant="tonal" color="primary" min-height="48" prepend-icon="mdi-plus" v-on:click="paletteOpen = true">
                    ウィジェットを追加
                </v-btn>
                <v-btn class="mobile-action-button" variant="tonal" min-height="48" prepend-icon="mdi-tune" :disabled="selectedWidget === null" v-on:click="propertiesOpen = true">
                    選択中を編集
                </v-btn>
            </div>
            <div class="text-caption text-medium-emphasis px-1">
                {{ selectedWidget ? `選択中: ${selectedTitle}` : 'ウィジェットをタップすると選択できます' }}
            </div>

            <v-dialog v-model="paletteOpen" fullscreen scrollable>
                <v-card class="d-flex flex-column">
                    <v-toolbar density="compact" flat>
                        <v-btn icon="mdi-close" aria-label="閉じる" v-on:click="paletteOpen = false"></v-btn>
                        <v-toolbar-title class="app-bar-title">ウィジェットを追加</v-toolbar-title>
                    </v-toolbar>
                    <WidgetPalette
                        :definitions="definitionList"
                        :widgets="widgets"
                        :device="device"
                        :draggable="false"
                        v-on:add="onAddFromSheet"
                    ></WidgetPalette>
                </v-card>
            </v-dialog>

            <v-bottom-sheet v-model="propertiesOpen" max-width="720">
                <v-card class="sheet-card">
                    <div class="sheet-grip d-flex justify-center pt-2"><span class="grip"></span></div>
                    <div class="d-flex align-center px-3 pb-1">
                        <span class="text-subtitle-1 font-weight-medium flex-grow-1 min-w-0 sheet-title">{{ isWidgetSettingsShortcut ? '表示の設定' : 'ウィジェットの編集' }}</span>
                        <v-btn icon="mdi-close" variant="text" aria-label="閉じる" min-width="44" min-height="44" v-on:click="propertiesOpen = false"></v-btn>
                    </div>
                    <div class="sheet-body overflow-y-auto">
                        <WidgetProperties
                            :widget="selectedWidget"
                            :definition="selectedDefinition"
                            :device="device"
                            :can-duplicate="canDuplicateSelected"
                            :settings-only="isWidgetSettingsShortcut"
                            v-on:title="onTitle"
                            v-on:update-rect="onUpdateRect"
                            v-on:toggle-hidden="onToggleHidden"
                            v-on:settings="onSettings"
                            v-on:duplicate="onDuplicate"
                            v-on:remove="onRemoveSelected"
                        >
                            <template v-if="$slots.settings" v-slot:settings="slotProps">
                                <slot name="settings" v-bind="slotProps"></slot>
                            </template>
                        </WidgetProperties>
                    </div>
                    <v-card-actions v-if="isWidgetSettingsShortcut" class="justify-end ga-2">
                        <v-btn variant="text" min-height="44" :disabled="saving" @click="onCancel">キャンセル</v-btn>
                        <v-btn color="primary" min-height="44" :loading="saving" :disabled="!dirty || saving" @click="onSave">設定を保存</v-btn>
                    </v-card-actions>
                </v-card>
            </v-bottom-sheet>
        </div>

        <v-dialog v-model="jsonOpen" max-width="720" scrollable>
            <v-card>
                <v-card-title class="text-subtitle-1">{{ jsonMode === 'export' ? 'レイアウトを書き出す' : 'レイアウトを読み込む' }}</v-card-title>
                <v-card-text>
                    <v-file-input
                        v-if="jsonMode === 'import'"
                        accept="application/json,.json"
                        label="JSON ファイルを選ぶ"
                        variant="outlined"
                        density="compact"
                        prepend-icon=""
                        prepend-inner-icon="mdi-file-code-outline"
                        v-on:update:model-value="onJsonFile"
                    ></v-file-input>
                    <v-textarea
                        v-model="jsonText"
                        :readonly="jsonMode === 'export'"
                        :label="jsonMode === 'export' ? 'この端末のレイアウト (JSON)' : '読み込む JSON'"
                        variant="outlined"
                        rows="12"
                        auto-grow
                        :error-messages="jsonError ? [jsonError] : []"
                        hide-details="auto"
                        class="json-text"
                    ></v-textarea>
                </v-card-text>
                <v-card-actions>
                    <v-spacer></v-spacer>
                    <v-btn variant="text" v-on:click="jsonOpen = false">閉じる</v-btn>
                    <v-btn v-if="jsonMode === 'import'" color="primary" variant="flat" :disabled="jsonText.trim() === ''" v-on:click="importJsonText">読み込む</v-btn>
                    <v-btn v-else variant="tonal" prepend-icon="mdi-download-outline" v-on:click="downloadJson">ファイルに保存</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>

        <v-dialog v-model="confirmOpen" max-width="440">
            <v-card>
                <v-card-title class="text-subtitle-1">{{ confirmTitle }}</v-card-title>
                <v-card-text class="text-body-2">{{ confirmText }}</v-card-text>
                <v-card-actions>
                    <v-spacer></v-spacer>
                    <v-btn variant="text" v-on:click="confirmOpen = false">やめる</v-btn>
                    <v-btn color="error" variant="flat" v-on:click="runConfirm">{{ confirmLabel }}</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>

        <v-snackbar v-model="snackbarOpen" :color="snackbarColor" :timeout="3000" location="bottom">
            {{ snackbarText }}
        </v-snackbar>
    </div>
</template>

<script lang="ts">
/**
 * ダッシュボードビルダー本体。個人レイアウトとシステム標準レイアウトで共通に使う。
 *
 * - 下書きと undo / redo は DashboardEditSession が持つ。永続化は親が `save` を受けて行う。
 * - 保存後・再読込後は親が `layouts` を更新し、`resetToken` を増やすこと (下書きを作り直す合図)。
 * - PC は 3 ペイン、スマホはキャンバス + ボトムシート / 全画面ダイアログ。操作はタッチとボタンで完結する。
 */
import { markRaw } from 'vue';
import DashboardCanvas from './DashboardCanvas.vue';
import DashboardToolbar from './DashboardToolbar.vue';
import WidgetPalette from './WidgetPalette.vue';
import WidgetProperties from './WidgetProperties.vue';
import { DashboardEditSession } from './DashboardEditSession';
import {
    addWidget,
    applyGridRects,
    copyDeviceLayout,
    describeEditError,
    duplicateWidget,
    removeWidget,
    setWidgetCustomTitle,
    setWidgetHidden,
    setWidgetSettings,
    updateWidgetRect,
    type DashboardEditResult,
    type DashboardLayouts,
    type DashboardRect,
} from './DashboardEditOps';
import type { GridCommitPayload } from './GridStackAdapter.vue';
import {
    DASHBOARD_DEVICES,
    DASHBOARD_MAX_WIDGETS,
    dashboardWidgetRegistry,
    validateDashboardLayout,
    type DashboardDevice,
    type DashboardLayout,
    type DashboardWidget,
    type DashboardWidgetDefinition,
    type WidgetSettings,
} from './DashboardBuilderTypes';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';

export interface DashboardSavePayload {
    layouts: DashboardLayouts;
    changedDevices: DashboardDevice[];
    restoredDevices: readonly DashboardDevice[];
}

export interface DashboardInheritance {
    mode: 'inherit' | 'custom';
    sourceLabel: string;
}

type ConfirmAction = 'cancel' | 'reset-device' | 'reset-all';

const DEVICE_TITLE: Record<DashboardDevice, string> = { desktop: 'PC', tablet: 'タブレット', mobile: 'スマホ' };

const createEmptyLayouts = (): DashboardLayouts => ({
    desktop: { schemaVersion: 1, revision: 0, widgets: [] },
    tablet: { schemaVersion: 1, revision: 0, widgets: [] },
    mobile: { schemaVersion: 1, revision: 0, widgets: [] },
});

@Component({
    components: { DashboardCanvas, DashboardToolbar, WidgetPalette, WidgetProperties },
    emits: ['save', 'cancel', 'dirty', 'device-change'],
})
class DashboardBuilder extends Vue {
    /** 個人設定かシステム標準か。文言の切替だけに使い、挙動は変えない */
    @Prop({ required: true, type: String })
    public context!: 'personal' | 'system';

    /** 編集の出発点。resetToken が変わったときだけ下書きへ反映する */
    @Prop({ required: true, type: Object })
    public layouts!: DashboardLayouts;

    @Prop({ required: true, type: Object })
    public resetLayouts!: DashboardLayouts;

    /** 親が再読込・保存後に増やす。下書きを基準へ作り直す合図 */
    @Prop({ default: 0, type: Number })
    public resetToken!: number;

    @Prop({ default: false, type: Boolean })
    public saving!: boolean;

    /** 省略時はレジストリ全件 */
    @Prop({ default: null })
    public definitions!: readonly DashboardWidgetDefinition[] | null;

    /** 最初に開く端末区分。省略時は画面幅で決める (狭い画面はスマホ、それ以外は PC) */
    @Prop({ default: null })
    public initialDevice!: DashboardDevice | null;

    @Prop({ default: null })
    public initialSelectedWidgetId!: string | null;

    /** 端末ごとの適用元の表示 (任意) */
    @Prop({ default: null })
    public inheritance!: Partial<Record<DashboardDevice, DashboardInheritance>> | null;

    public device: DashboardDevice = 'desktop';
    public selectedId: string | null = null;
    public previewMode: boolean = false;
    public paletteOpen: boolean = false;
    public propertiesOpen: boolean = false;

    /** 下書きの表示用の反映先。初期値を持たせないと vue-facing-decorator が反応性の対象として登録しない */
    public draft: DashboardLayouts = createEmptyLayouts();
    public dirty: boolean = false;
    public canUndo: boolean = false;
    public canRedo: boolean = false;

    public jsonOpen: boolean = false;
    public jsonMode: 'export' | 'import' = 'export';
    public jsonText: string = '';
    public jsonError: string = '';

    public confirmOpen: boolean = false;
    public confirmAction: ConfirmAction = 'cancel';
    public confirmTitle: string = '';
    public confirmText: string = '';
    public confirmLabel: string = '';

    public snackbarOpen: boolean = false;
    public snackbarText: string = '';
    public snackbarColor: string = 'success';

    /** undo / redo と基準の管理。Vue の反応性へ入れない (created で作る) */
    private session: DashboardEditSession = markRaw(new DashboardEditSession(createEmptyLayouts()));

    public onBeforeUnload(event: BeforeUnloadEvent): void {
        if (this.session.isDirty()) {
            event.preventDefault();
            event.returnValue = '';
        }
    }

    public onKeydown(event: KeyboardEvent): void {
        this.onGlobalKeydown(event);
    }

    public get isNarrow(): boolean {
        return this.$vuetify.display.smAndDown;
    }

    public get definitionList(): DashboardWidgetDefinition[] {
        if (this.definitions !== null) {
            return [...this.definitions];
        }
        return Object.values(dashboardWidgetRegistry);
    }

    public get widgets(): DashboardWidget[] {
        return this.draft[this.device].widgets;
    }

    public get selectedWidget(): DashboardWidget | null {
        return this.widgets.find(widget => widget.id === this.selectedId) ?? null;
    }

    public get isWidgetSettingsShortcut(): boolean {
        return this.initialSelectedWidgetId !== null && this.selectedId === this.initialSelectedWidgetId;
    }

    public get selectedDefinition(): DashboardWidgetDefinition | null {
        const widget = this.selectedWidget;
        return widget ? (this.definitionList.find(def => def.type === widget.type) ?? null) : null;
    }

    public get selectedTitle(): string {
        const widget = this.selectedWidget;
        if (!widget) {
            return '';
        }
        const custom = widget.settings.customTitle;
        return typeof custom === 'string' && custom !== '' ? custom : (this.selectedDefinition?.name ?? '');
    }

    public get canDuplicateSelected(): boolean {
        const widget = this.selectedWidget;
        if (!widget) {
            return false;
        }
        const definition = this.selectedDefinition;
        return (definition?.multiple ?? true) && this.widgets.length < DASHBOARD_MAX_WIDGETS;
    }

    public get inheritanceLabel(): string {
        return this.inheritance?.[this.device]?.sourceLabel ?? '';
    }

    /** 基準が親から差し替えられたら下書きを作り直す (編集中の変更は親の再読込では消さない前提) */
    @Watch('resetToken')
    public onResetTokenChanged(): void {
        this.session.rebase(this.layouts);
        this.selectedId = null;
        this.syncFromSession();
    }

    public created(): void {
        this.session = markRaw(new DashboardEditSession(this.layouts));
        this.draft = this.session.layouts;
        this.device = this.initialDevice ?? (this.isNarrow ? 'mobile' : 'desktop');
        if (this.initialSelectedWidgetId !== null && this.widgets.some(widget => widget.id === this.initialSelectedWidgetId)) {
            this.selectedId = this.initialSelectedWidgetId;
            this.propertiesOpen = this.isNarrow;
        }
    }

    public mounted(): void {
        window.addEventListener('beforeunload', this.onBeforeUnload);
        window.addEventListener('keydown', this.onKeydown);
    }

    public beforeUnmount(): void {
        window.removeEventListener('beforeunload', this.onBeforeUnload);
        window.removeEventListener('keydown', this.onKeydown);
    }

    /** 下書きを差し替えて表示・フラグを同期する */
    private syncFromSession(): void {
        this.draft = this.session.layouts;
        this.canUndo = this.session.canUndo;
        this.canRedo = this.session.canRedo;
        const dirty = this.session.isDirty();
        if (dirty !== this.dirty) {
            this.dirty = dirty;
            this.$emit('dirty', dirty);
        }
        if (this.selectedId !== null && !this.widgets.some(widget => widget.id === this.selectedId)) {
            this.selectedId = null;
        }
    }

    /** 編集結果を現在の端末の下書きへ反映する */
    private commitDevice(layout: DashboardLayout): void {
        const next: DashboardLayouts = { ...this.session.layouts, [this.device]: layout };
        if (this.session.commit(next)) {
            this.syncFromSession();
        }
    }

    /** 編集操作の結果を反映する。失敗は理由を表示する */
    private applyResult(result: DashboardEditResult, select: boolean = true): boolean {
        if (!result.ok) {
            this.notify(describeEditError(result.reason), 'warning');
            return false;
        }
        this.commitDevice(result.layout);
        if (select) {
            this.selectedId = result.widgetId;
        }
        return true;
    }

    private notify(text: string, color: string): void {
        this.snackbarText = text;
        this.snackbarColor = color;
        this.snackbarOpen = true;
    }

    public onDeviceChange(device: DashboardDevice): void {
        this.device = device;
        this.selectedId = null;
        this.$emit('device-change', device);
    }

    public onSelect(id: string | null): void {
        this.selectedId = id;
        if (this.isNarrow && id === null) {
            this.propertiesOpen = false;
        }
    }

    public onAdd(type: string): void {
        this.addAt(type, undefined);
        this.paletteOpen = false;
    }

    public onAddFromSheet(type: string): void {
        this.onAdd(type);
    }

    public onDrop(payload: { type: string; x: number; y: number }): void {
        this.addAt(payload.type, { x: payload.x, y: payload.y });
    }

    private addAt(type: string, placement: { x: number; y: number } | undefined): void {
        if (!this.isKnownType(type)) {
            return;
        }
        this.applyResult(addWidget(this.draft[this.device], type, this.device, placement));
    }

    private isKnownType(type: string): boolean {
        return this.definitionList.some(def => def.type === type);
    }

    public onGridCommit(payload: GridCommitPayload): void {
        const layout = applyGridRects(this.draft[this.device], this.device, payload.rects, payload.pinnedId);
        this.commitDevice(layout);
        if (payload.pinnedId !== null) {
            this.selectedId = payload.pinnedId;
        }
    }

    public onMove(payload: { id: string; dx: number; dy: number }): void {
        const widget = this.widgets.find(item => item.id === payload.id);
        if (!widget) {
            return;
        }
        this.applyResult(updateWidgetRect(this.draft[this.device], payload.id, this.device, { x: widget.x + payload.dx, y: widget.y + payload.dy }));
    }

    public onResize(payload: { id: string; dw: number; dh: number }): void {
        const widget = this.widgets.find(item => item.id === payload.id);
        if (!widget) {
            return;
        }
        this.applyResult(updateWidgetRect(this.draft[this.device], payload.id, this.device, { w: widget.w + payload.dw, h: widget.h + payload.dh }));
    }

    /** プロパティ欄からの移動・サイズ変更 (絶対値) */
    public onUpdateRect(patch: Partial<DashboardRect>): void {
        if (this.selectedId === null) {
            return;
        }
        this.applyResult(updateWidgetRect(this.draft[this.device], this.selectedId, this.device, patch));
    }

    public onRemove(id: string): void {
        this.selectedId = id;
        this.onRemoveSelected();
    }

    public onRemoveSelected(): void {
        if (this.selectedId === null) {
            return;
        }
        const removed = this.applyResult(removeWidget(this.draft[this.device], this.selectedId), false);
        if (removed) {
            this.selectedId = null;
            this.propertiesOpen = false;
        }
    }

    public onDuplicate(): void {
        if (this.selectedId === null) {
            return;
        }
        this.applyResult(duplicateWidget(this.draft[this.device], this.selectedId, this.device));
    }

    public onToggleHidden(hidden: boolean): void {
        if (this.selectedId === null) {
            return;
        }
        this.applyResult(setWidgetHidden(this.draft[this.device], this.selectedId, hidden), false);
    }

    public onTitle(title: string): void {
        if (this.selectedId === null) {
            return;
        }
        this.applyResult(setWidgetCustomTitle(this.draft[this.device], this.selectedId, title), false);
    }

    public onSettings(settings: WidgetSettings): void {
        if (this.selectedId === null) {
            return;
        }
        this.applyResult(setWidgetSettings(this.draft[this.device], this.selectedId, settings), false);
    }

    public onCopyLayout(payload: { from: DashboardDevice; to: DashboardDevice }): void {
        const next = copyDeviceLayout(this.session.layouts, payload.from, payload.to);
        if (this.session.commit(next)) {
            this.syncFromSession();
        }
        this.notify(`${DEVICE_TITLE[payload.from]} の配置を ${DEVICE_TITLE[payload.to]} へコピーしました (未保存)`, 'success');
    }

    public onUndo(): void {
        if (this.session.undo()) {
            this.syncFromSession();
        }
    }

    public onRedo(): void {
        if (this.session.redo()) {
            this.syncFromSession();
        }
    }

    public onSave(): void {
        if (!this.dirty || this.saving) {
            return;
        }
        const payload: DashboardSavePayload = {
            layouts: JSON.parse(JSON.stringify(this.session.layouts)) as DashboardLayouts,
            changedDevices: this.session.changedDevices(),
            restoredDevices: this.session.restoredDevices(),
        };
        this.$emit('save', payload);
    }

    public onCancel(): void {
        if (!this.dirty) {
            this.$emit('cancel');
            return;
        }
        this.askConfirm('cancel', '未保存の変更を破棄しますか', 'この画面で行った変更は保存されません。', '破棄する');
    }

    public onResetDevice(device: DashboardDevice): void {
        const label = this.context === 'system' ? '組み込み初期値' : 'システム標準';
        this.askConfirm('reset-device', `${DEVICE_TITLE[device]} を${label}に戻しますか`, `${DEVICE_TITLE[device]} の配置は${label}へ戻ります。保存するまで確定しません。`, '戻す');
        this.confirmDevice = device;
    }

    public onResetAll(): void {
        const label = this.context === 'system' ? '組み込み初期値' : 'システム標準';
        this.askConfirm('reset-all', `全端末を${label}に戻しますか`, `PC・タブレット・スマホのすべての配置が${label}へ戻ります。`, '戻す');
    }

    /** 初期化の対象端末 (reset-device のとき) */
    public confirmDevice: DashboardDevice = 'desktop';

    private askConfirm(action: ConfirmAction, title: string, text: string, label: string): void {
        this.confirmAction = action;
        this.confirmTitle = title;
        this.confirmText = text;
        this.confirmLabel = label;
        this.confirmOpen = true;
    }

    public runConfirm(): void {
        this.confirmOpen = false;
        switch (this.confirmAction) {
            case 'cancel':
                this.$emit('cancel');
                break;
            case 'reset-device':
                if (this.session.restore(this.resetLayouts, [this.confirmDevice])) this.syncFromSession();
                break;
            case 'reset-all':
                if (this.session.restore(this.resetLayouts, DASHBOARD_DEVICES)) this.syncFromSession();
                break;
        }
    }

    public openJson(mode: 'export' | 'import'): void {
        this.jsonMode = mode;
        this.jsonError = '';
        this.jsonText = mode === 'export' ? JSON.stringify(this.draft[this.device], null, 2) : '';
        this.jsonOpen = true;
    }

    public downloadJson(): void {
        const blob = new Blob([this.jsonText], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `dashboard-${this.device}.json`;
        anchor.click();
        URL.revokeObjectURL(url);
    }

    public async onJsonFile(value: File | File[] | null): Promise<void> {
        const file = Array.isArray(value) ? value[0] : value;
        if (!file) {
            return;
        }
        this.jsonText = await file.text();
    }

    /** JSON を検証し、合格したら現在の端末へ反映する。revision は現在値を保つ */
    public importJsonText(): void {
        let parsed: unknown;
        try {
            parsed = JSON.parse(this.jsonText);
        } catch {
            this.jsonError = 'JSON の形式が正しくありません';
            return;
        }
        const result = validateDashboardLayout(parsed);
        if (result.layout === null) {
            this.jsonError = result.errors[0] ?? 'レイアウトとして読み込めません';
            return;
        }
        const layout: DashboardLayout = { ...result.layout, revision: this.draft[this.device].revision };
        this.jsonOpen = false;
        this.commitDevice(layout);
        this.selectedId = null;
        this.notify('JSON を読み込みました (未保存)', 'success');
    }

    /** キャンバス外のキー操作。入力欄にフォーカスがあるときは奪わない */
    private onGlobalKeydown(event: KeyboardEvent): void {
        const target = event.target as HTMLElement | null;
        if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) {
            return;
        }
        if (!(event.ctrlKey || event.metaKey)) {
            return;
        }
        const key = event.key.toLowerCase();
        if (key === 'z' && !event.shiftKey) {
            event.preventDefault();
            this.onUndo();
        } else if ((key === 'z' && event.shiftKey) || key === 'y') {
            event.preventDefault();
            this.onRedo();
        }
    }
}

export default toNative(DashboardBuilder);
</script>

<style lang="sass" scoped>
.dash-builder
    min-width: 0
    width: 100%

.builder-panes
    min-height: 0
    .pane
        min-width: 0
        max-height: calc(100vh - 200px)
        overflow: hidden
    .pane-left
        flex: 0 0 260px
        display: flex
        flex-direction: column
        border-right: 1px solid rgba(var(--v-theme-on-surface), 0.1)
        padding-right: 12px
    .pane-center
        flex: 1 1 auto
        overflow-y: auto
    .pane-right
        flex: 0 0 300px
        overflow-y: auto
        border-left: 1px solid rgba(var(--v-theme-on-surface), 0.1)
        padding-left: 12px

.sheet-card
    max-height: 85vh
    display: flex
    flex-direction: column
    border-radius: 16px 16px 0 0

.sheet-body
    padding-bottom: env(safe-area-inset-bottom)
    min-height: 0

.sheet-grip .grip
    width: 40px
    height: 4px
    border-radius: 2px
    background: rgba(var(--v-theme-on-surface), 0.3)

.min-w-0
    min-width: 0

.sheet-title
    overflow: hidden
    text-overflow: ellipsis
    white-space: nowrap

.mobile-actions
    width: 100%
    min-width: 0

.mobile-action-button
    flex: 1 1 0
    min-width: 0

</style>
