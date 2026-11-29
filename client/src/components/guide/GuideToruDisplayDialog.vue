<template>
    <div class="guide-toru-display-dialog">
        <v-dialog v-model="dialogModel" max-width="500" scrollable>
            <v-card>
                <v-card-title class="text-subtitle-1 font-weight-bold">トル数の表示</v-card-title>
                <v-card-text class="pa-4">
                    <v-radio-group v-model="selected" hide-details>
                        <v-radio v-for="item in items" :key="item.value" :label="item.title" :value="item.value"></v-radio>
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
import { TORU_GUIDE_DISPLAY_MODE_ITEMS, ToruGuideDisplayMode } from '@/util/ToruDisplayTypes';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';

@Component({})
class GuideToruDisplayDialog extends Vue {
    @Prop({ type: Boolean, default: false }) public isOpen!: boolean;

    public items = TORU_GUIDE_DISPLAY_MODE_ITEMS;
    public selected: ToruGuideDisplayMode = 'standard';
    public dialogModel: boolean = false;

    private setting: IToruDisplaySettingStorageModel = container.get<IToruDisplaySettingStorageModel>('IToruDisplaySettingStorageModel');

    @Watch('isOpen')
    public onChangeIsOpen(): void {
        this.dialogModel = this.isOpen;
        if (this.isOpen === true) {
            this.selected = this.setting.getSavedValue().guide;
        }
    }

    @Watch('dialogModel')
    public onChangeDialogModel(): void {
        if (this.dialogModel === false) {
            this.$emit('update:isOpen', false);
        }
    }

    /**
     * 選んだ表示モードを保存して番組表へ通知する
     */
    public update(): void {
        this.setting.tmp.guide = this.selected;
        this.setting.save();
        this.dialogModel = false;
        this.$emit('update', this.selected);
    }
}

export default toNative(GuideToruDisplayDialog);
</script>
