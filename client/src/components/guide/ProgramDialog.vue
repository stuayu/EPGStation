<template>
    <div class="program-dialog">
        <v-dialog v-if="isRemove === false" v-model="dialogState.isOpen" :max-width="isExpanded ? 860 : 500" :content-class="isExpanded ? 'epgs-program-overlay is-expanded' : 'epgs-program-overlay'" scrollable>
            <v-card v-if="dialogState.displayData !== null" class="epgs-program-card">
                <v-card-text class="epgs-program-body pa-4" tabindex="0" aria-label="番組の内容と録画設定">
                    <div class="text-subtitle-1 font-weight-black mb-1"><AribText :text="dialogState.displayData.programName" /></div>
                    <!-- 局の行: 候補が 2 つ以上あるときだけ局の切り替えにする (同時放送などの別の局の放送を選べる) -->
                    <div v-if="alternatives.length < 2" class="sub-text d-flex align-center ga-2">
                        <img v-if="headerLogoSrc !== null" :src="headerLogoSrc" class="channel-logo" alt="" @error="markLogoFailed(headerChannelId)" />
                        <span>{{ dialogState.displayData.channelName }}</span>
                    </div>
                    <div v-else class="alternative-list my-1" role="group" aria-label="放送局の切り替え">
                        <section v-for="group in alternativeGroups" :key="group.key" class="alternative-group">
                            <div class="text-caption font-weight-bold sub-text">{{ group.title }}</div>
                            <button
                                v-for="alternative in visibleAlternatives(group)"
                                :key="alternative.program.id"
                                type="button"
                                class="alternative-item"
                                :class="{ 'is-selected': isSelectedAlternative(alternative) }"
                                :aria-pressed="isSelectedAlternative(alternative) ? 'true' : 'false'"
                                :aria-label="`${alternativeChannelName(alternative)} ${alternativeTimeText(alternative)} ${alternative.evidence ?? ''}`"
                                @click="selectAlternative(alternative)"
                            >
                                <img
                                    v-if="logoSrcOf(alternative.channel) !== null"
                                    :src="logoSrcOf(alternative.channel) ?? undefined"
                                    class="channel-logo"
                                    alt=""
                                    @error="markLogoFailed(alternative.channel?.id)"
                                />
                                <span class="alternative-text">
                                    <span class="text-body-2">{{ alternativeChannelName(alternative) }}</span>
                                    <span class="text-caption sub-text">{{ alternativeTimeText(alternative) }}</span>
                                    <span v-if="alternative.relation === 'delayed'" class="text-caption alternative-evidence">
                                        {{ alternative.certainty === 'certain' ? '確実' : '候補' }}・{{ alternative.evidence }}
                                    </span>
                                </span>
                                <span v-if="alternativeReserveText(alternative) !== ''" class="text-caption alternative-reserve">{{ alternativeReserveText(alternative) }}</span>
                            </button>
                            <v-btn v-if="isCollapsibleGroup(group)" variant="text" size="small" block :aria-expanded="isGroupExpanded(group.key)"
                                :prepend-icon="isGroupExpanded(group.key) ? 'mdi-chevron-up' : 'mdi-chevron-down'" @click="toggleGroup(group.key)">
                                {{ isGroupExpanded(group.key) ? '局の一覧を閉じる' : `ほか ${group.items.length - visibleAlternatives(group).length} 局を表示` }}
                            </v-btn>
                        </section>
                    </div>
                    <v-chip v-if="isGGuideProgram" size="x-small" color="primary" variant="tonal" class="mb-1">Gガイド</v-chip>
                    <a v-if="thumbnail !== null" :href="thumbnail.page ?? undefined" target="_blank" rel="noopener noreferrer" class="m-thumb">
                        <img :src="thumbnail.image ?? ''" alt="番組公式サイトの画像" referrerpolicy="no-referrer" @error="thumbnail = null" />
                    </a>
                    <div class="sub-text">{{ dialogState.displayData.time }}</div>
                    <div class="genres sub-text my-1">
                        <div v-for="genre in dialogState.displayData.genres" v-bind:key="genre">{{ genre }}</div>
                    </div>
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
                            <template v-if="toruDetail.summary !== null">{{ toruDetail.summary }}</template>
                            <template v-else>トル数 {{ toruDetail.count }}</template>
                            <span v-if="toruDetail.levelLabel !== ''">（{{ toruDetail.levelLabel }}）</span>
                        </div>
                        <div class="text-caption sub-text">
                            {{ toruDetail.groupLabel }}・基準値 {{ toruDetail.base }}<span v-if="toruDetail.ratio !== null">・{{ toruDetail.ratio }}</span>
                            <span v-if="toruDetail.stale === true">・古い可能性があります</span>
                        </div>
                        <div class="text-caption sub-text">トル数は人気の目安です。実況の勢いや視聴者数とは別の値です。</div>
                    </div>
                    <div v-else-if="!isGGuideProgram && toruUnavailable === true" class="text-caption sub-text my-2">トル数は取得できていません</div>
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
                    <div class="d-flex flex-wrap ga-1 my-2">
                        <span v-for="spec in programSpecs" :key="spec" class="m-chip m-spec">{{ spec }}</span>
                        <span v-if="isGGuideProgram" class="m-chip m-spec">番組情報のみ・予約不可</span>
                        <span v-else class="sub-text">{{ dialogState.displayData.isFree === true ? '無料放送' : '有料放送' }}</span>
                    </div>
                    <v-divider v-if="!isGGuideProgram" class="my-2"></v-divider>
                    <div v-if="!isGGuideProgram" class="program-secondary-options">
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
                    <div v-if="dialogState.reserve === null && recorder !== 'edcb'" class="overflow-x-hidden">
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
                    <div v-if="edcbAllowControl && recorder === 'edcb' && dialogState.reserve === null && !isEdcbReserved" class="px-2 pt-2">
                        <v-btn variant="text" size="small" :disabled="isEdcbAdding" @click="edcbAdvanced = !edcbAdvanced"
                            :aria-expanded="edcbAdvanced">EDCB 録画設定</v-btn>
                        <div v-if="edcbAdvanced" class="edcb-advanced" style="max-height: 40vh; overflow-y: auto; min-width: 0" aria-label="EDCB 新規予約設定">
                            <div class="text-caption mb-2">EDCB側に適用されます。EPGStationのエンコード設定は適用されません。</div>
                            <v-select v-model="edcbDraft.recMode" :items="edcbRecModes" label="EDCB 録画モード" density="compact" :disabled="isEdcbAdding"></v-select>
                            <v-select v-model="edcbDraft.priority" :items="[1,2,3,4,5]" label="EDCB 優先度" density="compact" :disabled="isEdcbAdding"></v-select>
                            <v-select v-model="edcbDraft.serviceDataMode" :items="edcbDataModes" label="EDCB 字幕・データ放送" density="compact" :disabled="isEdcbAdding"></v-select>
                            <v-checkbox v-model="edcbDraft.tuijyuu" label="番組追従" density="compact" hide-details :disabled="isEdcbAdding"></v-checkbox>
                            <v-checkbox v-model="edcbDraft.pittari" label="ぴったり録画" density="compact" hide-details :disabled="isEdcbAdding"></v-checkbox>
                            <v-checkbox v-model="edcbDraft.continueRec" label="連続録画" density="compact" hide-details :disabled="isEdcbAdding"></v-checkbox>
                            <v-checkbox v-model="edcbDraft.partialRec" label="ワンセグも録画" density="compact" hide-details :disabled="isEdcbAdding"></v-checkbox>
                            <v-checkbox v-model="edcbCustomMargins" label="録画マージンを指定" density="compact" hide-details :disabled="isEdcbAdding"></v-checkbox>
                            <template v-if="edcbCustomMargins">
                                <v-text-field v-model="edcbStartMargin" type="number" min="-3600" max="3600" step="1" label="EDCB 開始マージン (秒)" density="compact" :disabled="isEdcbAdding"></v-text-field>
                                <v-text-field v-model="edcbEndMargin" type="number" min="-3600" max="3600" step="1" label="EDCB 終了マージン (秒)" density="compact" :disabled="isEdcbAdding"></v-text-field>
                            </template>
                            <v-btn variant="outlined" size="small" :loading="edcbTunersLoading" :disabled="isEdcbAdding" @click="loadEdcbTuners">チューナー一覧を取得</v-btn>
                            <v-select v-model="edcbDraft.tunerId" :items="edcbTunerOptions" label="EDCB チューナー" density="compact"
                                :disabled="isEdcbAdding || edcbTunersLoading" class="mt-2"></v-select>
                            <div v-if="edcbTunersLoading" class="text-caption">チューナー一覧を取得中</div>
                            <div v-else-if="edcbTunerOptions.length > 1" class="text-caption">チューナー {{ edcbTunerOptions.length - 1 }} 件取得済み</div>
                            <div v-if="edcbTunersError" class="text-caption text-error">チューナー一覧を確認できません。自動割当のみ利用できます。</div>
                            <div class="text-caption">固定指定はEDCB側で再確認されます。割当や受信成功を保証するものではありません。</div>
                        </div>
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
                    <!-- 詳細予約 or 手動予約編集 or ルール編集 (画面を移る操作。allowNavigation が false の画面 (視聴画面) では出さない) -->
                    <template v-if="allowNavigation === true && !isGGuideProgram">
                        <v-btn v-if="dialogState.reserve === null" color="blue-darken-1" variant="text" v-on:click="manualReserve">詳細</v-btn>
                        <v-btn v-else-if="typeof dialogState.reserve.ruleId !== 'undefined'" color="blue-darken-1" variant="text" v-on:click="editRule">ルール</v-btn>
                        <v-btn v-else color="blue-darken-1" variant="text" v-on:click="editManualReserve">編集</v-btn>
                        <v-btn v-if="isEnabledProgramSeriesMapping === true" color="blue-darken-1" variant="text" v-on:click="gotoSeries">シリーズ</v-btn>
                    </template>
                    <!-- 検索 -->
                    <v-btn v-if="allowNavigation === true" color="blue-darken-1" variant="text" v-on:click="search">検索</v-btn>
                    <template v-if="!isGGuideProgram">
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
                    </template>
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
import type * as apid from '../../../../api';
import AribText from '@/components/AribText.vue';
import EdcbProgramControl from '@/components/edcb/EdcbProgramControl.vue';
import ProgramText from '@/components/guide/ProgramText.vue';
import IRepositoryModel from '@/model/api/IRepositoryModel';
import container from '@/model/ModelContainer';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import IScheduleApiModel from '@/model/api/schedule/IScheduleApiModel';
import IReminderApiModel, { ProgramReminder } from '@/model/api/reminder/IReminderApiModel';
import IChannelModel from '@/model/channels/IChannelModel';
import IGuideState from '@/model/state/guide/IGuideState';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import IGuideProgramDialogState, { ProgramDialogAlternative } from '@/model/state/guide/IGuideProgramDialogState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { IGuideProgramDialogSettingStorageModel } from '@/model/storage/guide/IGuideProgramDialogSettingStorageModel';
import { DefaultRecorder, ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import { describeEdcbControlError, describeEdcbTakeoverResult, EdcbOperationOutcomeView } from '@/util/EdcbViewUtil';
import { isFeatureEnabled } from '@/util/FeatureFlags';
import IToruState from '@/model/state/toru/IToruState';
import { IToruDisplaySettingStorageModel } from '@/model/storage/toru/IToruDisplaySettingStorageModel';
import { TORU_DISPLAY_SETTING_CHANGE_EVENT, ToruCountDisplayMode } from '@/util/ToruDisplayTypes';
import {
    formatToruCount,
    formatToruCountSummary,
    formatToruRatio,
    getToruGroupLabel,
    getToruLevelIcon,
    getToruLevelLabel,
    isToruAvailable,
    resolveToruDisplayValues,
} from '@/util/ToruDisplayUtil.mjs';
import StrUtil from '@/util/StrUtil';
import { getChannelLogoSrc } from '@/util/ChannelLogoUtil';
import DateUtil from '@/util/DateUtil';
import Util from '@/util/Util';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';

interface ToruDetail {
    count: string;
    summary: string | null;
    icon: string;
    levelLabel: string;
    groupLabel: string;
    base: string;
    ratio: string | null;
    stale: boolean;
}

@Component({
    components: {
        AribText,
        EdcbProgramControl,
        ProgramText,
    },
})
class ProgramDialog extends Vue {
    /**
     * 詳細・編集・ルール・シリーズ・検索など、別の画面へ移る操作を出すか。
     * 視聴画面では移ると再生が止まるため false にする
     */
    @Prop({ required: false, default: true })
    public allowNavigation!: boolean;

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

    get programSpecs(): string[] {
        const data = this.dialogState.displayData;
        return [data?.videoType, data?.audioType, data?.audioSamplingRate].filter((v): v is string => !!v);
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
    private toruDisplaySetting: IToruDisplaySettingStorageModel = container.get<IToruDisplaySettingStorageModel>('IToruDisplaySettingStorageModel');
    public countMode: ToruCountDisplayMode = 'national';
    private edcbApi: IEdcbApiModel = container.get<IEdcbApiModel>('IEdcbApiModel');
    private channelModel: IChannelModel = container.get<IChannelModel>('IChannelModel');
    /** 局ロゴの読み込みに失敗した局 ID (番組を切り替えたら空に戻す) */
    public failedLogoChannelIds: number[] = [];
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
    public edcbAdvanced = false;
    public edcbDraft: Omit<apid.EdcbControlReserveAddOption, 'programId'> = this.defaultEdcbDraft();
    public edcbCustomMargins = false;
    public edcbStartMargin = '0';
    public edcbEndMargin = '0';
    public edcbTunersLoading = false;
    public edcbTunersError = false;
    public edcbTunerOptions = [{title:'自動割当', value:0}];
    private edcbDialogGeneration = 0;
    public readonly edcbRecModes = [
        {title:'全サービス', value:0}, {title:'指定サービス', value:1},
        {title:'全サービス（デコードなし）', value:2}, {title:'指定サービス（デコードなし）', value:3},
        {title:'視聴', value:4},
    ];
    public readonly edcbDataModes = [
        {title:'EDCB既定', value:'default'}, {title:'含めない', value:'none'},
        {title:'字幕のみ', value:'caption'}, {title:'データ放送のみ', value:'data'},
        {title:'字幕・データ放送', value:'both'},
    ];

    private defaultEdcbDraft(): Omit<apid.EdcbControlReserveAddOption, 'programId'> {
        return { priority:2, recMode:1, serviceDataMode:'default', tuijyuu:true, pittari:false, continueRec:false, partialRec:false, tunerId:0 };
    }

    public created(): void {
        this.syncToruCountMode();
        window.addEventListener(TORU_DISPLAY_SETTING_CHANGE_EVENT, this.syncToruCountMode);
        window.addEventListener('storage', this.onToruSettingStorageChange);
    }

    public beforeUnmount(): void {
        window.removeEventListener(TORU_DISPLAY_SETTING_CHANGE_EVENT, this.syncToruCountMode);
        window.removeEventListener('storage', this.onToruSettingStorageChange);
    }

    public syncToruCountMode(): void {
        this.countMode = this.toruDisplaySetting.getSavedValue().countMode ?? 'national';
    }

    public onToruSettingStorageChange(event: StorageEvent): void {
        if (event.key === this.toruDisplaySetting.getStorageKey()) this.syncToruCountMode();
    }

    public async loadEdcbTuners(): Promise<void> {
        if (this.edcbTunersLoading || !this.edcbAllowControl || !this.edcbAdvanced) return;
        const generation = this.edcbDialogGeneration;
        this.edcbTunersLoading = true;
        this.edcbTunersError = false;
        this.edcbDraft.tunerId = 0;
        this.edcbTunerOptions = [{title:'自動割当', value:0}];
        try {
            const result = await this.edcbApi.getControlTunerTimeline(1);
            if (generation !== this.edcbDialogGeneration) return;
            const ids = new Set<number>();
            for (const tuner of result.tuners) {
                if (!Number.isSafeInteger(tuner.tunerId) || tuner.tunerId <= 0 || tuner.tunerId > 0xffffffff || ids.has(tuner.tunerId)) continue;
                ids.add(tuner.tunerId);
                this.edcbTunerOptions.push({title:tuner.name + ' (#' + tuner.tunerId + ')', value:tuner.tunerId});
            }
        } catch (err) {
            if (generation === this.edcbDialogGeneration) this.edcbTunersError = true;
        } finally {
            if (generation === this.edcbDialogGeneration) this.edcbTunersLoading = false;
        }
    }

    /** 開いている番組が EDCB で予約済みか (EdcbProgramControl から受け取る。済みなら EDCB への予約ボタンを無効にする) */
    public isEdcbReserved: boolean = false;
    /** EPGStation の予約を EDCB へ引き継ぐ確認ダイアログ */
    public isTakeoverOpen: boolean = false;
    public isTakeoverBusy: boolean = false;
    public takeoverOutcome: EdcbOperationOutcomeView | null = null;

    /** 開いている番組の候補 (2 つ以上のときだけ局の切り替えを出す) */
    get alternatives(): ProgramDialogAlternative[] {
        return this.dialogState.alternatives;
    }

    get alternativeGroups(): { key: string; title: string; items: ProgramDialogAlternative[] }[] {
        const simulcast = this.alternatives.filter(item => item.relation === 'simulcast');
        const certain = this.alternatives.filter(item => item.relation === 'delayed' && item.certainty === 'certain');
        const candidate = this.alternatives.filter(item => item.relation === 'delayed' && item.certainty !== 'certain');
        return [
            ...(simulcast.length > 0 ? [{ key: 'simulcast', title: simulcast.length === 1 ? '現在の番組' : '同時放送', items: simulcast }] : []),
            ...(certain.length > 0 ? [{ key: 'certain', title: '遅れネット・確実', items: certain }] : []),
            ...(candidate.length > 0 ? [{ key: 'candidate', title: '遅れネット・候補', items: candidate }] : []),
        ];
    }

    /** 展開している候補のまとまり (番組を切り替えたら空に戻す) */
    public expandedGroupKeys: string[] = [];

    /** 3 局以上のまとまりは、折りたたんで選択中の局だけを出す */
    public isCollapsibleGroup(group: { items: ProgramDialogAlternative[] }): boolean {
        return group.items.length >= 3;
    }

    public isGroupExpanded(key: string): boolean {
        return this.expandedGroupKeys.includes(key);
    }

    public visibleAlternatives(group: { key: string; items: ProgramDialogAlternative[] }): ProgramDialogAlternative[] {
        if (!this.isCollapsibleGroup(group) || this.isGroupExpanded(group.key)) return group.items;
        return group.items.filter(item => this.isSelectedAlternative(item));
    }

    public toggleGroup(key: string): void {
        this.expandedGroupKeys = this.isGroupExpanded(key) ? this.expandedGroupKeys.filter(k => k !== key) : [...this.expandedGroupKeys, key];
    }

    public isSelectedAlternative(alternative: ProgramDialogAlternative): boolean {
        return alternative.program.id === this.dialogState.getProgramId();
    }

    /**
     * 候補の局へ切り替える。番組情報・予約状態・トル数・通知・EDCB の表示は、切り替えた番組のものに作り直す
     */
    public selectAlternative(alternative: ProgramDialogAlternative): void {
        if (this.isSelectedAlternative(alternative)) return;
        this.dialogState.selectAlternative(alternative);
        this.onProgramChanged();
    }

    public alternativeChannelName(alternative: ProgramDialogAlternative): string {
        return alternative.channel?.name ?? alternative.program.channelId.toString(10);
    }

    public alternativeTimeText(alternative: ProgramDialogAlternative): string {
        const start = DateUtil.getJaDate(new Date(alternative.program.startAt));
        const end = DateUtil.getJaDate(new Date(alternative.program.endAt));
        return `${DateUtil.format(start, 'MM/dd hh:mm')} ～ ${DateUtil.format(end, 'hh:mm')}`;
    }

    /**
     * 候補の予約状態の文言。予約情報が無い (未予約・未確認) ときは空にする
     */
    public alternativeReserveText(alternative: ProgramDialogAlternative): string {
        const reserve = alternative.reserve;
        if (typeof reserve === 'undefined') return '';
        switch (reserve.type) {
            case 'skip':
                return '除外';
            case 'overlap':
                return '重複';
            case 'conflict':
                return '競合';
            default:
                return typeof reserve.ruleId === 'undefined' ? '予約済み' : 'ルール予約';
        }
    }

    /**
     * 局ロゴの URL。ロゴが無い・読み込みに失敗した局は null (RankingItemCard と同じ作り)
     */
    public logoSrcOf(channel: { id: number; hasLogoData: boolean } | null | undefined): string | null {
        if (channel === null || channel === undefined || channel.hasLogoData !== true) return null;
        return this.failedLogoChannelIds.includes(channel.id) ? null : getChannelLogoSrc(channel.id);
    }

    public markLogoFailed(channelId: number | undefined): void {
        if (typeof channelId === 'undefined' || this.failedLogoChannelIds.includes(channelId)) return;
        this.failedLogoChannelIds = [...this.failedLogoChannelIds, channelId];
    }

    get headerChannelId(): number | undefined {
        const channelId = this.dialogState.getProgram()?.channelId;
        return typeof channelId === 'undefined' ? undefined : this.channelModel.findChannel(channelId, true)?.id;
    }

    /** 見出しの局ロゴ (局名の横)。局が引けない・ロゴが無い・読み込み失敗のときは出さない */
    get headerLogoSrc(): string | null {
        const channelId = this.dialogState.getProgram()?.channelId;
        if (typeof channelId === 'undefined') return null;
        return this.logoSrcOf(this.channelModel.findChannel(channelId, true));
    }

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
        const display = resolveToruDisplayValues(item, this.countMode);
        return {
            count: formatToruCount(display.count),
            summary: formatToruCountSummary(item.count, item.stationCount, item.localCount, this.countMode),
            icon: getToruLevelIcon(display.popularityLevel),
            levelLabel: getToruLevelLabel(display.popularityLevel),
            groupLabel: getToruGroupLabel(item.groupId),
            base: display.highlightBase === null ? '未算出' : formatToruCount(display.highlightBase),
            ratio: formatToruRatio(display.ratio),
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
        const generation = this.edcbDialogGeneration;
        this.isEdcbAdding = true;
        try {
            const option: apid.EdcbControlReserveAddOption = { programId };
            if (this.edcbAdvanced) {
                Object.assign(option, this.edcbDraft);
                if (this.edcbCustomMargins) {
                    const values = [this.edcbStartMargin, this.edcbEndMargin];
                    const margins = values.map(Number);
                    if (values.some(v => String(v ?? '').trim() === '') ||
                        margins.some(v => !Number.isInteger(v) || v < -3600 || v > 3600)) {
                        this.snackbarState.open({color:'error',text:'録画マージンは -3600〜3600 秒の整数で指定してください'});
                        return;
                    }
                    [option.startMarginSec, option.endMarginSec] = margins;
                }
            }
            await this.edcbApi.addControlReserve(option);
            this.snackbarState.open({ text: `${name} EDCB で予約` });
            if (generation === this.edcbDialogGeneration) this.dialogState.isOpen = false;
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
            const generation = this.edcbDialogGeneration;
            const status = await this.edcbApi.getStatus();
            if (generation !== this.edcbDialogGeneration || !this.dialogState.isOpen) return;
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
            this.detailGeneration++;
            this.dialogSetting.save();
            this.edcbAllowControl = false;
            this.edcbDialogGeneration++;

            this.$nextTick(async () => {
                await Util.sleep(100);
                this.isRemove = true;
                this.$nextTick(() => {
                    this.isRemove = false;
                    this.dialogState.close();
                });
            });
        } else if (newState === true && oldState === false) {
            // open
            this.onProgramChanged();
        }
    }

    /**
     * 表示する番組が決まったとき (開いたときと、局を切り替えたとき) に、番組ごとの状態を作り直して読み直す。
     * 切り替えで前の番組の非同期結果が後から届いても、表示中の番組と違えば反映しない
     */
    private onProgramChanged(): void {
        const program = this.dialogState.getProgram();
        this.failedLogoChannelIds = [];
        this.expandedGroupKeys = [];
        this.activeReminder = null;
        this.reminderMinutesBefore = 5;
        this.edcbAllowControl = false;
        this.recorder = 'epgstation';
        this.isEdcbReserved = false;
        this.edcbDialogGeneration++;
        this.edcbAdvanced = false;
        this.edcbDraft = this.defaultEdcbDraft();
        this.edcbCustomMargins = false;
        this.edcbStartMargin = this.edcbEndMargin = '0';
        this.edcbTunersLoading = this.edcbTunersError = false;
        this.edcbTunerOptions = [{title:'自動割当', value:0}];
        this.gGuideDetail = null;
        this.isGGuideDetailLoading = false;
        this.detailGeneration++;
        // 別の番組を開いたら詳細は閉じた状態に戻す
        this.isExpanded = false;
        void this.loadThumbnail();
        // 補完番組は表示専用のため、予約・通知・トル数の読み込みはしない
        if (program?.source === 'gguide') {
            void this.loadGGuideDetail(program.id);
            return;
        }
        void this.loadEdcbAllowControl();
        if (program !== null) {
            const programId = program.id;
            void this.loadToru(programId);
            void this.reminderApi
                .getByProgramId(programId)
                .then(reminder => {
                    if (this.dialogState.getProgramId() !== programId) return;
                    this.activeReminder = reminder;
                    this.reminderMinutesBefore = reminder?.minutesBefore ?? 5;
                })
                .catch(err => {
                    if (this.dialogState.getProgramId() !== programId) return;
                    this.snackbarState.open({ color: 'error', text: '番組通知状態の取得に失敗しました' });
                    console.error(err);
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

.m-thumb
    display: block
    margin: 4px 0 8px
    img
        display: block
        max-width: 100%
        max-height: 260px
        border-radius: 6px
.m-chip
    display: inline-block
    padding: 1px 8px
    border-radius: 4px
    font-size: .75rem
    font-weight: 700
    border: 1px solid transparent
.m-spec
    border-color: rgba(var(--v-theme-primary), .8)
    color: rgb(var(--v-theme-primary))

.channel-logo
    width: 43px
    height: 24px
    flex: 0 0 auto
    object-fit: contain

.alternative-list
    display: grid
    gap: 6px

.alternative-group + .alternative-group
    margin-top: 0.5rem

.alternative-item
    display: flex
    align-items: center
    gap: 8px
    width: 100%
    min-height: 44px
    padding: 6px 8px
    border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity))
    border-radius: 8px
    background: transparent
    color: inherit
    font: inherit
    text-align: left
    cursor: pointer

.alternative-item.is-selected
    border-color: rgb(var(--v-theme-primary))
    background: rgba(var(--v-theme-primary), 0.08)

.alternative-text
    display: flex
    flex-direction: column
    flex: 1 1 auto
    min-width: 0

.alternative-evidence
    overflow-wrap: anywhere

.alternative-reserve
    flex: 0 0 auto
</style>

<style lang="sass">
.v-overlay__content.epgs-program-overlay
    width: min(500px, calc(100% - 16px - env(safe-area-inset-left) - env(safe-area-inset-right)))
    max-height: calc(100vh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom))
    max-height: calc(100dvh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom))
    margin: 0

.v-overlay__content.epgs-program-overlay.is-expanded
    width: min(860px, calc(100% - 16px - env(safe-area-inset-left) - env(safe-area-inset-right)))
</style>

<style lang="sass">
.v-card__text
    .description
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
