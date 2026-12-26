<template>
    <v-card v-if="visible === true" variant="outlined" class="edcb-overview-card">
        <!-- 制御モード (edcb.allowControl): 操作あり。見出しは「EDCB の予約」 -->
        <template v-if="controlMode === true">
            <v-card-title class="text-subtitle-1">EDCB の予約</v-card-title>
            <v-card-text>
                <div class="text-body-2 text-medium-emphasis mb-2">EDCB が録画します。有効・無効の切替、設定、削除をこの画面から行えます</div>
                <!-- EDCB の一覧の取得中 (件数が多いと数秒かかることがある) -->
                <div v-if="isLoading === true" class="edcb-loading mb-2" role="status" aria-live="polite">
                    <div class="text-body-2 mb-1">EDCB の予約を読み込み中…</div>
                    <v-progress-linear indeterminate></v-progress-linear>
                </div>

                <v-table class="edcb-overview-table">
                    <template v-slot:default>
                        <thead>
                            <tr>
                                <th v-if="isMobile === false" class="date-col">日時</th>
                                <th class="title-col">番組名</th>
                                <th v-if="isMobile === false" class="channel-col">局名</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="row in visibleControlRows" :key="row.item.reserveId" :class="{ 'is-disabled-row': row.disabled === true }">
                                <td v-if="isMobile === false" class="date-col">{{ row.dateText }}({{ row.dowText }}) {{ row.timeText }}</td>
                                <td class="title-col">
                                    <div class="d-flex flex-wrap align-center ga-1">
                                        <v-chip size="x-small" variant="flat" color="primary" class="flex-shrink-0">EDCB</v-chip>
                                        <span class="title-text">{{ row.item.title }}</span>
                                    </div>
                                    <div v-if="row.chips.length > 0" class="mt-1 d-flex flex-wrap ga-1">
                                        <v-chip v-for="chip in row.chips" :key="chip.label" size="x-small" variant="flat" :color="chip.color">{{ chip.label }}</v-chip>
                                    </div>
                                    <!-- 狭い画面では日付・時刻・局名を番組名の下にまとめて出す (列を隠してはみ出しを防ぐ) -->
                                    <div v-if="isMobile === true" class="text-caption text-medium-emphasis meta-line">{{ row.startAtText }} ・ {{ row.item.stationName || '局不明' }}</div>
                                    <div class="edcb-actions mt-1">
                                        <v-btn
                                            size="small"
                                            variant="text"
                                            :disabled="busy === true"
                                            :aria-label="row.item.enabled === true ? '無効化' : '有効化'"
                                            v-on:click="onToggleEnabled(row)"
                                        >
                                            {{ row.item.enabled === true ? '無効化' : '有効化' }}
                                        </v-btn>
                                        <v-btn size="small" variant="text" :disabled="busy === true" aria-label="設定" v-on:click="openSetting(row)">設定</v-btn>
                                        <v-btn
                                            v-if="row.item.endAt > nowMs"
                                            size="small"
                                            variant="text"
                                            :disabled="busy === true"
                                            aria-label="EPGStation へ引き継ぐ"
                                            v-on:click="openTakeover(row)"
                                        >
                                            EPGStation へ引き継ぐ
                                        </v-btn>
                                        <v-btn size="small" variant="text" :disabled="busy === true" aria-label="削除" v-on:click="openDelete(row)">削除</v-btn>
                                    </div>
                                </td>
                                <td v-if="isMobile === false" class="channel-col">{{ row.item.stationName || '局不明' }}</td>
                            </tr>
                        </tbody>
                    </template>
                </v-table>

                <div v-if="controlRows.length === 0" class="pt-2 text-body-2 text-medium-emphasis">EDCB の予約はありません</div>

                <!-- 件数が多いときは先頭だけを出し、残りは押したときだけ描画する -->
                <div v-if="hasMoreControl === true" class="d-flex justify-center pt-2">
                    <v-btn size="small" variant="text" v-on:click="showAll = true">すべて表示</v-btn>
                </div>
            </v-card-text>
        </template>

        <!-- 表示専用モード (showReserves のみ): 従来の表示 -->
        <template v-else>
            <v-card-title class="text-subtitle-1">EDCB の予約 (表示のみ)</v-card-title>
            <v-card-text>
                <div class="text-body-2 text-medium-emphasis mb-2">EDCB が録画します。EPGStation では録画されません</div>

                <v-table class="edcb-overview-table">
                    <template v-slot:default>
                        <thead>
                            <tr>
                                <th v-if="isMobile === false" class="date-col">日時</th>
                                <th class="title-col">番組名</th>
                                <th v-if="isMobile === false" class="channel-col">局名</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="row in visibleRows" :key="row.item.reserveId">
                                <td v-if="isMobile === false" class="date-col">{{ row.dateText }}({{ row.dowText }}) {{ row.timeText }}</td>
                                <td class="title-col">
                                    <div class="d-flex flex-wrap align-center ga-1">
                                        <v-chip size="x-small" variant="flat" color="primary" class="flex-shrink-0">EDCB</v-chip>
                                        <span class="title-text">{{ row.item.title }}</span>
                                    </div>
                                    <div v-if="row.chip !== null" class="mt-1">
                                        <v-chip size="x-small" variant="flat" :color="row.chip.color">{{ row.chip.label }}</v-chip>
                                    </div>
                                    <!-- 狭い画面では日付・時刻・局名を番組名の下にまとめて出す (列を隠してはみ出しを防ぐ) -->
                                    <div v-if="isMobile === true" class="text-caption text-medium-emphasis meta-line">{{ row.startAtText }} ・ {{ row.channelName ?? '局不明' }}</div>
                                </td>
                                <td v-if="isMobile === false" class="channel-col">{{ row.channelName ?? '局不明' }}</td>
                            </tr>
                        </tbody>
                    </template>
                </v-table>

                <div v-if="rows.length === 0" class="pt-2 text-body-2 text-medium-emphasis">EDCB の予約はありません</div>

                <!-- 件数が多いときは先頭だけを出し、残りは押したときだけ描画する -->
                <div v-if="hasMore === true" class="d-flex justify-center pt-2">
                    <v-btn size="small" variant="text" v-on:click="showAll = true">すべて表示</v-btn>
                </div>
            </v-card-text>
        </template>

        <!-- 設定ダイアログ (制御モードのみ) -->
        <v-dialog v-if="controlMode === true" v-model="isSettingOpen" max-width="420">
            <v-card v-if="settingTarget !== null">
                <v-card-title class="text-subtitle-1">EDCB の予約を設定</v-card-title>
                <v-card-text>
                    <div class="text-body-2 mb-3">{{ settingTarget.item.title }}</div>
                    <v-select
                        v-model="draft.priority"
                        :items="[1, 2, 3, 4, 5]"
                        label="優先度"
                        density="compact"
                        hide-details
                        class="mb-3"
                    ></v-select>
                    <v-switch v-model="draft.tuijyuu" label="追従 (イベントリレー)" density="compact" hide-details class="mb-1"></v-switch>
                    <v-switch v-model="draft.pittari" label="ぴったり録画" density="compact" hide-details class="mb-3"></v-switch>

                    <!-- 詳細設定 -->
                    <v-select v-model="draft.recMode" :items="recModeItems" label="録画モード" density="compact" hide-details class="mb-3" aria-label="録画モード"></v-select>
                    <v-select v-if="settingTarget.item.revision && settingTarget.item.serviceDataMode !== undefined"
                        v-model="draft.serviceDataMode" :items="serviceDataModeItems" label="字幕・データ放送"
                        density="compact" hide-details class="mb-3" aria-label="字幕・データ放送"></v-select>
                    <div v-else class="text-caption text-medium-emphasis mb-2">字幕・データ放送設定はこの接続先では編集できません。</div>
                    <div class="d-flex flex-wrap ga-4">
                        <v-checkbox v-model="draft.continueRec" label="連続録画動作" density="compact" hide-details class="my-0"></v-checkbox>
                        <v-checkbox v-model="draft.partialRec" label="部分受信も録画" density="compact" hide-details class="my-0"></v-checkbox>
                    </div>
                    <v-select v-model="draft.tunerId" :items="tunerChoices" label="チューナー固定" density="compact" hide-details class="my-3" aria-label="チューナー固定"></v-select>
                    <v-select v-model="draft.suspendMode" :items="suspendModeItems" label="録画後の動作" density="compact" hide-details class="mb-1" aria-label="録画後の動作"></v-select>
                    <v-checkbox v-model="draft.reboot" label="録画後に再起動" density="compact" hide-details class="my-0 mb-2"></v-checkbox>
                    <div class="text-caption text-medium-emphasis mb-3">録画後のバッチ・録画フォルダはここでは変更できません。</div>

                    <v-checkbox v-model="draft.useDefaultMargin" label="EDCB の既定を使う" density="compact" hide-details class="my-0"></v-checkbox>
                    <div class="d-flex ga-3 mt-2">
                        <v-text-field
                            v-model.number="draft.startMarginSec"
                            label="開始マージン (秒)"
                            type="number"
                            density="compact"
                            hide-details
                            :min="-3600"
                            :max="3600"
                            :disabled="draft.useDefaultMargin === true"
                        ></v-text-field>
                        <v-text-field
                            v-model.number="draft.endMarginSec"
                            label="終了マージン (秒)"
                            type="number"
                            density="compact"
                            hide-details
                            :min="-3600"
                            :max="3600"
                            :disabled="draft.useDefaultMargin === true"
                        ></v-text-field>
                    </div>
                </v-card-text>
                <v-card-actions>
                    <v-spacer></v-spacer>
                    <v-btn variant="text" :disabled="busy === true" v-on:click="isSettingOpen = false">キャンセル</v-btn>
                    <v-btn color="primary" variant="text" :loading="busy === true" :disabled="busy === true" v-on:click="onSaveSetting">保存</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>

        <!-- EPGStation へ引き継ぐ確認ダイアログ (制御モードのみ。結果もここに出す) -->
        <v-dialog v-if="controlMode === true" v-model="isTakeoverOpen" max-width="460">
            <v-card v-if="takeoverTarget !== null" data-testid="edcb-takeover-dialog">
                <v-card-title class="text-subtitle-1">EPGStation へ引き継ぐ</v-card-title>
                <v-card-text>
                    <template v-if="takeoverOutcome === null">
                        <div>{{ takeoverTarget.item.title }}</div>
                        <div class="text-body-2 text-medium-emphasis mt-1">{{ takeoverTarget.startAtText }} ・ {{ takeoverTarget.item.stationName || '局不明' }}</div>
                        <div class="text-body-2 text-medium-emphasis mt-2">EDCB の予約を EPGStation の予約として取り込み、EDCB 側の予約は無効にします。取り込めなければ、EDCB の予約はそのままです。</div>
                    </template>
                    <v-alert v-else :type="takeoverOutcome.severity" density="compact" variant="tonal" role="status">{{ takeoverOutcome.message }}</v-alert>
                </v-card-text>
                <v-card-actions>
                    <v-spacer></v-spacer>
                    <v-btn variant="text" :disabled="busy === true" v-on:click="isTakeoverOpen = false">{{ takeoverOutcome === null ? 'キャンセル' : '閉じる' }}</v-btn>
                    <v-btn v-if="takeoverOutcome === null" color="primary" variant="text" :loading="busy === true" :disabled="busy === true" v-on:click="doTakeover">引き継ぐ</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>

        <!-- 削除の確認ダイアログ (制御モードのみ) -->
        <v-dialog v-if="controlMode === true" v-model="isDeleteOpen" max-width="420">
            <v-card v-if="deleteTarget !== null">
                <v-card-title class="text-subtitle-1">EDCB の予約を削除しますか?</v-card-title>
                <v-card-text>
                    <div>{{ deleteTarget.item.title }}</div>
                    <div class="text-body-2 text-medium-emphasis mt-1">{{ deleteTarget.startAtText }}</div>
                    <div class="text-body-2 text-medium-emphasis mt-2">EDCB 側の予約が削除されます。この操作は取り消せません。</div>
                </v-card-text>
                <v-card-actions>
                    <v-spacer></v-spacer>
                    <v-btn variant="text" :disabled="busy === true" v-on:click="isDeleteOpen = false">キャンセル</v-btn>
                    <v-btn color="primary" variant="text" :loading="busy === true" :disabled="busy === true" v-on:click="onDelete">削除</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </v-card>
