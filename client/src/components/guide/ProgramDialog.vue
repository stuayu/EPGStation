<template>
    <div class="program-dialog">
        <v-dialog v-if="isRemove === false" v-model="dialogState.isOpen" :max-width="isExpanded ? 'min(860px, 94vw)' : 'min(500px, 94vw)'" :content-class="isExpanded ? 'epgs-program-overlay is-expanded' : 'epgs-program-overlay'" scrollable>
            <v-card v-if="dialogState.displayData !== null">
                <v-card-text class="pa-4" tabindex="0" aria-label="番組の内容と録画設定">
                    <div class="m-title"><AribText :text="dialogState.displayData.programName" /></div>
                    <div class="m-channel mb-1">{{ dialogState.displayData.channelName }}</div>
                    <v-chip v-if="isGGuideProgram" size="x-small" color="primary" variant="tonal" class="mb-1">Gガイド</v-chip>
                    <a v-if="thumbnail !== null" :href="thumbnail.page ?? undefined" target="_blank" rel="noopener noreferrer" class="m-thumb">
                        <img :src="thumbnail.image ?? ''" alt="番組公式サイトの画像" referrerpolicy="no-referrer" @error="thumbnail = null" />
                    </a>
                    <div class="m-time">{{ dialogState.displayData.time }}</div>
                    <div v-if="typeof dialogState.displayData.description !== 'undefined'" class="description my-2">
                        {{ dialogState.displayData.description }}
                    </div>
                    <div class="d-flex flex-wrap ga-2 my-2">
                        <v-btn v-if="hasProgramDetails" variant="outlined" color="primary" size="small" class="flex-grow-1" :aria-expanded="isExpanded"
                            :prepend-icon="isExpanded ? 'mdi-chevron-up' : 'mdi-chevron-down'" @click="isExpanded = !isExpanded">{{ isExpanded ? '詳細を閉じる' : '番組詳細' }}</v-btn>
                        <v-btn variant="text" size="small" append-icon="mdi-open-in-new" :href="bangumiUrl" target="_blank" rel="noopener noreferrer">番組表.Gガイド</v-btn>
                    </div>
                    <ProgramText v-if="isExpanded && typeof dialogState.displayData.extended !== 'undefined'" class="my-2" :text="dialogState.displayData.extended" />
                    <div v-if="isExpanded && gGuideDetail?.longDesc" class="description my-2">{{ gGuideDetail.longDesc }}</div>
                    <div v-if="isExpanded && gGuideDetail?.talents?.length" class="d-flex flex-wrap ga-1 my-2" aria-label="出演者">
                        <span v-for="(talent, index) in gGuideDetail.talents" :key="index" class="m-chip m-spec">{{ talent }}</span>
                    </div>
                    <div v-if="isExpanded && isGGuideProgram && isGGuideDetailLoading" class="text-caption sub-text my-2" role="status">Gガイドの補足情報を読み込み中</div>
                    <div v-else-if="isExpanded && isGGuideProgram && !gGuideDetail?.longDesc && !gGuideDetail?.talents?.length" class="text-caption sub-text my-2">補足情報はありません</div>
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
                    <div v-else-if="!isGGuideProgram && toruUnavailable === true" class="text-caption sub-text my-2">トル数は取得できていません</div>
                    <div class="d-flex flex-wrap ga-1 my-2">
                        <span v-for="genre in dialogState.displayData.genres" :key="genre" class="m-chip m-genre">{{ genre }}</span>
                    </div>
                    <div class="d-flex flex-wrap ga-1 my-2">
                        <span v-for="spec in [dialogState.displayData.videoType, dialogState.displayData.audioType, dialogState.displayData.audioSamplingRate].filter(v => !!v)" :key="spec" class="m-chip m-spec">{{ spec }}</span>
                        <span v-if="isGGuideProgram" class="m-chip m-spec">番組情報のみ・予約不可</span>
                        <span v-else class="m-chip m-spec">{{ dialogState.displayData.isFree === true ? '無料放送' : '有料放送' }}</span>
                    </div>
                </v-card-text>
                <v-divider></v-divider>
                <v-card-actions class="program-primary-actions">
                    <v-menu v-if="!isGGuideProgram" :close-on-content-click="false" location="top start" eager>
                        <template v-slot:activator="{ props }">
                            <v-btn v-bind="props" variant="tonal" prepend-icon="mdi-tune" :append-icon="activeReminder !== null ? 'mdi-bell-ring' : undefined">録画設定</v-btn>
                        </template>
                        <v-card class="pa-3" max-width="460">
                            <div class="d-flex align-center flex-wrap ga-2">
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
                                <span class="text-body-2">開始前に通知</span>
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
                            <div v-if="dialogState.reserve === null" class="overflow-x-hidden mt-2">
                                <div class="d-flex align-center justify-end">
                                    <v-checkbox class="mx-1 my-0 pr-2" label="元ファイル削除" density="compact" hide-details v-model="dialogSetting.tmp.isDeleteOriginalAfterEncode"></v-checkbox>
                                    <v-select :items="dialogState.getEncodeList()" v-model="dialogSetting.tmp.encode" class="encode-selector" density="compact" variant="outlined" hide-details></v-select>
                                </div>
                            </div>
                        </v-card>
                    </v-menu>
                    <!-- 閉じる -->
                    <v-btn color="blue-darken-1" variant="text" v-on:click="dialogState.isOpen = false">閉じる</v-btn>
                    <v-spacer></v-spacer>
                    <!-- 詳細予約 or 手動予約編集 or ルール編集 -->
                    <v-btn v-if="!isGGuideProgram && dialogState.reserve === null" color="blue-darken-1" variant="text" v-on:click="manualReserve">詳細予約</v-btn>
                    <v-btn v-else-if="!isGGuideProgram && typeof dialogState.reserve?.ruleId !== 'undefined'" color="blue-darken-1" variant="text" v-on:click="editRule">ルール</v-btn>
                    <v-btn v-else-if="!isGGuideProgram && dialogState.reserve !== null" color="blue-darken-1" variant="text" v-on:click="editManualReserve">編集</v-btn>
                    <v-btn v-if="!isGGuideProgram && isEnabledProgramSeriesMapping === true" color="blue-darken-1" variant="text" v-on:click="gotoSeries">シリーズ</v-btn>
                    <!-- 検索 -->
                    <v-btn color="blue-darken-1" variant="text" v-on:click="search">検索</v-btn>
                    <!-- 予約 or 削除 or 除外 or 除外解除 or 重複解除 -->
                    <v-btn v-if="!isGGuideProgram && dialogState.reserve === null" v-on:click="addReserve" color="primary" variant="flat">予約</v-btn>
                    <v-btn v-else-if="!isGGuideProgram && dialogState.reserve !== null && typeof dialogState.reserve.ruleId === 'undefined'" v-on:click="cancelReserve" color="blue-darken-1" variant="text">削除</v-btn>
                    <v-btn v-else-if="!isGGuideProgram && dialogState.reserve?.type === 'skip'" v-on:click="removeReserveSkip" color="blue-darken-1" variant="text">除外解除</v-btn>
                    <v-btn v-else-if="!isGGuideProgram && dialogState.reserve?.type === 'overlap'" v-on:click="removeReserveOverlap" color="blue-darken-1" variant="text">重複解除</v-btn>
                    <v-btn v-else-if="!isGGuideProgram && dialogState.reserve !== null" color="blue-darken-1" variant="text" v-on:click="cancelReserve">除外</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </div>
