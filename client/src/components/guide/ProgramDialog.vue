<template>
    <div class="program-dialog">
        <v-dialog v-if="isRemove === false" v-model="dialogState.isOpen" max-width="500" content-class="epgs-program-overlay" scrollable>
            <v-card v-if="dialogState.displayData !== null" class="epgs-program-card">
                <v-card-text class="epgs-program-body pa-4" tabindex="0" aria-label="番組の内容と録画設定">
                    <div class="text-subtitle-1 font-weight-black mb-1">{{ dialogState.displayData.programName }}</div>
                    <div class="sub-text">{{ dialogState.displayData.channelName }}</div>
                    <div class="sub-text">{{ dialogState.displayData.time }}</div>
                    <div class="genres sub-text my-1">
                        <div v-for="genre in dialogState.displayData.genres" v-bind:key="genre">{{ genre }}</div>
                    </div>
                    <div v-if="typeof dialogState.displayData.description !== 'undefined'" class="description my-2">
                        {{ dialogState.displayData.description }}
                    </div>
                    <div v-if="typeof dialogState.displayData.extended !== 'undefined'" class="extended my-2" id="program-extended">
                        {{ dialogState.displayData.extended }}
                    </div>
                    <!-- トル数 (取得できた番組だけ。未取得は「取得できていません」、0 トルは 0 と出す) -->
                    <div v-if="toruDetail !== null" class="toru-detail my-2" id="program-toru">
                        <div class="text-body-2 font-weight-bold">
                            <i :class="['mdi', toruDetail.icon, 'toru-detail-icon']" aria-hidden="true"></i>
                            トル数 {{ toruDetail.count }}
                            <span v-if="toruDetail.levelLabel !== ''">（{{ toruDetail.levelLabel }}）</span>
                        </div>
                        <div class="text-caption sub-text">
                            {{ toruDetail.groupLabel }}・基準値 {{ toruDetail.base }}<span v-if="toruDetail.ratio !== null">・{{ toruDetail.ratio }}</span>
                            <span v-if="toruDetail.stale === true">・古い可能性があります</span>
                        </div>
                        <div class="text-caption sub-text">トル数は人気の目安です。実況の勢いや視聴者数とは別の値です。</div>
                    </div>
                    <div v-else-if="toruUnavailable === true" class="text-caption sub-text my-2">トル数は取得できていません</div>
                    <div class="typs sub-text my-1">
                        <div v-if="typeof dialogState.displayData.videoType !== 'undefined'">
                            {{ dialogState.displayData.videoType }}
                        </div>
                        <div v-if="typeof dialogState.displayData.audioType !== 'undefined'">
                            {{ dialogState.displayData.audioType }}
                        </div>
                        <div v-if="typeof dialogState.displayData.audioSamplingRate !== 'undefined'">
                            {{ dialogState.displayData.audioSamplingRate }}
                        </div>
                    </div>
                    <div class="sub-text">{{ dialogState.displayData.isFree === true ? '無料放送' : '有料放送' }}</div>
                    <v-divider class="my-2"></v-divider>
                    <div class="program-secondary-options">
                    <div class="d-flex align-center flex-wrap ga-2 px-2">
                        <v-btn
                            :icon="true"
                            :color="activeReminder !== null ? 'primary' : undefined"
                            :title="activeReminder !== null ? '番組通知を解除' : '番組開始前に通知'"
                            :aria-label="activeReminder !== null ? '番組通知を解除' : '番組開始前に通知'"
                            :loading="isReminderLoading"
                            variant="text"
                            @click="toggleReminder"
                        >
                            <v-icon>{{ activeReminder !== null ? 'mdi-bell-ring' : 'mdi-bell-outline' }}</v-icon>
                        </v-btn>
                        <span class="text-body-2">番組開始前に通知</span>
                        <v-select
                            v-if="activeReminder !== null"
                            v-model="reminderMinutesBefore"
                            :items="reminderMinuteOptions"
                            label="何分前"
                            density="compact"
                            hide-details
                            class="reminder-minutes"
                            @update:model-value="updateReminderMinutes"
                        ></v-select>
                    </div>
                    <div v-if="dialogState.reserve === null" class="overflow-x-hidden">
                        <div class="program-encode-options">
                            <v-checkbox class="mx-1 my-0 pr-2" label="元ファイル削除" v-model="dialogSetting.tmp.isDeleteOriginalAfterEncode"></v-checkbox>
                            <v-select :items="dialogState.getEncodeList()" v-model="dialogSetting.tmp.encode" class="encode-selector"></v-select>
                        </div>
                    </div>
                    <!-- 録画先の選択 (予約するのは未予約のときだけ)。EDCB の操作が許可されているときだけ出す -->
                    <div v-if="edcbAllowControl === true && dialogState.reserve === null" class="recorder-select">
                        <span class="text-caption text-medium-emphasis mr-2">録画先</span>
                        <v-btn-toggle v-model="recorder" mandatory density="compact" variant="outlined" divided aria-label="録画先">
                            <v-btn value="epgstation" size="small" aria-label="録画先 EPGStation">EPGStation</v-btn>
                            <v-btn value="edcb" size="small" aria-label="録画先 EDCB">EDCB</v-btn>
                        </v-btn-toggle>
                    </div>
                    <!-- EDCB (別の録画ソフト) での予約の操作。allowControl のときだけ出す -->
                    <EdcbProgramControl
                        v-if="edcbAllowControl === true"
                        :key="dialogState.getProgramId() ?? -1"
                        :program-id="dialogState.getProgramId() ?? -1"
                        :program-end-at="dialogState.getProgram()?.endAt ?? 0"
                        v-on:matched-change="isEdcbReserved = $event"
                    ></EdcbProgramControl>
                    </div>
                </v-card-text>
                <v-divider></v-divider>
                <v-card-actions class="program-primary-actions">
                    <!-- 閉じる -->
                    <v-btn color="blue-darken-1" variant="text" v-on:click="dialogState.isOpen = false">閉じる</v-btn>
                    <!-- 詳細予約 or 手動予約編集 or ルール編集 -->
                    <v-btn v-if="dialogState.reserve === null" color="blue-darken-1" variant="text" v-on:click="manualReserve">詳細</v-btn>
                    <v-btn v-else-if="typeof dialogState.reserve.ruleId !== 'undefined'" color="blue-darken-1" variant="text" v-on:click="editRule">ルール</v-btn>
                    <v-btn v-else color="blue-darken-1" variant="text" v-on:click="editManualReserve">編集</v-btn>
                    <v-btn v-if="isEnabledProgramSeriesMapping === true" color="blue-darken-1" variant="text" v-on:click="gotoSeries">シリーズ</v-btn>
                    <!-- 検索 -->
                    <v-btn color="blue-darken-1" variant="text" v-on:click="search">検索</v-btn>
                    <!-- 予約 or 削除 or 除外 or 除外解除 or 重複解除 -->
                    <!-- EPGStation の予約を EDCB へ引き継ぐ (EDCB の操作が許可されている手動予約だけ) -->
                    <v-btn
                        v-if="canTakeoverToEdcb === true"
                        v-on:click="openTakeover"
                        color="blue-darken-1"
                        variant="text"
                        aria-label="EDCB へ引き継ぐ"
                        data-testid="takeover-to-edcb"
                    >
                        EDCB へ引き継ぐ
                    </v-btn>
                    <v-btn v-if="dialogState.reserve === null" v-on:click="addReserve" color="blue-darken-1" variant="text" :disabled="isEdcbAdding === true || (recorder === 'edcb' && isEdcbReserved === true)">{{
                        edcbAllowControl !== true ? '予約' : recorder === 'edcb' ? 'EDCB で予約' : 'EPGStation で予約'
                    }}</v-btn>
                    <v-btn v-else-if="typeof dialogState.reserve.ruleId === 'undefined'" v-on:click="cancelReserve" color="blue-darken-1" variant="text">削除</v-btn>
                    <v-btn v-else-if="dialogState.reserve.type === 'skip'" v-on:click="removeReserveSkip" color="blue-darken-1" variant="text">除外解除</v-btn>
                    <v-btn v-else-if="dialogState.reserve.type === 'overlap'" v-on:click="removeReserveOverlap" color="blue-darken-1" variant="text">重複解除</v-btn>
                    <v-btn v-else color="blue-darken-1" variant="text" v-on:click="cancelReserve">除外</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>

        <!-- EPGStation の予約を EDCB へ引き継ぐ確認 (結果もここに出す) -->
        <v-dialog v-model="isTakeoverOpen" max-width="480">
            <v-card data-testid="takeover-dialog">
                <v-card-title class="text-subtitle-1">EDCB へ引き継ぐ</v-card-title>
                <v-card-text>
                    <div v-if="takeoverOutcome === null">
                        <div class="text-body-2 mb-2">{{ dialogState.displayData?.programName }}</div>
                        <div class="text-body-2 text-medium-emphasis">
                            この番組を EDCB の予約として追加し、EPGStation 側の予約は取り消します。EDCB に追加できなければ、EPGStation の予約はそのままです。
                        </div>
                    </div>
                    <v-alert v-else :type="takeoverOutcome.severity" density="compact" variant="tonal" role="status">{{ takeoverOutcome.message }}</v-alert>
                </v-card-text>
                <v-card-actions>
                    <v-spacer></v-spacer>
                    <v-btn variant="text" :disabled="isTakeoverBusy === true" v-on:click="closeTakeover">{{ takeoverOutcome === null ? 'キャンセル' : '閉じる' }}</v-btn>
                    <v-btn v-if="takeoverOutcome === null" color="primary" variant="text" :loading="isTakeoverBusy === true" :disabled="isTakeoverBusy === true" v-on:click="doTakeover">
                        引き継ぐ
                    </v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </div>