</template>

<script lang="ts">
import IChannelModel from '@/model/channels/IChannelModel';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import container from '@/model/ModelContainer';
import { EdcbOverviewRow } from '@/model/api/edcb/EdcbViewTypes';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import {
    EDCB_OVERVIEW_LIMIT,
    EdcbControlOverviewRow,
    EdcbControlReserveDraft,
    buildEdcbControlChgOption,
    buildEdcbControlOverviewRows,
    buildEdcbOverviewRows,
    describeEdcbControlError,
    describeEdcbTakeoverResult,
    EdcbOperationOutcomeView,
    EDCB_REC_MODE_ITEMS,
    EDCB_SUSPEND_MODE_ITEMS,
    buildEdcbTunerChoices,
    shouldShowEdcbControl,
    shouldShowEdcbReserves,
} from '@/util/EdcbViewUtil';
import { isOfflineStartup } from '@/util/OfflineStartup';
import { Component, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

/**
 * 予約画面 (/reserves) の一覧の下に置く EDCB の予約。
 * - edcb.allowControl が true (制御モード): GET /api/edcb/control/reserves の一覧を出し、
 *   有効/無効の切替・設定・削除を行える。終了済みを除き開始日時の昇順、無効は薄く表示 +「無効」チップ、
 *   overlapMode 1/2 は「一部録画」「チューナー不足」のチップ
 * - showReserves のみ (表示専用): 従来の表示のみ (終了除く・昇順・先頭 20 件 +「すべて表示」)
 * 取得の失敗 (403 / 503 / 502 / ネットワーク) では何も描画せずページを壊さない。ポーリングはしない
 */
@Component({})
class EdcbReservesOverview extends Vue {
    private apiModel: IEdcbApiModel = container.get<IEdcbApiModel>('IEdcbApiModel');
    private channelModel: IChannelModel = container.get<IChannelModel>('IChannelModel');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    /** 区画を出すか。制御モードまたは表示専用モードとしょぼく取得に成功したときだけ真 */
    public visible: boolean = false;
    /** 制御モードの一覧を取得中か (取得中は区画を先に出して読み込み中を見せる) */
    public isLoading: boolean = false;
    /** 制御モードか (edcb.allowControl)。真のときだけ操作ボタンを出す */
    public controlMode: boolean = false;
    /** 表示専用モードの行 (終了済みを除き開始日時の昇順) */
    public rows: EdcbOverviewRow[] = [];
    /** 制御モードの行 (終了済みを除き開始日時の昇順) */
    public controlRows: EdcbControlOverviewRow[] = [];
    /** 「すべて表示」で先頭 20 件の制限を外したか */
    public showAll: boolean = false;
    /** 操作の実行中 (二重実行しない) */
    public busy: boolean = false;

    // 設定ダイアログ
    public isSettingOpen: boolean = false;
    public settingTarget: EdcbControlOverviewRow | null = null;
    public draft: EdcbControlReserveDraft = { priority: 2, tuijyuu: true, pittari: false, useDefaultMargin: true, startMarginSec: 0, endMarginSec: 0 };
    public readonly recModeItems = EDCB_REC_MODE_ITEMS;
    public readonly suspendModeItems = EDCB_SUSPEND_MODE_ITEMS;
    public readonly serviceDataModeItems = [
        { title: 'EDCBの既定', value: 'default' }, { title: '含めない', value: 'none' },
        { title: '字幕のみ', value: 'caption' }, { title: 'データ放送のみ', value: 'data' },
        { title: '字幕・データ放送', value: 'both' },
    ];
    /** チューナー固定の選択肢 (設定ダイアログを開いたときに取る。取れなければ「自動」だけ) */
    public tunerChoices: { title: string; value: number }[] = buildEdcbTunerChoices(null);
    /** 終了済みの予約に引き継ぎを出さないための現在時刻 */
    public nowMs: number = Date.now();

    // EPGStation へ引き継ぐ確認ダイアログ
    public isTakeoverOpen: boolean = false;
    public takeoverTarget: EdcbControlOverviewRow | null = null;
    public takeoverOutcome: EdcbOperationOutcomeView | null = null;

    // 削除の確認ダイアログ
    public isDeleteOpen: boolean = false;
    public deleteTarget: EdcbControlOverviewRow | null = null;

    get isMobile(): boolean {
        return this.$vuetify.display.smAndDown;
    }

    /** 表示専用モードで今描画する行 (制限中は先頭 EDCB_OVERVIEW_LIMIT 件) */
    get visibleRows(): EdcbOverviewRow[] {
        return this.showAll === true ? this.rows : this.rows.slice(0, EDCB_OVERVIEW_LIMIT);
    }

    get hasMore(): boolean {
        return this.showAll === false && this.rows.length > EDCB_OVERVIEW_LIMIT;
    }

    /** 制御モードで今描画する行 (制限中は先頭 EDCB_OVERVIEW_LIMIT 件) */
    get visibleControlRows(): EdcbControlOverviewRow[] {
        return this.showAll === true ? this.controlRows : this.controlRows.slice(0, EDCB_OVERVIEW_LIMIT);
    }

    get hasMoreControl(): boolean {
        return this.showAll === false && this.controlRows.length > EDCB_OVERVIEW_LIMIT;
    }

    public async mounted(): Promise<void> {
        await this.load();
    }

    /**
     * 実効状態を読み、制御モードか表示専用かを決めて一覧を取る。オフライン起動では呼ばず、
     * 失敗した場合でも区画を出さない (画面にエラーを出さずページを壊さない)
     */
    private async load(): Promise<void> {
        if (isOfflineStartup() === true) return;
        try {
            const status = await this.apiModel.getStatus();
            if (shouldShowEdcbControl(status) === true) {
                this.controlMode = true;
                this.visible = true;
                this.isLoading = true;
                try {
                    this.controlRows = buildEdcbControlOverviewRows((await this.apiModel.getControlReserves()).reserves, Date.now());
                } finally {
                    this.isLoading = false;
                }

                return;
            }
            if (shouldShowEdcbReserves(status) === false) return;
            this.controlMode = false;
            this.rows = buildEdcbOverviewRows((await this.apiModel.getReserves()).reserves, item => this.resolveChannelName(item));
            this.visible = true;
        } catch (err) {
            console.error(err);
            this.visible = false;
        }
    }

    /**
     * 制御モードの一覧を取り直す (操作後)。失敗しても区画は閉じず、理由をスナックバーへ出す
     */
    private async reloadControl(): Promise<void> {
        try {
            this.controlRows = buildEdcbControlOverviewRows((await this.apiModel.getControlReserves()).reserves, Date.now());
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: describeEdcbControlError(err).message });
        }
    }

    /**
     * 有効/無効の切替。変更は enabled だけを送る
     * @param row: EdcbControlOverviewRow
     */
    public async onToggleEnabled(row: EdcbControlOverviewRow): Promise<void> {
        if (this.busy === true) return;
        this.busy = true;
        try {
            await this.apiModel.chgControlReserve(row.item.reserveId, { enabled: row.item.enabled === false, expectedRevision: row.item.revision });
            await this.reloadControl();
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: describeEdcbControlError(err).message });
        } finally {
            this.busy = false;
        }
    }

    /**
     * 設定ダイアログを開き、編集状態を予約の現値から作る
     * @param row: EdcbControlOverviewRow
     */
    public openSetting(row: EdcbControlOverviewRow): void {
        if (this.busy === true) return;
        this.settingTarget = row;
        this.draft = {
            priority: row.item.priority,
            tuijyuu: row.item.tuijyuu,
            pittari: row.item.pittari,
            useDefaultMargin: row.item.startMarginSec === null && row.item.endMarginSec === null,
            startMarginSec: row.item.startMarginSec ?? 0,
            endMarginSec: row.item.endMarginSec ?? 0,
            recMode: row.item.recMode,
            serviceDataMode: row.item.serviceDataMode,
            continueRec: row.item.continueRec,
            partialRec: row.item.partialRec,
            tunerId: row.item.tunerId,
            suspendMode: row.item.suspendMode,
            reboot: row.item.reboot,
        };
        this.isSettingOpen = true;
        void this.loadTunerChoices();
    }

    /**
     * チューナー固定の選択肢を取る。失敗したら「自動」だけにして、現在固定しているチューナーは選択肢に残す
     */
    private async loadTunerChoices(): Promise<void> {
        let timeline: apid.EdcbTunerTimeline | null = null;
        try {
            timeline = await this.apiModel.getControlTunerTimeline(1);
        } catch (err) {
            console.error(err);
        }
        const choices = buildEdcbTunerChoices(timeline);
        const current = this.settingTarget?.item.tunerId ?? 0;
        if (current !== 0 && choices.some(choice => choice.value === current) === false) {
            choices.push({ title: `${current.toString(16).toUpperCase()} (現在の指定)`, value: current });
        }
        this.tunerChoices = choices;
    }

    /**
     * EPGStation へ引き継ぐ確認ダイアログを開く
     * @param row: EdcbControlOverviewRow
     */
    public openTakeover(row: EdcbControlOverviewRow): void {
        if (this.busy === true) return;
        this.takeoverTarget = row;
        this.takeoverOutcome = null;
        this.isTakeoverOpen = true;
    }

    /**
     * EDCB の予約を EPGStation へ引き継ぐ。結果 (完了・元のまま・巻き戻し・二重録画の恐れ) を文で出す。HTTP エラーも理由を出す
     */
    public async doTakeover(): Promise<void> {
        if (this.busy === true || this.takeoverTarget === null) return;
        this.busy = true;
        try {
            const result = await this.apiModel.takeoverControlReserve({ direction: 'toEpgstation', reserveId: this.takeoverTarget.item.reserveId });
            this.takeoverOutcome = describeEdcbTakeoverResult(result, 'toEpgstation');
            if (result.takenOver === true || result.failure === 'DuplicateRisk') {
                await this.reloadControl();
            }
        } catch (err) {
            console.error(err);
            this.takeoverOutcome = { success: false, severity: 'warning', message: describeEdcbControlError(err).message };
        } finally {
            this.busy = false;
        }
    }

    /**
     * 設定を保存する。変更した項目だけを PUT で送り、何も変わっていなければ送らない
     */
    public async onSaveSetting(): Promise<void> {
        if (this.busy === true || this.settingTarget === null) return;
        const option = buildEdcbControlChgOption(this.settingTarget.item, this.draft);
        if (Object.keys(option).length === 0) {
            this.isSettingOpen = false;

            return;
        }

        this.busy = true;
        try {
            await this.apiModel.chgControlReserve(this.settingTarget.item.reserveId, option);
            this.isSettingOpen = false;
            await this.reloadControl();
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: describeEdcbControlError(err).message });
        } finally {
            this.busy = false;
        }
    }

    /**
     * 削除の確認ダイアログを開く
     * @param row: EdcbControlOverviewRow
     */
    public openDelete(row: EdcbControlOverviewRow): void {
        if (this.busy === true) return;
        this.deleteTarget = row;
        this.isDeleteOpen = true;
    }

    /**
     * 削除を実行する (確認ダイアログ経由)
     */
    public async onDelete(): Promise<void> {
        if (this.busy === true || this.deleteTarget === null) return;
        this.busy = true;
        try {
            await this.apiModel.delControlReserve(this.deleteTarget.item.reserveId);
            this.isDeleteOpen = false;
            this.deleteTarget = null;
            await this.reloadControl();
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: describeEdcbControlError(err).message });
        } finally {
            this.busy = false;
        }
    }

    /**
     * EDCB 予約の局名を引く (表示専用モード用)。引けなければ null (画面では「局不明」と出す)
     * @param item: apid.EdcbReservePlanItem
     * @return string | null
     */
    private resolveChannelName(item: apid.EdcbReservePlanItem): string | null {
        if (item.channelId === null) return null;
        const channel = this.channelModel.findChannel(item.channelId, this.setting.getSavedValue().isHalfWidthDisplayed);

        return channel === null ? null : channel.name;
    }
}

export default toNative(EdcbReservesOverview);
</script>

<style lang="sass" scoped>
.edcb-overview-card
    overflow: hidden

.edcb-overview-table
    .date-col
        white-space: nowrap
        min-width: 150px

    .channel-col
        min-width: 110px
        max-width: 200px
        word-break: break-word

    .title-col
        min-width: 0

    .title-text
        word-break: break-word

    .meta-line
        word-break: break-word

    tbody > tr > td
        padding-top: 6px !important
        padding-bottom: 6px !important
        vertical-align: top

    // 無効な予約は薄く表示する
    tbody > tr.is-disabled-row .title-text
        opacity: 0.55

.edcb-actions
    display: flex
    flex-wrap: wrap
    gap: 4px

    .v-btn
        text-transform: none
</style>
