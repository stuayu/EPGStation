<template>
    <div v-if="loaded === true" class="edcb-program-control">
        <div class="text-caption text-medium-emphasis mb-1">EDCB (別の録画ソフト) での予約</div>

        <!-- 予約済み: 有効/無効の表示と切替・削除 -->
        <template v-if="matched !== null">
            <div class="text-body-2 mb-2">
                {{ matched.enabled === true ? 'EDCB で予約済み' : 'EDCB で予約済み (無効)' }}
            </div>
            <div class="edcb-actions">
                <v-btn
                    size="small"
                    variant="text"
                    :disabled="busy === true"
                    :aria-label="matched.enabled === true ? '無効化' : '有効化'"
                    v-on:click="onToggleEnabled"
                >
                    {{ matched.enabled === true ? '無効化' : '有効化' }}
                </v-btn>
                <v-btn size="small" variant="text" :disabled="busy === true" aria-label="EDCB の予約を削除" v-on:click="isDeleteOpen = true">EDCB の予約を削除</v-btn>
            </div>
        </template>

        <!-- 未予約かつ終了済みでない: 予約ボタン -->
        <div v-else-if="isEnded === false" class="edcb-actions">
            <v-btn size="small" variant="text" :disabled="busy === true" aria-label="EDCB で予約" v-on:click="onAdd">EDCB で予約</v-btn>
        </div>

        <!-- 削除の確認ダイアログ -->
        <v-dialog v-model="isDeleteOpen" max-width="420">
            <v-card>
                <v-card-title class="text-subtitle-1">EDCB の予約を削除しますか?</v-card-title>
                <v-card-text>
                    <div v-if="matched !== null">{{ matched.title }}</div>
                    <div class="text-body-2 text-medium-emphasis mt-2">EDCB 側の予約が削除されます。この操作は取り消せません。</div>
                </v-card-text>
                <v-card-actions>
                    <v-spacer></v-spacer>
                    <v-btn variant="text" :disabled="busy === true" v-on:click="isDeleteOpen = false">キャンセル</v-btn>
                    <v-btn color="primary" variant="text" :loading="busy === true" :disabled="busy === true" v-on:click="onDelete">削除</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </div>
</template>

<script lang="ts">
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import container from '@/model/ModelContainer';
import { describeEdcbControlError, findEdcbControlReserve } from '@/util/EdcbViewUtil';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

/**
 * 番組表の番組ダイアログ (ProgramDialog) に置く EDCB の操作。
 * edcb.allowControl が true のときだけ ProgramDialog が描画する。
 * 開いたとき (および番組が変わったとき) に GET /api/edcb/control/reserves を呼び、
 * programId が一致する予約があれば「予約済み」+ 有効化/無効化 + 削除、なければ「EDCB で予約」を出す。
 * 終了済みの番組には予約ボタンを出さない。一覧の取得に失敗したら何も出さず、ダイアログの既存機能を壊さない。
 * 操作の失敗はスナックバーで理由を出す (409/404/502 は日本語)。実行中はボタンを無効にして二重送信しない。
 * 番組が変わったときの古い応答で表示を上書きしないよう世代番号を持つ
 */
@Component({})
class EdcbProgramControl extends Vue {
    private apiModel: IEdcbApiModel = container.get<IEdcbApiModel>('IEdcbApiModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    /** 開いている番組の ID */
    @Prop({ required: true }) public programId!: number;
    /** 開いている番組の終了時刻 (unix ミリ秒)。終了済み判定に使う */
    @Prop({ required: true }) public programEndAt!: number;

    /** 一覧の取得に成功したか。失敗しても何を出さない */
    public loaded: boolean = false;
    /** 取得した予約一覧 */
    public reserves: apid.EdcbControlReserveItem[] = [];
    /** 操作の実行中 (二重送信しない) */
    public busy: boolean = false;
    /** 削除の確認ダイアログ */
    public isDeleteOpen: boolean = false;
    /** 取得の世代番号。番組が変わると増やし、古い応答を捨てる */
    private generation: number = 0;

    /** 開いている番組に対応する EDCB 予約。無ければ null */
    get matched(): apid.EdcbControlReserveItem | null {
        return findEdcbControlReserve(this.reserves, this.programId);
    }

    /** 開いている番組が終了済みか */
    get isEnded(): boolean {
        return this.programEndAt <= Date.now();
    }

    public async mounted(): Promise<void> {
        await this.load();
    }

    /**
     * 番組が変わったら取り直す (古い応答を捨てるため世代番号を進める)
     */
    @Watch('programId')
    public onProgramChange(): void {
        void this.load();
    }

    /**
     * 制御用の一覧を取り、表示を決める。失敗しても loaded のままにせず何も出さない
     */
    private async load(): Promise<void> {
        const generation = ++this.generation;
        try {
            const reserves = (await this.apiModel.getControlReserves()).reserves;
            if (generation !== this.generation) return; // 番組が変わったあとの古い応答
            this.reserves = reserves;
            this.loaded = true;
        } catch (err) {
            if (generation !== this.generation) return;
            console.error(err);
            this.loaded = false;
            this.reserves = [];
        }
    }

    /**
     * EDCB に予約を追加する
     */
    public async onAdd(): Promise<void> {
        if (this.busy === true) return;
        this.busy = true;
        try {
            await this.apiModel.addControlReserve({ programId: this.programId });
            await this.load();
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: describeEdcbControlError(err).message });
        } finally {
            this.busy = false;
        }
    }

    /**
     * 予約済み予約の有効/無効を切替える
     */
    public async onToggleEnabled(): Promise<void> {
        const matched = this.matched;
        if (this.busy === true || matched === null) return;
        this.busy = true;
        try {
            await this.apiModel.chgControlReserve(matched.reserveId, { enabled: matched.enabled === false });
            await this.load();
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: describeEdcbControlError(err).message });
        } finally {
            this.busy = false;
        }
    }

    /**
     * 予約済み予約を削除する (確認ダイアログ経由)
     */
    public async onDelete(): Promise<void> {
        const matched = this.matched;
        if (this.busy === true || matched === null) return;
        this.busy = true;
        try {
            await this.apiModel.delControlReserve(matched.reserveId);
            this.isDeleteOpen = false;
            await this.load();
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: describeEdcbControlError(err).message });
        } finally {
            this.busy = false;
        }
    }
}

export default toNative(EdcbProgramControl);
</script>

<style lang="sass" scoped>
.edcb-program-control
    border-top: 1px solid rgba(128, 128, 128, 0.3)
    padding-top: 8px
    margin-top: 8px

.edcb-actions
    display: flex
    flex-wrap: wrap
    gap: 4px

    .v-btn
        text-transform: none
</style>
