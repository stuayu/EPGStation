<template>
    <v-card v-if="visible === true" variant="outlined" class="edcb-overview-card">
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
    </v-card>
</template>

<script lang="ts">
import IChannelModel from '@/model/channels/IChannelModel';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import container from '@/model/ModelContainer';
import { EdcbOverviewRow } from '@/model/api/edcb/EdcbViewTypes';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import {
    EDCB_OVERVIEW_LIMIT,
    buildEdcbOverviewRows,
    shouldShowEdcbReserves,
} from '@/util/EdcbViewUtil';
import { isOfflineStartup } from '@/util/OfflineStartup';
import { Component, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

/**
 * 予約画面 (/reserves) の一覧の下に置く EDCB の予約概要 (表示のみ)。
 * GET /api/edcb/status で configured && showReserves を確認できたときだけ出し、
 * GET /api/edcb/reserves の結果から終了済みを除いた行を開始日時の昇順に並べる。
 * 取得の失敗 (403 = 管理者でない、503、502、ネットワーク) では何も描画せず、
 * エラーを画面に出してページを壊さない。ポーリングはしない
 */
@Component({})
class EdcbReservesOverview extends Vue {
    private apiModel: IEdcbApiModel = container.get<IEdcbApiModel>('IEdcbApiModel');
    private channelModel: IChannelModel = container.get<IChannelModel>('IChannelModel');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');

    /** 区画を出すか。configured && showReserves と取得に成功したときだけ真 */
    public visible: boolean = false;
    /** 表示する行 (終了済みを除き開始日時の昇順) */
    public rows: EdcbOverviewRow[] = [];
    /** 「すべて表示」で先頭 20 件の制限を外したか */
    public showAll: boolean = false;

    get isMobile(): boolean {
        return this.$vuetify.display.smAndDown;
    }

    /** 今描画する行 (制限中は先頭 EDCB_OVERVIEW_LIMIT 件) */
    get visibleRows(): EdcbOverviewRow[] {
        return this.showAll === true ? this.rows : this.rows.slice(0, EDCB_OVERVIEW_LIMIT);
    }

    get hasMore(): boolean {
        return this.showAll === false && this.rows.length > EDCB_OVERVIEW_LIMIT;
    }

    public async mounted(): Promise<void> {
        await this.load();
    }

    /**
     * 実効状態と予約を 1 回だけ取る。オフライン起動では呼ばず、
     * 失敗した場合でも区画を出さない (画面にエラーを出さずページを壊さない)
     */
    private async load(): Promise<void> {
        if (isOfflineStartup() === true) return;
        try {
            const status = await this.apiModel.getStatus();
            if (shouldShowEdcbReserves(status) === false) return;
            const reserves = (await this.apiModel.getReserves()).reserves;
            this.rows = buildEdcbOverviewRows(reserves, item => this.resolveChannelName(item));
            this.visible = true;
        } catch (err) {
            console.error(err);
            this.visible = false;
        }
    }

    /**
     * EDCB 予約の局名を引く。引けなければ null (画面では「局不明」と出す)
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
</style>
