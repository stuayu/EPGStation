<template>
    <div class="guide-toru-display-dialog">
        <v-dialog v-model="dialogModel" max-width="500" scrollable>
            <v-card>
                <v-card-title class="text-subtitle-1 font-weight-bold">トル数の表示</v-card-title>
                <v-card-text class="pa-4">
                    <v-alert v-if="toruGuide !== null" type="info" variant="tonal" density="compact" class="mb-3">
                        <div class="d-flex align-center flex-wrap ga-2">
                            <span class="flex-grow-1">{{ toruGuide.message }}</span>
                            <v-btn v-if="toruGuide.linkText && toruGuide.linkTo" size="small" variant="text" color="primary" :to="toruGuide.linkTo" @click="dialogModel = false">
                                {{ toruGuide.linkText }}
                            </v-btn>
                        </div>
                    </v-alert>
                    <v-radio-group v-model="selected" hide-details>
                        <v-radio v-for="item in items" :key="item.value" :label="item.title" :value="item.value"></v-radio>
                    </v-radio-group>
                    <div class="text-subtitle-2 mt-4">集計範囲</div>
                    <v-radio-group v-model="selectedCountMode" hide-details>
                        <v-radio label="全国 (既定)" value="national"></v-radio>
                        <v-radio label="この地域" value="local"></v-radio>
                    </v-radio-group>
                    <div class="text-caption mt-2">人気度は色とアイコンに加えて文字でも示します。番組の詳細で数値を確認できます。</div>
                </v-card-text>
                <v-divider></v-divider>
                <v-card-actions>
                    <v-spacer></v-spacer>
                    <v-btn color="error" variant="text" v-on:click="dialogModel = false">キャンセル</v-btn>
                    <v-btn color="primary" variant="text" v-on:click="update">更新</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </div>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import { IToruDisplaySettingStorageModel } from '@/model/storage/toru/IToruDisplaySettingStorageModel';
import { TORU_GUIDE_DISPLAY_MODE_ITEMS, ToruCountDisplayMode, ToruGuideDisplayMode } from '@/util/ToruDisplayTypes';
import IToruState from '@/model/state/toru/IToruState';
import { resolveToruSetupGuide } from '@/util/ToruSetupUtil.mjs';
import type { ToruSetupGuide } from '@/util/ToruSetupUtil.mjs';
import { canOpenServerSettings } from '@/util/ServerSettingsAccessUtil';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';

@Component({})
class GuideToruDisplayDialog extends Vue {
    @Prop({ type: Boolean, default: false }) public isOpen!: boolean;

    public items = TORU_GUIDE_DISPLAY_MODE_ITEMS;
    public selected: ToruGuideDisplayMode = 'standard';
    public selectedCountMode: ToruCountDisplayMode = 'national';
    public dialogModel: boolean = false;
    /** トル数が未設定・無効のときの案内 (表示モードは選べるが、値が出ないことを知らせる) */
    public toruGuide: ToruSetupGuide | null = null;

    private setting: IToruDisplaySettingStorageModel = container.get<IToruDisplaySettingStorageModel>('IToruDisplaySettingStorageModel');
    private toruState: IToruState = container.get<IToruState>('IToruState');

    @Watch('isOpen')
    public onChangeIsOpen(): void {
        this.dialogModel = this.isOpen;
        if (this.isOpen === true) {
            this.selected = this.setting.getSavedValue().guide;
            this.selectedCountMode = this.setting.getSavedValue().countMode ?? 'national';
            void this.loadToruGuide();
        }
    }

    @Watch('dialogModel')
    public onChangeDialogModel(): void {
        if (this.dialogModel === false) {
            this.$emit('update:isOpen', false);
        }
    }

    /**
     * トル数の状態を取り、未設定・無効なら設定画面への案内を用意する
     */
    public async loadToruGuide(): Promise<void> {
        const canOpen = await canOpenServerSettings();
        const status = await this.toruState.fetchStatus();
        this.toruGuide = resolveToruSetupGuide(status, canOpen);
    }

    /**
     * 選んだ表示モードを保存して番組表へ通知する
     */
    public update(): void {
        this.setting.tmp.guide = this.selected;
        this.setting.tmp.countMode = this.selectedCountMode;
        this.setting.save();
        this.dialogModel = false;
        this.$emit('update', this.selected);
    }
}

export default toNative(GuideToruDisplayDialog);
</script>
