<template>
    <div class="dash-toolbar d-flex flex-wrap align-center ga-2 pa-2">
        <div class="d-flex align-center ga-2 min-w-0 toolbar-target">
            <v-icon :icon="context === 'system' ? 'mdi-shield-account-outline' : 'mdi-account-outline'" size="small"></v-icon>
            <span class="text-body-2 font-weight-medium target-label">{{ targetLabel }}</span>
            <v-chip v-if="dirty" size="x-small" color="warning" variant="tonal" label>未保存</v-chip>
        </div>

        <v-btn-toggle
            class="device-toggle"
            :model-value="device"
            mandatory
            density="comfortable"
            variant="outlined"
            divided
            v-on:update:model-value="onDeviceChange"
        >
            <v-btn v-for="item in deviceItems" :key="item.value" :value="item.value" size="small" min-height="40">
                <v-icon :icon="item.icon" size="small" class="mr-1"></v-icon>
                <span class="device-name">{{ item.title }}</span>
            </v-btn>
        </v-btn-toggle>

        <div class="d-flex align-center ga-1">
            <v-btn icon="mdi-undo" variant="text" aria-label="元に戻す" title="元に戻す (Ctrl+Z)" :disabled="!canUndo" min-width="40" min-height="40" v-on:click="$emit('undo')"></v-btn>
            <v-btn icon="mdi-redo" variant="text" aria-label="やり直す" title="やり直す (Ctrl+Shift+Z)" :disabled="!canRedo" min-width="40" min-height="40" v-on:click="$emit('redo')"></v-btn>
            <v-btn
                :icon="previewMode ? 'mdi-pencil-outline' : 'mdi-eye-outline'"
                variant="text"
                :aria-label="previewMode ? '編集に戻る' : 'プレビュー'"
                :title="previewMode ? '編集に戻る' : 'プレビュー'"
                min-width="40"
                min-height="40"
                v-on:click="$emit('toggle-preview')"
            ></v-btn>

            <v-menu location="bottom end">
                <template v-slot:activator="{ props: menuProps }">
                    <v-btn v-bind="menuProps" icon="mdi-dots-vertical" variant="text" aria-label="その他の操作" min-width="40" min-height="40"></v-btn>
                </template>
                <v-list density="compact" min-width="240">
                    <v-list-subheader>レイアウト</v-list-subheader>
                    <v-list-item
                        v-for="copy in copyTargets"
                        :key="`copy-${copy.to}`"
                        :title="`${copy.fromTitle} → ${copy.toTitle} にコピー`"
                        prepend-icon="mdi-content-copy"
                        v-on:click="$emit('copy-layout', { from: device, to: copy.to })"
                    ></v-list-item>
                    <v-divider class="my-1"></v-divider>
                    <v-list-item title="JSON を書き出す" prepend-icon="mdi-export-variant" v-on:click="$emit('export-json')"></v-list-item>
                    <v-list-item title="JSON を読み込む" prepend-icon="mdi-import" v-on:click="$emit('import-json')"></v-list-item>
                    <v-divider class="my-1"></v-divider>
                    <v-list-item
                        :title="`${targetDeviceTitle} を${resetDeviceLabel}`"
                        prepend-icon="mdi-restore"
                        v-on:click="$emit('reset-device', device)"
                    ></v-list-item>
                    <v-list-item :title="resetAllLabel" prepend-icon="mdi-backup-restore" v-on:click="$emit('reset-all')"></v-list-item>
                </v-list>
            </v-menu>
        </div>

        <div class="d-flex align-center ga-2 ml-auto actions">
            <v-btn variant="text" :disabled="saving" v-on:click="$emit('cancel')">キャンセル</v-btn>
            <v-btn color="primary" variant="flat" :loading="saving" :disabled="!dirty || saving" prepend-icon="mdi-content-save-outline" v-on:click="$emit('save')">保存</v-btn>
        </div>
    </div>
</template>

<script lang="ts">
/**
 * ダッシュボードビルダーの上部操作バー。端末切替・undo/redo・プレビュー・保存・キャンセルを持つ。
 * 保存・初期化の実行は親が行う。ここは要求を emit するだけ。
 */
import type { DashboardDevice } from './DashboardBuilderTypes';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

const DEVICE_ITEMS: { value: DashboardDevice; title: string; icon: string }[] = [
    { value: 'desktop', title: 'PC', icon: 'mdi-monitor' },
    { value: 'tablet', title: 'タブレット', icon: 'mdi-tablet' },
    { value: 'mobile', title: 'スマホ', icon: 'mdi-cellphone' },
];

const DEVICE_TITLE: Record<DashboardDevice, string> = {
    desktop: 'PC',
    tablet: 'タブレット',
    mobile: 'スマホ',
};

@Component({
    emits: [
        'device-change',
        'undo',
        'redo',
        'toggle-preview',
        'save',
        'cancel',
        'copy-layout',
        'export-json',
        'import-json',
        'reset-device',
        'reset-all',
    ],
})
class DashboardToolbar extends Vue {
    @Prop({ required: true, type: String })
    public device!: DashboardDevice;

    @Prop({ required: true, type: String })
    public context!: 'personal' | 'system';

    @Prop({ default: false, type: Boolean })
    public dirty!: boolean;

    @Prop({ default: false, type: Boolean })
    public canUndo!: boolean;

    @Prop({ default: false, type: Boolean })
    public canRedo!: boolean;

    @Prop({ default: false, type: Boolean })
    public saving!: boolean;

    @Prop({ default: false, type: Boolean })
    public previewMode!: boolean;

    public get deviceItems(): { value: DashboardDevice; title: string; icon: string }[] {
        return DEVICE_ITEMS;
    }

    public get targetLabel(): string {
        return this.context === 'system' ? 'システム標準レイアウト (全ユーザーの既定)' : '個人のホーム画面';
    }

    public get targetDeviceTitle(): string {
        return DEVICE_TITLE[this.device];
    }

    public get resetDeviceLabel(): string {
        return this.context === 'system' ? '組み込み初期値に戻す' : 'システム標準に戻す';
    }

    public get resetAllLabel(): string {
        return this.context === 'system' ? '全端末を組み込み初期値に戻す' : '全端末をシステム標準に戻す';
    }

    /** 現在以外の端末へのコピー候補 */
    public get copyTargets(): { from: DashboardDevice; to: DashboardDevice; fromTitle: string; toTitle: string }[] {
        return DEVICE_ITEMS.filter(item => item.value !== this.device).map(item => ({
            from: this.device,
            to: item.value,
            fromTitle: DEVICE_TITLE[this.device],
            toTitle: item.title,
        }));
    }

    public onDeviceChange(value: DashboardDevice | null | undefined): void {
        if (value && value !== this.device) {
            this.$emit('device-change', value);
        }
    }
}

export default toNative(DashboardToolbar);
</script>

<style lang="sass" scoped>
.dash-toolbar
    min-width: 0
    border-bottom: 1px solid rgba(var(--v-theme-on-surface), 0.1)

.toolbar-target
    min-width: 0
    .target-label
        overflow: hidden
        text-overflow: ellipsis
        white-space: nowrap

.device-toggle
    max-width: 100%

.min-w-0
    min-width: 0

.actions
    flex: 0 0 auto
</style>