</template>

<script lang="ts">
import ProgramText from '@/components/guide/ProgramText.vue';
import AribText from '@/components/AribText.vue';
import IRepositoryModel from '@/model/api/IRepositoryModel';
import container from '@/model/ModelContainer';
import IScheduleApiModel from '@/model/api/schedule/IScheduleApiModel';
import IReminderApiModel, { ProgramReminder } from '@/model/api/reminder/IReminderApiModel';
import IGuideState from '@/model/state/guide/IGuideState';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import IGuideProgramDialogState from '@/model/state/guide/IGuideProgramDialogState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { IGuideProgramDialogSettingStorageModel } from '@/model/storage/guide/IGuideProgramDialogSettingStorageModel';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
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
import * as apid from '../../../../api';

interface ToruDetail {
    count: string;
    icon: string;
    levelLabel: string;
    groupLabel: string;
    base: string;
    ratio: string | null;
    stale: boolean;
}

@Component({ components: { AribText, ProgramText } })
class ProgramDialog extends Vue {
    public isExpanded = false;
    public thumbnail: { image: string | null; page: string | null } | null = null;
    public gGuideDetail: apid.GGuideProgramDetail | null = null;
    public isGGuideDetailLoading: boolean = false;
    private detailGeneration = 0;

    private async loadThumbnail(): Promise<void> {
        this.thumbnail = null;
        const program = this.dialogState.getProgram();
        if (program === null) return;
        try {
            const result = await container
                .get<IRepositoryModel>('IRepositoryModel')
                .get('/program-thumbnail', { params: { name: program.name, startAt: program.startAt } });
            // 取得中に別の番組へ切り替えた結果は捨てる
            if (this.dialogState.getProgram()?.id === program.id && result.data.image !== null) {
                this.thumbnail = result.data;
            }
        } catch (err) {
            console.warn(err);
        }
    }

