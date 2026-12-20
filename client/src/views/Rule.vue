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
        <TitleBar v-else title="ルール">
            <template v-slot:menu>
                <RuleSearchMenu></RuleSearchMenu>
                <v-btn icon variant="text" aria-label="ルールを一括選択" v-on:click="onEdit">
                    <v-icon>mdi-pencil</v-icon>
                </v-btn>
            </template>
        </TitleBar>
        <transition name="page">
            <div ref="appContent" class="app-content">
                <v-container>
                    <div v-if="!isEditMode" class="rule-list-intro">
                        <span class="rule-list-count" aria-live="polite">{{ isLoading ? '読み込み中…' : `${ruleState.getTotal()} 件のルール` }}</span>
                        <v-btn v-on:click="addRule" prepend-icon="mdi-plus" color="primary" variant="flat">ルールを作成</v-btn>
                    </div>
                    <div v-if="ruleState.getRules().length > 0" v-bind:style="contentWrapStyle">
                        <RuleItems :rules="ruleState.getRules()" v-model:isEditMode="isEditMode" v-on:selected="selectItem"></RuleItems>
                        <Pagination :total="ruleState.getTotal()" :pageSize="settingValue?.rulesLength ?? 0"></Pagination>
                    </div>
                    <v-alert v-else-if="showOfflineNoData" type="info" variant="tonal">オフラインのため表示できません (保存データなし)</v-alert>
                    <v-alert v-else-if="!isLoading" type="info" variant="tonal">条件に合うルールがありません。</v-alert>
                    <!-- EDCB に登録されている自動予約 (EDCB の操作が許可されているときだけ出る。ルールと同じ画面で編集・反映できる) -->
                    <EdcbRuleAutoAdds v-if="isEditMode === false"></EdcbRuleAutoAdds>
                </v-container>
            </div>
        </transition>
        <RuleMultipleDeletionDialog
            v-model:isOpen="isOpenMultiplueDeletionDialog"
            :total="ruleState.getSelectedCnt()"
            v-on:delete="onExecuteMultiplueDeletion"
        ></RuleMultipleDeletionDialog>
    </v-main>
</template>

<script lang="ts">
import EdcbRuleAutoAdds from '@/components/edcb/EdcbRuleAutoAdds.vue';
import Pagination from '@/components/pagination/Pagination.vue';
import RuleItems from '@/components/rules/RuleItems.vue';
import RuleMultipleDeletionDialog from '@/components/rules/RuleMultipleDeletionDialog.vue';
import RuleSearchMenu from '@/components/rules/RuleSearchMenu.vue';
import EditTitleBar from '@/components/titleBar/EditTitleBar.vue';
import TitleBar from '@/components/titleBar/TitleBar.vue';
import container from '@/model/ModelContainer';
import ISocketIOModel from '@/model/socketio/ISocketIOModel';
import IScrollPositionState from '@/model/state/IScrollPositionState';
import IRuleState, { RuleFetchOption } from '@/model/state/rule/IRuleState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { ISettingStorageModel, ISettingValue } from '@/model/storage/setting/ISettingStorageModel';
import Util from '@/util/Util';
import { isOfflineStartup, isOfflineApiCacheUnavailable } from '@/util/OfflineStartup';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';
import type { RouteLocationNormalized as Route } from 'vue-router';
import * as apid from '../../../api';
import { shouldShowOfflineNoData } from '../../../src/util/OfflineUxUtil';

@Component({
    components: {
        EdcbRuleAutoAdds,
        EditTitleBar,
        TitleBar,
        RuleSearchMenu,
        RuleItems,
        Pagination,
        RuleMultipleDeletionDialog,
    },
})
class Reserves extends Vue {
    public isLoading: boolean = true;
    public isEditMode: boolean = false;
    public isOpenMultiplueDeletionDialog: boolean = false;

