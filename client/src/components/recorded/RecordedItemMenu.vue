<template>
    <div class="recorded-item-menu">
        <v-menu class="menu" v-model="isOpened" location="bottom start">
            <template v-slot:activator="{ props }">
                <v-btn icon variant="text" size="small" class="menu-button" v-bind="props">
                    <v-icon>mdi-dots-vertical</v-icon>
                </v-btn>
            </template>
            <v-list>
                <v-list-item v-if="typeof recordedItem.ruleId !== 'undefined'" v-on:click="gotoRule" slim>
                    <template #prepend>
                        <v-icon>mdi-calendar</v-icon>
                    </template>
                    <div class="v-list-item-content">
                        <v-list-item-title>ルールを開く</v-list-item-title>
                    </div>
                </v-list-item>
                <v-list-item v-on:click="search" slim>
                    <template #prepend>
                        <v-icon>mdi-magnify</v-icon>
                    </template>
                    <div class="v-list-item-content">
                        <v-list-item-title>関連する録画を検索</v-list-item-title>
                    </div>
                </v-list-item>
                <v-list-item v-if="aiAssistEnabled('programSummary')" v-on:click="openAiAssist('programSummary')" slim>
                    <template #prepend><v-icon>mdi-text-box-search-outline</v-icon></template>
                    <v-list-item-title>AI で番組を要約</v-list-item-title>
                </v-list-item>
                <v-list-item v-if="aiAssistEnabled('recordedQuestion')" v-on:click="openAiAssist('recordedQuestion')" slim>
                    <template #prepend><v-icon>mdi-comment-question-outline</v-icon></template>
                    <v-list-item-title>字幕について AI に質問</v-list-item-title>
                </v-list-item>
                <v-list-item v-on:click="createRule" slim>
                    <template #prepend>
                        <v-icon>mdi-playlist-plus</v-icon>
                    </template>
                    <div class="v-list-item-content">
                        <v-list-item-title>この番組でルールを作る</v-list-item-title>
                    </div>
                </v-list-item>
                <v-list-item v-if="recordedItem.isProtected === true" v-on:click="unprotect" slim>
                    <template #prepend>
                        <v-icon>mdi-lock-open</v-icon>
                    </template>
                    <div class="v-list-item-content">
                        <v-list-item-title>保護を解除</v-list-item-title>
                    </div>
                </v-list-item>
                <v-list-item v-else v-on:click="protect" slim>
                    <template #prepend>
                        <v-icon>mdi-lock</v-icon>
                    </template>
                    <div class="v-list-item-content">
                        <v-list-item-title>保護する</v-list-item-title>
                    </div>
                </v-list-item>
                <v-list-item v-if="recordedItem.isRecording === false && serverConfig.isEnableEncode() === true" v-on:click="openEncodeDialog" slim>
                    <template #prepend>
                        <v-icon>mdi-plus-circle-outline</v-icon>
                    </template>
                    <div class="v-list-item-content">
                        <v-list-item-title>エンコード</v-list-item-title>
                    </div>
                </v-list-item>
                <v-list-item v-if="recordedItem.isEncoding === true" v-on:click="stopEncode" slim>
                    <template #prepend>
                        <v-icon>mdi-stop</v-icon>
                    </template>
                    <div class="v-list-item-content">
                        <v-list-item-title>エンコードを停止</v-list-item-title>
                    </div>
                </v-list-item>
                <v-list-item v-on:click="openDeleteDialog" slim>
                    <template #prepend>
                        <v-icon>mdi-delete</v-icon>
                    </template>
                    <div class="v-list-item-content">
                        <v-list-item-title>削除</v-list-item-title>
                    </div>
                </v-list-item>
            </v-list>
        </v-menu>
        <div v-if="isOpened === true" class="menu-background" v-on:click="onClickMenuBackground"></div>
        <AddEncodeDialog v-model:isOpen="isOpenEncodeDialog" :recordedItem="recordedItem"></AddEncodeDialog>
        <RecordedDeleteDialog v-model:isOpen="isOpenDeleteDialog" :recordedItem="recordedItem"></RecordedDeleteDialog>
    </div>