    get bangumiUrl(): string {
        const detail = this.gGuideDetail;
        // 公開ページの ID は数値の eid と異なる。提供されないときは従来の検索を維持する。
        if (this.isGGuideProgram && detail?.ebisId && /^[a-zA-Z0-9_-]+$/.test(detail.ebisId)) {
            const params = new URLSearchParams({ gcn: detail.gcn, eid: detail.eid });
            return `https://bangumi.org/tv_events/${detail.ebisId}?${params}`;
        }
        const name = this.dialogState.displayData?.programName ?? '';
        return `https://bangumi.org/search/?q=${encodeURIComponent(StrUtil.createSearchKeyword(name))}`;
    }

    get isGGuideProgram(): boolean {
        return this.dialogState.getProgram()?.source === 'gguide';
    }

    get hasProgramDetails(): boolean {
        return typeof this.dialogState.displayData?.extended !== 'undefined' || this.isGGuideProgram;
    }

    private async loadGGuideDetail(programId: number): Promise<void> {
        const generation = ++this.detailGeneration;
        this.gGuideDetail = null;
        this.isGGuideDetailLoading = true;
        try {
            const detail = (await this.scheduleApi.getSchedule(programId, false)).gGuide;
            if (this.dialogState.isOpen && this.dialogState.getProgramId() === programId && generation === this.detailGeneration) {
                this.gGuideDetail = detail ?? null;
            }
        } catch (error) {
            console.warn('Gガイド番組詳細の取得に失敗しました', error);
        } finally {
            if (generation === this.detailGeneration) this.isGGuideDetailLoading = false;
        }
    }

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
    public activeReminder: ProgramReminder | null = null;
    public isReminderLoading: boolean = false;
    public reminderMinutesBefore: number = 5;
    public reminderMinuteOptions: number[] = [1, 3, 5, 10, 15, 30];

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
     * 簡易手動予約
     */
    public async addReserve(): Promise<void> {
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
            this.detailGeneration++;
            // close
            this.dialogSetting.save();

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
            this.gGuideDetail = null;
            this.isGGuideDetailLoading = false;
            this.activeReminder = null;
            this.reminderMinutesBefore = 5;
            // 別の番組を開いたら詳細は閉じた状態に戻す
            this.isExpanded = false;
            void this.loadThumbnail();
            if (program !== null) {
                if (program.source === 'gguide') {
                    void this.loadGGuideDetail(program.id);
                    return;
                }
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

.m-thumb
    display: block
    margin: 4px 0 8px
    img
        display: block
        max-width: 100%
        max-height: 260px
        border-radius: 6px
.m-channel
    color: rgb(var(--v-theme-primary))
    font-weight: 500
.m-title
    font-size: 1.1rem
    font-weight: 700
    line-height: 1.5
    margin-bottom: 4px
.m-time
    font-size: .85rem
    font-weight: 700
    opacity: .7
    margin-bottom: 8px
.m-chip
    display: inline-block
    padding: 1px 8px
    border-radius: 4px
    font-size: .75rem
    font-weight: 700
    border: 1px solid transparent
.m-genre
    color: rgb(var(--v-theme-on-surface))
    background: rgba(var(--v-theme-primary), .28)
.m-spec
    border-color: rgba(var(--v-theme-primary), .8)
    color: rgb(var(--v-theme-primary))
.toru-detail
    padding: 8px 10px
    border-radius: 6px
    border: 1px solid rgba(var(--v-theme-on-surface), .16)
.encode-selector
    max-width: 120px
</style>

<style lang="sass">
.v-card__text
    .description
        white-space: pre-wrap

.v-overlay__content.epgs-program-overlay.is-expanded
    width: min(860px, calc(100% - 16px - env(safe-area-inset-left) - env(safe-area-inset-right)))
    max-width: 860px
</style>