</template>

<script lang="ts">
import EdcbProgramControl from '@/components/edcb/EdcbProgramControl.vue';
import container from '@/model/ModelContainer';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import IScheduleApiModel from '@/model/api/schedule/IScheduleApiModel';
import IReminderApiModel, { ProgramReminder } from '@/model/api/reminder/IReminderApiModel';
import IGuideState from '@/model/state/guide/IGuideState';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import IGuideProgramDialogState from '@/model/state/guide/IGuideProgramDialogState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { IGuideProgramDialogSettingStorageModel } from '@/model/storage/guide/IGuideProgramDialogSettingStorageModel';
import { DefaultRecorder, ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import { describeEdcbControlError, describeEdcbTakeoverResult, EdcbOperationOutcomeView } from '@/util/EdcbViewUtil';
import { isFeatureEnabled } from '@/util/FeatureFlags';
import IToruState from '@/model/state/toru/IToruState';
import {
    formatToruCount,
    formatToruRatio,
    getToruGroupLabel,
    getToruLevelIcon,
    getToruLevelLabel,
    isToruAvailable,
} from '@/util/ToruDisplayUtil.mjs';
import StrUtil from '@/util/StrUtil';
import Util from '@/util/Util';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';

interface ToruDetail {
    count: string;
    icon: string;
    levelLabel: string;
    groupLabel: string;
    base: string;
    ratio: string | null;
    stale: boolean;
}

@Component({
    components: {
        EdcbProgramControl,
    },
})
class ProgramDialog extends Vue {
    public dialogState: IGuideProgramDialogState = container.get<IGuideProgramDialogState>('IGuideProgramDialogState');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    public dialogSetting = container.get<IGuideProgramDialogSettingStorageModel>('IGuideProgramDialogSettingStorageModel');
    public isRemove: boolean = false;

    private snackbarState = container.get<ISnackbarState>('ISnackbarState');
    private scheduleApi = container.get<IScheduleApiModel>('IScheduleApiModel');
    private reminderApi: IReminderApiModel = container.get<IReminderApiModel>('IReminderApiModel');
    private guideState: IGuideState = container.get<IGuideState>('IGuideState');
    private serverConfigModel: IServerConfigModel = container.get<IServerConfigModel>('IServerConfigModel');
    private toruState: IToruState = container.get<IToruState>('IToruState');
    private edcbApi: IEdcbApiModel = container.get<IEdcbApiModel>('IEdcbApiModel');
    public activeReminder: ProgramReminder | null = null;
    public isReminderLoading: boolean = false;
    public reminderMinutesBefore: number = 5;
    public reminderMinuteOptions: number[] = [1, 3, 5, 10, 15, 30];
    /** EDCB の予約の操作を許可するか (GET /api/edcb/status の allowControl)。取得失敗や false では出さない */
    public edcbAllowControl: boolean = false;
    /** 予約する録画先 (開くたびに設定の既定値から始める。EDCB が使えないときは常に epgstation) */
    public recorder: DefaultRecorder = 'epgstation';
    /** EDCB への予約追加の実行中 (二重送信しない) */
    public isEdcbAdding: boolean = false;
    /** 開いている番組が EDCB で予約済みか (EdcbProgramControl から受け取る。済みなら EDCB への予約ボタンを無効にする) */
    public isEdcbReserved: boolean = false;
    /** EPGStation の予約を EDCB へ引き継ぐ確認ダイアログ */
    public isTakeoverOpen: boolean = false;
    public isTakeoverBusy: boolean = false;
    public takeoverOutcome: EdcbOperationOutcomeView | null = null;

    /** この予約を EDCB へ引き継げるか (EDCB の操作が許可されていて、ルールではない手動予約) */
    get canTakeoverToEdcb(): boolean {
        const reserve = this.dialogState.reserve;

        return this.edcbAllowControl === true && reserve !== null && typeof reserve.ruleId === 'undefined' && reserve.type === 'reserve';
    }

    public openTakeover(): void {
        this.takeoverOutcome = null;
        this.isTakeoverOpen = true;
    }

    public closeTakeover(): void {
        if (this.isTakeoverBusy === true) return;
        this.isTakeoverOpen = false;
        // 引き継ぎが済んだ (EPGStation の予約を取り消した) あとは、番組の詳細も閉じる
        if (this.takeoverOutcome?.success === true) {
            this.dialogState.isOpen = false;
        }
    }

    /**
     * EPGStation の予約を EDCB へ引き継ぐ。結果 (完了・元のまま・巻き戻し・二重録画の恐れ) を文で出し、完了したら番組表の予約を更新する
     */
    public async doTakeover(): Promise<void> {
        const reserve = this.dialogState.reserve;
        if (this.isTakeoverBusy === true || reserve === null) return;
        this.isTakeoverBusy = true;
        try {
            const result = await this.edcbApi.takeoverControlReserve({ direction: 'toEdcb', reserveId: reserve.reserveId });
            this.takeoverOutcome = describeEdcbTakeoverResult(result, 'toEdcb');
            if (result.takenOver === true || result.failure === 'DuplicateRisk') {
                this.guideState.updateReserves();
            }
        } catch (err) {
            console.error(err);
            this.takeoverOutcome = { success: false, severity: 'warning', message: describeEdcbControlError(err).message };
        } finally {
            this.isTakeoverBusy = false;
        }
    }

    /**
     * 開いている番組のトル数表示情報。取得できていなければ null
     */
    public get toruDetail(): ToruDetail | null {
        const programId = this.dialogState.getProgramId();
        if (programId === null) return null;
        const item = this.toruState.getCount(programId);
        if (item === undefined || isToruAvailable(item) === false) return null;
        return {
            count: formatToruCount(item.count),
            icon: getToruLevelIcon(item.popularityLevel),
            levelLabel: getToruLevelLabel(item.popularityLevel),
            groupLabel: getToruGroupLabel(item.groupId),
            base: item.highlightBase === null ? '未算出' : formatToruCount(item.highlightBase),
            ratio: formatToruRatio(item.ratio),
            stale: this.toruState.isStale(programId),
        };
    }

    /**
     * 開いている番組がトル数未取得か (取得は試みたが得られていない)
     */
    public get toruUnavailable(): boolean {
        const programId = this.dialogState.getProgramId();
        return programId !== null && this.toruDetail === null;
    }

    /**
     * 番組 ⇔ シリーズ連携機能が有効か (featureFlags.programSeriesMapping)
     */
    public get isEnabledProgramSeriesMapping(): boolean {
        return isFeatureEnabled(this.serverConfigModel.getConfig(), 'programSeriesMapping');
    }

    /**
     * 手動予約
     */
    public async manualReserve(): Promise<void> {
        const program = this.dialogState.getProgram();
        if (program === null) {
            return;
        }

        this.dialogState.isOpen = false;
        await Util.sleep(300);

        await Util.move(this.$router, {
            path: '/reserves/manual',
            query: {
                programId: program.id.toString(10),
            },
        });
    }

    /**
     * 手動予約編集
     */
    public async editManualReserve(): Promise<void> {
        if (this.dialogState.reserve === null) {
            return;
        }

        const reserveId = this.dialogState.reserve.reserveId;

        this.dialogState.isOpen = false;
        await Util.sleep(300);

        await Util.move(this.$router, {
            path: '/reserves/manual',
            query: {
                reserveId: reserveId.toString(10),
            },
        });
    }

    /**
     * ルール編集
     */
    public async editRule(): Promise<void> {
        if (this.dialogState.reserve === null || typeof this.dialogState.reserve.ruleId === 'undefined') {
            return;
        }

        const ruleId = this.dialogState.reserve.ruleId;

        this.dialogState.isOpen = false;
        await Util.sleep(300);

        await Util.move(this.$router, {
            path: '/search',
            query: {
                rule: ruleId.toString(10),
            },
        });
    }

    public async gotoSeries(): Promise<void> {
        const program = this.dialogState.getProgram();
        if (program === null) return;
        try {
            const mapping = await this.scheduleApi.getProgramSeries(program.id);
            if (mapping !== null) {
                this.dialogState.isOpen = false;
                await Util.move(this.$router, { path: `/series/${mapping.seriesId}` });
            } else this.snackbarState.open({ color: 'error', text: 'シリーズを特定できませんでした' });
        } catch (err) {
            this.snackbarState.open({ color: 'error', text: 'シリーズ取得に失敗' });
        }
    }

    /**
     * 検索
     */
    public async search(): Promise<void> {
        this.dialogState.isOpen = false;
        await Util.sleep(300);

        // 検索用 query 生成
        const query: { [key: string]: string } = {};
        const program = this.dialogState.getProgram();
        if (program === null) {
            return;
        }

        const settingValue = this.setting.getSavedValue();

        query.keyword = StrUtil.createSearchKeyword(program.name);
        if (settingValue.isIncludeChannelIdWhenSearching === true) {
            query.channelId = program.channelId.toString(10);
        }

        if (settingValue.isIncludeGenreWhenSearching === true) {
            if (typeof program.genre1 !== 'undefined') {
                query.genre = program.genre1.toString(10);
                if (typeof program.subGenre1 !== 'undefined') {
                    query.subGenre = program.subGenre1.toString(10);
                }
            } else if (typeof program.genre2 !== 'undefined') {
                query.genre = program.genre2.toString(10);
                if (typeof program.subGenre2 !== 'undefined') {
                    query.subGenre = program.subGenre2.toString(10);
                }
            } else if (typeof program.genre3 !== 'undefined') {
                query.genre = program.genre3.toString(10);
                if (typeof program.subGenre3 !== 'undefined') {
                    query.subGenre = program.subGenre3.toString(10);
                }
            }
        }

        await Util.move(this.$router, {
            path: '/search',
            query: query,
        });
    }

    /**
     * EDCB の予約として追加する (録画先が EDCB のとき)。失敗は理由つきで出し、ダイアログは開いたままにする
     */
    private async addEdcbReserve(): Promise<void> {
        const programId = this.dialogState.getProgramId();
        if (programId === null || this.isEdcbAdding === true) {
            return;
        }
        const name = this.dialogState.displayData?.programName ?? '';
        this.isEdcbAdding = true;
        try {
            await this.edcbApi.addControlReserve({ programId });
            this.snackbarState.open({ text: `${name} EDCB で予約` });
            this.dialogState.isOpen = false;
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: describeEdcbControlError(err).message });
        } finally {
            this.isEdcbAdding = false;
        }
    }

    /**
     * 簡易手動予約
     */
    public async addReserve(): Promise<void> {
        if (this.edcbAllowControl === true && this.recorder === 'edcb') {
            await this.addEdcbReserve();
            return;
        }
        try {
            await this.dialogState.addReserve();
            if (this.dialogState.displayData !== null) {
                this.snackbarState.open({
                    text: `${this.dialogState.displayData.programName} 予約`,
                });
            }
        } catch (err) {
            if (this.dialogState.displayData !== null) {
                this.snackbarState.open({
                    color: 'error',
                    text: `${this.dialogState.displayData.programName} 予約失敗`,
                });
            }
        }
        this.dialogState.isOpen = false;
    }

    /**
     * 予約キャンセル
     */
    public async cancelReserve(): Promise<void> {
        try {
            await this.dialogState.cancelReserve();
            if (this.dialogState.displayData !== null) {
                this.snackbarState.open({
                    text: `${this.dialogState.displayData.programName} キャンセル`,
                });
            }
        } catch (err) {
            if (this.dialogState.displayData !== null) {
                this.snackbarState.open({
                    color: 'error',
                    text: `${this.dialogState.displayData.programName} キャンセル失敗`,
                });
            }
        }
        this.dialogState.isOpen = false;
    }

    /**
     * 予約の除外状態解除
     */
    public async removeReserveSkip(): Promise<void> {
        try {
            await this.dialogState.removeReserveSkip();
            if (this.dialogState.displayData !== null) {
                this.snackbarState.open({
                    text: `${this.dialogState.displayData.programName} 除外解除`,
                });
            }
        } catch (err) {
            if (this.dialogState.displayData !== null) {
                this.snackbarState.open({
                    color: 'error',
                    text: `${this.dialogState.displayData.programName} 除外解除失敗`,
                });
            }
        }
        this.dialogState.isOpen = false;
    }

    /**
     * 予約の重複状態解除
     */
    public async removeReserveOverlap(): Promise<void> {
        try {
            if (this.dialogState.displayData !== null) {
                await this.dialogState.removeReserveOverlap();
                this.snackbarState.open({
                    text: `${this.dialogState.displayData.programName} 重複解除`,
                });
            }
        } catch (err) {
            if (this.dialogState.displayData !== null) {
                this.snackbarState.open({
                    color: 'error',
                    text: `${this.dialogState.displayData.programName} 重複解除失敗`,
                });
            }
        }
        this.dialogState.isOpen = false;
    }

    public async toggleReminder(): Promise<void> {
        const program = this.dialogState.getProgram();
        if (program === null || this.isReminderLoading === true) return;
        this.isReminderLoading = true;
        try {
            if (this.activeReminder === null) {
                this.activeReminder = await this.reminderApi.add(program.id, this.reminderMinutesBefore);
                this.reminderMinutesBefore = this.activeReminder.minutesBefore;
                this.snackbarState.open({ text: `${program.name} の開始前通知を設定しました` });
            } else {
                await this.reminderApi.remove(this.activeReminder.id);
                this.activeReminder = null;
                this.snackbarState.open({ text: `${program.name} の開始前通知を解除しました` });
            }
            this.guideState.setReminderProgramIds((await this.reminderApi.getAll()).map(reminder => reminder.programId));
        } catch (err) {
            this.snackbarState.open({ color: 'error', text: '番組通知の更新に失敗しました' });
            console.error(err);
        } finally {
            this.isReminderLoading = false;
        }
    }

    public async updateReminderMinutes(minutesBefore: number): Promise<void> {
        const program = this.dialogState.getProgram();
        if (program === null || this.activeReminder === null || minutesBefore === this.activeReminder.minutesBefore) return;
        this.isReminderLoading = true;
        try {
            await this.reminderApi.remove(this.activeReminder.id);
            this.activeReminder = await this.reminderApi.add(program.id, minutesBefore);
            this.guideState.setReminderProgramIds((await this.reminderApi.getAll()).map(reminder => reminder.programId));
            this.snackbarState.open({ text: '通知時刻を更新しました' });
        } catch (err) {
            this.snackbarState.open({ color: 'error', text: '通知時刻の更新に失敗しました' });
            console.error(err);
            this.activeReminder = await this.reminderApi.getByProgramId(program.id).catch(() => null);
        } finally {
            this.isReminderLoading = false;
        }
    }

    /**
     * 開いた番組のトル数を取得する (取得済みなら再取得しない)。失敗しても番組詳細は表示を続ける
     * @param programId: apid.ProgramId
     */
    private async loadToru(programId: number): Promise<void> {
        try {
            await this.toruState.fetchStatus();
            await this.toruState.fetchCounts([programId]);
        } catch (err) {
            console.error(err);
        }
    }

    /**
     * EDCB の予約の操作を許可するかを取る。失敗してもダイアログの既存機能を壊さず、出さない (安全側)
     */
    private async loadEdcbAllowControl(): Promise<void> {
        try {
            const status = await this.edcbApi.getStatus();
            this.edcbAllowControl = status.allowControl === true;
            // 録画先の初期値は設定の既定値 (EDCB が使えないときは EPGStation)
            this.recorder = this.edcbAllowControl === true && this.setting.getSavedValue().defaultRecorder === 'edcb' ? 'edcb' : 'epgstation';
        } catch (err) {
            console.error(err);
            this.edcbAllowControl = false;
        }
    }

    /**
     * dialog の表示状態が変更されたときに呼ばれる
     */
    @Watch('dialogState.isOpen', { immediate: true })
    public onChangeState(newState: boolean, oldState: boolean): void {
        /**
         * dialog を一度開くと v-aplication 直下に要素が追加され、
         * android 使用時に番組表のスクロールが正常にできなくなる
         * そのため一時的に isRemove を true にして要素を削除し、再度描画させている
         */
        if (newState === false && oldState === true) {
            // close
            this.dialogSetting.save();
            this.edcbAllowControl = false;

            this.$nextTick(async () => {
                await Util.sleep(100);
                this.isRemove = true;
                this.$nextTick(() => {
                    this.isRemove = false;
                    this.dialogState.close();
                });
            });
        } else if (newState === true && oldState === false) {
            const program = this.dialogState.getProgram();
            this.activeReminder = null;
            this.reminderMinutesBefore = 5;
            this.edcbAllowControl = false;
            this.recorder = 'epgstation';
            this.isEdcbReserved = false;
            void this.loadEdcbAllowControl();
            if (program !== null) {
                void this.loadToru(program.id);
                void this.reminderApi
                    .getByProgramId(program.id)
                    .then(reminder => {
                        this.activeReminder = reminder;
                        this.reminderMinutesBefore = reminder?.minutesBefore ?? 5;
                    })
                    .catch(err => {
                        this.snackbarState.open({ color: 'error', text: '番組通知状態の取得に失敗しました' });
                        console.error(err);
                    });
            }
            // open
            // extended の URL のリンクを貼る
            this.$nextTick(() => {
                const extended = document.getElementById('program-extended');
                if (extended !== null) {
                    let str = extended.innerHTML;
                    str = str.replace(/(http:\/\/[\x21-\x7e]+)/gi, "<a href='$1' target='_blank'>$1</a>");
                    str = str.replace(/(https:\/\/[\x21-\x7e]+)/gi, "<a href='$1' target='_blank'>$1</a>");
                    extended.innerHTML = str;
                }
            });
        }
    }

    /**
     * ページ移動時
     */
    @Watch('$route', { immediate: true, deep: true })
    public onUrlChange(): void {
        // ページ移動時にダイアログが開いていたら閉じる
        if (this.dialogState.isOpen === true) {
            this.dialogState.close();
        }
    }
}

