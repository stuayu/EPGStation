<template>
    <div>
        <v-menu location="bottom start">
            <template v-slot:activator="{ props }">
                <v-btn icon variant="text" size="small" class="menu-button" aria-label="その他のルール操作" v-bind="props">
                    <v-icon>mdi-dots-vertical</v-icon>
                </v-btn>
            </template>
            <v-list class="menu-card">
                <v-list-item v-on:click="onRecorded" slim>
                    <template #prepend>
                        <v-icon>mdi-filmstrip-box-multiple</v-icon>
                    </template>
                    <div class="v-list-item-content">
                        <v-list-item-title>録画一覧</v-list-item-title>
                    </div>
                </v-list-item>
                <v-list-item v-on:click="onEdit" slim>
                    <template #prepend>
                        <v-icon>mdi-pencil</v-icon>
                    </template>
                    <div class="v-list-item-content">
                        <v-list-item-title>編集</v-list-item-title>
                    </div>
                </v-list-item>
                <v-list-item v-on:click="onDuplicate" slim>
                    <template #prepend><v-icon>mdi-content-duplicate</v-icon></template>
                    <v-list-item-title>複製</v-list-item-title>
                </v-list-item>
                <!-- EDCB の操作が許可されているときだけ (EDCB の自動予約へコピー) -->
                <v-list-item v-if="isEdcbAvailable === true" v-on:click="openCopyDialog" slim data-testid="rule-copy-to-edcb">
                    <template #prepend><v-icon>mdi-content-copy</v-icon></template>
                    <v-list-item-title>EDCB へコピー</v-list-item-title>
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
        <RuleDeleteDialog v-model:isOpen="isOpenDeleteDialog" :ruleItem="ruleItem"></RuleDeleteDialog>
        <EdcbRuleCopyDialog
            v-if="isEdcbAvailable === true"
            v-model="isOpenCopyDialog"
            direction="ruleToEdcb"
            :source-id="ruleItem.display.id"
            :source-label="ruleItem.display.keyword"
        ></EdcbRuleCopyDialog>
    </div>
</template>

<script lang="ts">
import EdcbRuleCopyDialog from '@/components/edcb/EdcbRuleCopyDialog.vue';
import RuleDeleteDialog from '@/components/rules/RuleDeleteDialog.vue';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import { shouldShowEdcbControl } from '@/util/EdcbViewUtil';
import { isOfflineStartup } from '@/util/OfflineStartup';
import { RuleStateData } from '@/model/state/rule/IRuleState';
import Util from '@/util/Util';
import container from '@/model/ModelContainer';
import IRuleApiModel from '@/model/api/rule/IRuleApiModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';

/**
 * EDCB の操作が許可されているかの確認結果。ルールの行ごとにメニューが作られるため、問い合わせは 1 回にまとめて少しのあいだ使い回す
 */
let edcbAvailableCache: { at: number; promise: Promise<boolean> } | null = null;
const EDCB_AVAILABLE_CACHE_MS = 60 * 1000;

@Component({
    components: {
        EdcbRuleCopyDialog,
        RuleDeleteDialog,
    },
})
class RuleItemMenu extends Vue {
    private ruleApi: IRuleApiModel = container.get<IRuleApiModel>('IRuleApiModel');
    private snackbar: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    @Prop({ required: true })
    public ruleItem!: RuleStateData;

    public isOpenDeleteDialog: boolean = false;
    /** EDCB の操作が許可されているか (許可されていなければメニューに出さない。確認に失敗したら出さない) */
    public isEdcbAvailable: boolean = false;
    public isOpenCopyDialog: boolean = false;

    public async mounted(): Promise<void> {
        if (isOfflineStartup() === true) return;
        const now = Date.now();
        if (edcbAvailableCache === null || now - edcbAvailableCache.at > EDCB_AVAILABLE_CACHE_MS) {
            const edcbApi = container.get<IEdcbApiModel>('IEdcbApiModel');
            edcbAvailableCache = {
                at: now,
                promise: edcbApi
                    .getStatus()
                    .then(status => shouldShowEdcbControl(status))
                    .catch(() => false),
            };
        }
        this.isEdcbAvailable = await edcbAvailableCache.promise;
    }

    public async openCopyDialog(): Promise<void> {
        await Util.sleep(300); // メニューが閉じるのを待つ (削除ダイアログと同じ)
        this.isOpenCopyDialog = true;
    }

    public onRecorded(): void {
        Util.move(this.$router, {
            path: '/recorded',
            query: {
                ruleId: this.ruleItem.display.id.toString(10),
            },
        });
    }

    public onEdit(): void {
        Util.move(this.$router, {
            path: '/search',
            query: {
                rule: this.ruleItem.display.id.toString(10),
            },
        });
    }

    public async onDuplicate(): Promise<void> {
        try {
            const source = await this.ruleApi.get(this.ruleItem.display.id);
            const duplicate = {
                isTimeSpecification: source.isTimeSpecification,
                searchOption: source.searchOption,
                reserveOption: { ...source.reserveOption, enable: false },
                ...(source.saveOption !== undefined ? { saveOption: source.saveOption } : {}),
                ...(source.encodeOption !== undefined ? { encodeOption: source.encodeOption } : {}),
            };
            const id = await this.ruleApi.add(duplicate);
            Util.move(this.$router, { path: '/search', query: { rule: id.toString(10) } });
        } catch (err) {
            this.snackbar.open({ color: 'error', text: 'ルールの複製に失敗しました' });
            console.error(err);
        }
    }

    public async openDeleteDialog(): Promise<void> {
        await Util.sleep(300);
        this.isOpenDeleteDialog = true;
    }
}

export default toNative(RuleItemMenu);
</script>