    private isVisibilityHidden: boolean = false;
    public ruleState: IRuleState = container.get<IRuleState>('IRuleState');
    get showOfflineNoData(): boolean {
        return shouldShowOfflineNoData(isOfflineStartup(), this.isLoading, isOfflineApiCacheUnavailable() === true && this.ruleState.getRules().length === 0);
    }
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    public settingValue: ISettingValue | null = null;
    private scrollState: IScrollPositionState = container.get<IScrollPositionState>('IScrollPositionState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private socketIoModel: ISocketIOModel = container.get<ISocketIOModel>('ISocketIOModel');
    // socket.io の通知はメソッドで受ける (クラスフィールドのコールバックだと this が Vue インスタンスにならず、画面へ反映されない)
    public async onUpdateStatus(): Promise<void> {
        await this.ruleState.fetchData(this.createFetchDataOption());
    }

    get selectedTitle(): string {
        return `${this.ruleState.getSelectedCnt()} 件選択`;
    }

    get contentWrapStyle(): any {
        return this.isVisibilityHidden === false
            ? {}
            : {
                  opacity: 0,
                  visibility: 'hidden',
              };
    }

    public created(): void {
        this.settingValue = this.setting.getSavedValue();

        // socket.io イベント
        this.socketIoModel.onUpdateState(this.onUpdateStatus);
    }

    public beforeUnmount(): void {
        // socket.io イベント
        this.socketIoModel.offUpdateState(this.onUpdateStatus);
    }

    public handleBeforeRouteUpdate(to: Route, from: Route, next: () => void): void {
        this.isVisibilityHidden = true;

        this.$nextTick(() => {
            next();
        });
    }

    public addRule(): void {
        Util.move(this.$router, {
            path: '/search',
            query: { newRule: '1' },
        });
    }

    public onEdit(): void {
        this.isEditMode = true;
    }

    public onFinishEdit(): void {
        this.ruleState.clearSelect();
    }

    public onSelectAll(): void {
        this.ruleState.selectAll();
    }

    public selectItem(ruleId: apid.ReserveId): void {
        this.ruleState.select(ruleId);
    }

    public onMultiplueDeletion(): void {
        this.isOpenMultiplueDeletionDialog = true;
    }

    public async onExecuteMultiplueDeletion(): Promise<void> {
        this.isOpenMultiplueDeletionDialog = false;
        this.isEditMode = false;
        try {
            await this.ruleState.multiplueDeletion();
            this.snackbarState.open({
                color: 'success',
                text: '選択したルールを削除しました。',
            });
        } catch (err) {
            this.snackbarState.open({
                color: 'error',
                text: '一部ルールの削除に失敗しました。',
            });
        }
    }

    @Watch('$route', { immediate: true, deep: true })
    public onUrlChange(): void {
        this.ruleState.clearData();
        this.$nextTick(async () => {
            await this.ruleState.fetchData(this.createFetchDataOption()).catch(err => {
                this.snackbarState.open({
                    color: 'error',
                    text: 'ルールデータ取得に失敗',
                });
                console.error(err);
            });
            this.isLoading = false;

            this.isVisibilityHidden = false;

            // データ取得完了を通知
            await this.scrollState.emitDoneGetData();
        });
    }

    /**
     * ルールデータ取得時のオプションを生成する
     * @return RuleFetchOption
     */
    private createFetchDataOption(): RuleFetchOption {
        if (this.settingValue === null) {
            throw new Error('SettingValueIsNull');
        }

        const type = this.$route.query.type;

        const option: RuleFetchOption = {
            offset: (Util.getPageNum(this.$route) - 1) * this.settingValue.rulesLength,
            limit: this.settingValue.rulesLength,
            type: 'normal',
            isHalfWidth: this.settingValue.isHalfWidthDisplayed,
        };

        if (typeof this.$route.query.keyword === 'string') {
            option.keyword = this.$route.query.keyword;
        }

        return option;
    }
}

export default Object.assign(toNative(Reserves), {
    beforeRouteUpdate(this: Reserves, to: Route, from: Route, next: () => void): void {
        this.handleBeforeRouteUpdate(to, from, next);
    },
});
</script>

<style lang="sass" scoped>
.rule-list-intro
    display: flex
    align-items: center
    justify-content: space-between
    flex-wrap: wrap
    gap: 8px
    margin: 0 auto 12px

    .v-btn
        min-height: 44px

.rule-list-count
    color: rgba(var(--v-theme-on-surface), .82)
</style>
