<template>
    <v-main>
        <EditTitleBar
            v-if="isEditMode === true"
            :title="selectedTitle"
            v-model:isEditMode="isEditMode"
            v-on:exit="onFinishEdit"
            v-on:selectall="onSelectAll"
            v-on:delete="onMultiplueDeletion"
        ></EditTitleBar>
        <TitleBar v-else title="エンコード">
            <template v-slot:menu>
                <v-btn icon variant="text" :disabled="encodeState.getEncodeInfo().restoreHeld" v-on:click="onEdit">
                    <v-icon>mdi-pencil</v-icon>
                </v-btn>
            </template>
        </TitleBar>
        <transition name="page">
            <div ref="appContent" class="mx-auto app-content pa-2">
                <v-alert v-if="encodeState.getEncodeInfo().restoreHeld" type="warning" class="mb-2">
                    エンコードを保留しています。録画・再生は利用できます。管理者は旧ジョブの実行状況と出力を確認してください。確認前に同じジョブを再登録しないでください。
                </v-alert>
                <v-alert v-if="handoff" :type="handoff.unknown || handoff.review ? 'warning' : 'info'" class="mb-2">
                    <span v-if="handoff.unknown">自動エンコード依頼の状態を確認できません。重複登録は避けてください。</span>
                    <span v-else>録画からの自動依頼：送達待ち {{ handoff.pending }} 件、受領済み {{ handoff.accepted }} 件、要確認 {{ handoff.review }} 件。</span>
                </v-alert>
                <div v-if="encodeState.getEncodeInfo().runningItems.length > 0">
                    <div class="title">エンコード中</div>
                    <EncodeItems :items="encodeState.getEncodeInfo().runningItems" v-model:isEditMode="isEditMode" v-on:selected="selectItem"></EncodeItems>
                </div>
                <div v-if="encodeState.getEncodeInfo().waitItems.length > 0">
                    <div class="title pt-2">待機中</div>
                    <EncodeItems :items="encodeState.getEncodeInfo().waitItems" v-model:isEditMode="isEditMode" v-on:selected="selectItem"></EncodeItems>
                </div>
                <div style="visibility: hidden">dummy</div>
            </div>
        </transition>
        <EncodeMultipleDeletionDialog
            v-model:isOpen="isOpenMultiplueDeletionDialog"
            :total="encodeState.getSelectedCnt()"
            v-on:delete="onExecuteMultiplueDeletion"
        ></EncodeMultipleDeletionDialog>
    </v-main>
</template>

<script lang="ts">
import EncodeItems from '@/components/encode/EncodeItems.vue';
import EncodeMultipleDeletionDialog from '@/components/encode/EncodeMultipleDeletionDialog.vue';
import EditTitleBar from '@/components/titleBar/EditTitleBar.vue';
import TitleBar from '@/components/titleBar/TitleBar.vue';
import container from '@/model/ModelContainer';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import IEncodeState from '@/model/state/encode/IEncodeState';
import IScrollPositionState from '@/model/state/IScrollPositionState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { ISettingStorageModel, ISettingValue } from '@/model/storage/setting/ISettingStorageModel';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../api';


@Component({
    components: {
        EditTitleBar,
        TitleBar,
        EncodeItems,
        EncodeMultipleDeletionDialog,
    },
})
class Encode extends Vue {
    public isEditMode: boolean = false;
    public isOpenMultiplueDeletionDialog: boolean = false;

    public encodeState: IEncodeState = container.get<IEncodeState>('IEncodeState');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private settingValue: ISettingValue | null = null;
    private scrollState: IScrollPositionState = container.get<IScrollPositionState>('IScrollPositionState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    // socket.io の通知はメソッドで受ける (クラスフィールドのコールバックだと this が Vue インスタンスにならず、画面へ反映されない)
    public async onUpdateStatus(): Promise<void> {
        await this.encodeState.fetchData(this.isHalfWidth());
    }

    get handoff(): apid.AutoEncodeStatus | undefined { return this.encodeState.getEncodeInfo().autoHandoff; }

    get selectedTitle(): string {
        return `${this.encodeState.getSelectedCnt()} 件選択`;
    }

    public created(): void {
        this.settingValue = this.setting.getSavedValue();

        // socket.io イベント
        this.socketIoModel.onUpdateState(this.onUpdateStatus);
        this.socketIoModel.onUpdateEncodeState(this.onUpdateStatus);
    }

    public beforeUnmount(): void {
        // socket.io イベント
        this.socketIoModel.offUpdateState(this.onUpdateStatus);
        this.socketIoModel.offUpdateEncodeState(this.onUpdateStatus);
    }

    public onEdit(): void {
        this.isEditMode = true;
    }

    public onFinishEdit(): void {
        this.encodeState.clearSelect();
    }

    public onSelectAll(): void {
        this.encodeState.selectAll();
    }

    public selectItem(ruleId: apid.ReserveId): void {
        this.encodeState.select(ruleId);
    }

    public onMultiplueDeletion(): void {
        this.isOpenMultiplueDeletionDialog = true;
    }

    public async onExecuteMultiplueDeletion(): Promise<void> {
        this.isOpenMultiplueDeletionDialog = false;
        this.isEditMode = false;
        try {
            await this.encodeState.multiplueDeletion();
            this.snackbarState.open({
                color: 'success',
                text: '選択したエンコードをキャンセルしました。',
            });
        } catch (err) {
            this.snackbarState.open({
                color: 'error',
                text: '一部エンコードのキャンセルに失敗しました。',
            });
        }
    }

    @Watch('$route', { immediate: true, deep: true })
    public onUrlChange(): void {
        this.encodeState.clearData();

        this.$nextTick(async () => {
            await this.encodeState.fetchData(this.isHalfWidth()).catch(err => {
                this.snackbarState.open({
                    color: 'error',
                    text: 'エンコード情報取得に失敗',
                });

                console.error(err);
            });

            // データ取得完了を通知
            await this.scrollState.emitDoneGetData();
        });
    }

    /**
     * 半角で取得するか
     * @return boolean
     */
    private isHalfWidth(): boolean {
        return this.settingValue === null ? true : this.settingValue.isHalfWidthDisplayed;
    }
}

export default toNative(Encode);
</script>

<style lang="sass" scoped>
.app-content
    max-width: 800px
</style>