export default toNative(ProgramDialog);
</script>

<style lang="sass" scoped>
.epgs-program-card
    min-height: 0
    max-height: calc(100vh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom))
    max-height: calc(100dvh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom))
    overflow: hidden

.epgs-program-body
    min-height: 0
    overflow-y: auto
    overflow-wrap: anywhere
    overscroll-behavior: contain

.program-primary-actions
    flex: 0 0 auto
    flex-wrap: wrap
    justify-content: flex-end
    gap: 2px
    padding: 4px 8px

    :deep(.v-btn)
        min-width: 44px
        min-height: 44px
        margin-inline-start: 0
        padding-inline: 8px

.program-encode-options
    display: flex
    flex-wrap: wrap
    align-items: center
    justify-content: flex-end

.recorder-select
    display: flex
    align-items: center
    margin-top: 8px
    flex-wrap: wrap

.v-theme--light.v-card
    .v-card__text
        color: rgba(0, 0, 0, 0.87)
    .sub-text
        color: rgba(0, 0, 0, 0.54)
.v-theme--dark.v-card
    .v-card__text
        color: white

    .sub-text
        color: rgba(255, 255, 255, 0.7)

.encode-selector
    max-width: 120px
</style>

<style lang="sass">
.v-overlay__content.epgs-program-overlay
    width: min(500px, calc(100% - 16px - env(safe-area-inset-left) - env(safe-area-inset-right)))
    max-height: calc(100vh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom))
    max-height: calc(100dvh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom))
    margin: 0
</style>

<style lang="sass">
.v-card__text
    .description, .extended
        white-space: pre-wrap
</style>

<style lang="sass">
.encode-action
    .v-input__control
        .v-input__slot
            margin: 0 !important
        .v-messages
            display: none
</style>