</template>

<script lang="ts">
import AddEncodeDialog from '@/components/encode/AddEncodeDialog.vue';
import RecordedDeleteDialog from '@/components/recorded/RecordedDeleteDialog.vue';
import IRecordedApiModel from '@/model/api/recorded/IRecordedApiModel';
import container from '@/model/ModelContainer';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import StrUtil from '@/util/StrUtil';
import Util from '@/util/Util';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

@Component({
    components: {
        AddEncodeDialog,
        RecordedDeleteDialog,
    },
})
class RecordedItemMenu extends Vue {
    @Prop({
        required: true,
    })
    public recordedItem!: apid.RecordedItem;

    public isOpened: boolean = false;
    public isOpenDeleteDialog: boolean = false;
    public isOpenEncodeDialog: boolean = false;

    public serverConfig: IServerConfigModel = container.get<IServerConfigModel>('IServerConfigModel');
    public recordedApiModel = container.get<IRecordedApiModel>('IRecordedApiModel');
    private serverConfigModel = container.get<IServerConfigModel>('IServerConfigModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public async gotoRule(): Promise<void> {
        if (typeof this.recordedItem.ruleId === 'undefined') {
            return;
        }

        await Util.sleep(300);
        Util.move(this.$router, {
            path: '/search',
            query: {
                rule: this.recordedItem.ruleId.toString(10),
            },
        });
    }

    public async search(): Promise<void> {
        await Util.sleep(300);

        if (typeof this.recordedItem.ruleId !== 'undefined') {
            Util.move(this.$router, {
                path: '/recorded',
                query: {
                    ruleId: this.recordedItem.ruleId.toString(10),
                },
            });

            return;
        }

        // recorded 絞り込み
        Util.move(this.$router, {
            path: '/recorded',
            query: {
                keyword: StrUtil.createSearchKeyword(this.recordedItem.name),
            },
        });
    }

    /**
     * この番組の名前で検索画面を開き、ルールの下書きにする (ルールは保存しない。保存は検索画面で利用者が行う)
     */
    public async createRule(): Promise<void> {
        await Util.sleep(300);
        Util.move(this.$router, {
            path: '/search',
            query: {
                keyword: StrUtil.createSearchKeyword(this.recordedItem.name),
            },
        });
    }

    public aiAssistEnabled(feature: 'programSummary' | 'recordedQuestion'): boolean {
        return this.serverConfigModel.getConfig()?.aiAssist?.[feature] === true;
    }

    public async openAiAssist(feature: 'programSummary' | 'recordedQuestion'): Promise<void> {
        await Util.sleep(300);
        Util.move(this.$router, {
            path: '/ai-assist',
            query: { feature, recordedId: this.recordedItem.id.toString(10), target: 'recorded' },
        });
    }

    public async unprotect(): Promise<void> {
        try {
            await this.recordedApiModel.unprotect(this.recordedItem.id);
            this.snackbarState.open({
                color: 'success',
                text: '保護解除に成功',
            });
        } catch (err) {
            this.snackbarState.open({
                color: 'error',
                text: '保護解除に失敗',
            });
        }
    }

    public async protect(): Promise<void> {
        try {
            await this.recordedApiModel.protect(this.recordedItem.id);
            this.snackbarState.open({
                color: 'success',
                text: '保護に成功',
            });
        } catch (err) {
            this.snackbarState.open({
                color: 'error',
                text: '保護に失敗',
            });
        }
    }

    public async stopEncode(): Promise<void> {
        this.$emit('stopEncode', this.recordedItem.id);
    }

    public async openDeleteDialog(): Promise<void> {
        await Util.sleep(300);
        this.isOpenDeleteDialog = true;
    }

    public async openEncodeDialog(): Promise<void> {
        await Util.sleep(300);
        this.isOpenEncodeDialog = true;
    }

    public onClickMenuBackground(e: Event): boolean {
        e.stopPropagation();

        return false;
    }
}

export default toNative(RecordedItemMenu);
</script>
