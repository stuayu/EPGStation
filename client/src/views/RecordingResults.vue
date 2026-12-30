<template>
    <v-main>
        <TitleBar title="録画結果"></TitleBar>
        <v-container>
            <div class="d-flex flex-wrap align-end ga-2 mb-4">
                <v-select
                    v-model="statusFilter"
                    :items="statusOptions"
                    label="結果"
                    density="compact"
                    hide-details
                    clearable
                    style="min-width: 145px; max-width: 220px"
                    @update:model-value="onChangeFilter"
                ></v-select>
                <v-text-field
                    v-model="fromDate"
                    label="開始日"
                    type="date"
                    density="compact"
                    hide-details
                    style="min-width: 145px; max-width: 190px"
                    @change="onChangeFilter"
                ></v-text-field>
                <v-text-field
                    v-model="toDate"
                    label="終了日"
                    type="date"
                    density="compact"
                    hide-details
                    style="min-width: 145px; max-width: 190px"
                    @change="onChangeFilter"
                ></v-text-field>
                <v-text-field
                    v-model="keyword"
                    label="番組名"
                    density="compact"
                    hide-details
                    clearable
                    style="min-width: 160px; max-width: 280px"
                    @keyup.enter="onChangeFilter"
                    @click:clear="onChangeFilter"
                ></v-text-field>
                <v-btn variant="outlined" :loading="isLoading" @click="onChangeFilter">検索</v-btn>
                <span class="text-caption text-grey ml-auto">{{ total }} 件</span>
            </div>

            <v-alert v-if="isLoading === false && items.length === 0" type="info" variant="tonal">録画結果はありません</v-alert>
            <v-expansion-panels v-else v-model="openedSession" variant="accordion">
                <v-expansion-panel v-for="session in items" :key="session.id" :value="session.id" @group:selected="onToggleSession(session, $event.value)">
                    <v-expansion-panel-title>
                        <div class="result-heading">
                            <div class="d-flex flex-wrap align-center ga-2">
                                <v-chip size="small" variant="tonal" :color="statusColor(session.resultStatus)">{{ statusLabel(session.resultStatus) }}</v-chip>
                                <span class="font-weight-medium">{{ session.name || '番組名不明' }}</span>
                                <v-btn v-if="session.recordedId !== undefined" size="x-small" variant="text" @click.stop="openRecorded(session.recordedId)">録画詳細</v-btn>
                            </div>
                            <div class="text-caption text-medium-emphasis mt-1">
                                {{ formatTimestamp(session.scheduledStartAt) }} — {{ formatTimestamp(session.scheduledEndAt) }}
                                <span v-if="session.channelName">・ {{ session.channelName }}</span>
                                <span v-if="session.startReason">・ 開始: {{ reasonLabel(session.startReason) }}</span>
                                <span>・ 終了: {{ reasonLabel(session.endReason) }}</span>
                                <span>・ 再試行 {{ session.retryCount }} 回</span>
                            </div>
                        </div>
                    </v-expansion-panel-title>
                    <v-expansion-panel-text>
                        <v-progress-linear v-if="loadingSessionId === session.id" indeterminate></v-progress-linear>
                        <div v-else-if="detail(session.id) !== undefined">
                            <div class="text-caption mb-2">実録画: {{ formatTimestamp(session.actualStartAt) }} — {{ formatTimestamp(session.actualEndAt) }}</div>
                            <v-alert v-if="session.endReason === 'storage-publish-failed'" type="warning" variant="tonal" density="compact" class="mb-3">
                                録画終了時に保存先への移動が失敗しました。現在の復旧状態は録画詳細・ストレージ画面を確認してください。
                            </v-alert>
                            <v-alert v-if="session.endReason === 'storage-segmented'" type="warning" variant="tonal" density="compact" class="mb-3">
                                保存先障害による分割保全です。継続断片の有無を保存先のマニフェストで確認してください。元TSは分割前の部分です。派生ファイルを作成済みの場合は録画詳細から選択してください。
                                <template v-if="detail(session.id)?.continuation">
                                    <div v-if="detail(session.id)?.continuationReadEnabled && session.state === 'FINISHED'"
                                        class="d-flex flex-wrap ga-2 mt-2">
                                        <v-btn size="small" variant="outlined" :disabled="!canPreview(session.channelId) || sequenceStart(session.id) === undefined"
                                            @click="startFragmentSequence(session)">断片を順番に再生</v-btn>
                                        <v-btn v-if="detail(session.id)?.continuationPrimaryCandidate" size="small" variant="text"
                                            :disabled="!canPreview(session.channelId)" @click="previewFragment(session, 1)">主TSを再生（部分）</v-btn>
                                    </div>
                                    <ContinuationPreview v-if="detail(session.id)?.continuationPreviewEnabled && session.state === 'FINISHED'"
                                        :session-id="session.id" />
                                    <div v-if="detail(session.id)?.continuationReadEnabled" class="text-caption mt-1">
                                        順番再生は未確定・取得不能な断片で停止します。主TSも部分録画であり、取得時に再照合します。
                                    </div>
                                    <div v-for="item in (detail(session.id)?.continuations ?? [detail(session.id)!.continuation!])"
                                        :key="item.folder" class="text-caption mt-2" style="overflow-wrap: anywhere">
                                        <div class="font-weight-medium">断片 {{ item.segmentNo ?? 2 }}</div>
                                        <div>保存先: {{ item.destinationName }}</div>
                                        <div>保全フォルダ: {{ item.folder }}</div>
                                        <div>作成記録: {{ formatTimestamp(item.createdAt) }}</div>
                                        <div>索引状態: {{ item.state === 'closed' ? '終了記録済み' : '要確認（終了記録なし）' }}</div>
                                        <div>実ファイル照合: {{ item.inspection ?
                                            ({present:'所在・サイズ一致（内容未検証）',missing:'見つからない',changed:'記録と不一致',unconfirmed:'終了未確認',unavailable:'確認不能'})[item.inspection]
                                            : '未照合' }}</div>
                                        <div v-if="item.observedSize !== undefined">終了時サイズ: {{ item.observedSize }} bytes</div>
                                        <div v-if="detail(session.id)?.continuationReadEnabled && session.state === 'FINISHED' &&
                                            item.state === 'closed' && item.segmentNo !== undefined" class="d-flex flex-wrap ga-2 mt-2">
                                            <v-btn size="small" variant="outlined" :disabled="!canPreview(session.channelId) || !playbackQueue(session.id).some(r => r.segmentNo === item.segmentNo && r.eligible)"
                                                @click="previewFragment(session, item.segmentNo)">断片 {{ item.segmentNo }} を再生 (MPEG-2)</v-btn>
                                            <v-btn size="small" variant="text" :href="fragmentUrl(session.id, item.segmentNo) + '?isDownload=true'">
                                                断片 {{ item.segmentNo }} のTSを保存</v-btn>
                                        </div>
                                    </div>
                                </template>
                                <div v-else class="text-caption mt-2">永続索引なし、または取得不能。ファイルの存在は未確認です。</div>
                                <div v-if="detail(session.id)?.continuationMergeEnabled" class="mt-3">
                                    <div class="text-caption">
                                        全断片の終了・同一性を検証し、映像と音声だけの派生MKVを作成します。
                                        欠落区間、字幕・データ放送は復元されません。元TSは保持されます。
                                    </div>
                                    <div class="d-flex flex-wrap ga-2 mt-2">
                                        <v-btn size="small" variant="outlined" :loading="mergeBusyId === session.id"
                                            :disabled="mergeStatus[session.id]?.state === 'running' || mergeStatus[session.id]?.state === 'completed' ||
                                                !detail(session.id)?.continuations?.length || detail(session.id)?.continuations?.some(r => r.state !== 'closed')"
                                            @click="startMerge(session.id)">派生ファイル作成</v-btn>
                                        <v-btn size="small" variant="text" :loading="mergeBusyId === session.id"
                                            @click="refreshMerge(session.id)">処理状況を確認</v-btn>
                                    </div>
                                    <div class="text-caption mt-1">
                                        {{ mergeStatus[session.id]?.state === 'running' ? '検証・作成中' :
                                            mergeStatus[session.id]?.state === 'completed' ? '作成済み。録画詳細から派生ファイルを選択してください。' :
                                            mergeStatus[session.id]?.state === 'failed' ? '作成失敗。元TSは保持されています。ログを確認してください。' :
                                            'ジョブ記録未取得（未実行または再起動後）' }}
                                    </div>
                                </div>
                            </v-alert>
                            <v-alert v-if="transportGaps(session.id).length > 0" type="warning" variant="tonal" density="compact" class="mb-3">
                                <div class="font-weight-medium">受信欠落区間 {{ transportGaps(session.id).length }} 件</div>
                                <div v-for="(gap, index) in transportGaps(session.id)" :key="index" class="text-caption">
                                    {{ formatTimestamp(gap.startAt) }} — {{ gap.endAt === undefined ? '復帰未確認' : formatTimestamp(gap.endAt) }}
                                    ({{ gap.endAt === undefined ? '長さ不明' : formatGap(gap.endAt - gap.startAt) }}) ・ {{ reasonLabel(gap.reason) }}
                                </div>
                                <div class="text-caption">接続試行履歴から推定した区間です。TSの実欠落量ではありません。</div>
                            </v-alert>
                            <v-table density="compact" class="attempt-table">
                                <thead>
                                    <tr>
                                        <th>試行</th>
                                        <th>要求</th>
                                        <th>初回データ</th>
                                        <th>終了</th>
                                        <th>理由・エラー</th>
                                        <th>受信系</th>
                                        <th>受信量・位置</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    <tr v-for="attempt in detail(session.id)!.attempts" :key="attempt.id">
                                        <td>{{ attempt.attemptNo }}</td>
                                        <td>{{ formatTimestamp(attempt.requestedAt) }}</td>
                                        <td>{{ formatTimestamp(attempt.firstDataAt) }}</td>
                                        <td>{{ formatTimestamp(attempt.endedAt) }}</td>
                                        <td>
                                            {{ reasonLabel(attempt.closeReason || attempt.errorCode) }}
                                            <div v-if="attempt.errorCode && attempt.errorCode !== attempt.closeReason" class="text-caption text-medium-emphasis">{{ reasonLabel(attempt.errorCode) }}</div>
                                        </td>
                                        <td>
                                            {{ attempt.backendId || '不明' }}
                                            <div v-if="attempt.failoverReason" class="text-caption text-medium-emphasis">{{ attempt.failoverReason }}</div>
                                        </td>
                                        <td>
                                            {{ formatBytes(attempt.bytesReceived) }}
                                            <div v-if="attempt.fileOffsetStart !== undefined" class="text-caption text-medium-emphasis">位置 {{ formatBytes(attempt.fileOffsetStart) }} — {{ attempt.fileOffsetEnd === undefined ? '不明' : formatBytes(attempt.fileOffsetEnd) }}</div>
                                        </td>
                                    </tr>
                                    <tr v-if="detail(session.id)!.attempts.length === 0"><td colspan="7" class="text-medium-emphasis">接続試行なし</td></tr>
                                </tbody>
                            </v-table>
                        </div>
                    </v-expansion-panel-text>
                </v-expansion-panel>
            </v-expansion-panels>
            <v-pagination
                v-if="pageCount > 1"
                v-model="page"
                :length="pageCount"
                :total-visible="isMobile === true ? 3 : 5"
                :show-first-last-page="isMobile === false"
                class="mt-3"
                @update:model-value="fetchData"
            ></v-pagination>
        </v-container>
        <v-dialog :model-value="preview !== null" max-width="980" @update:model-value="value => { if (!value) preview = null; }">
            <v-card v-if="preview !== null">
                <v-card-title class="text-wrap">{{ preview.segmentNo === 1 ? '主TS（部分録画）の再生' : '独立断片 ' + preview.segmentNo + ' の再生' }}</v-card-title>
                <v-card-text>
                    <div class="text-caption mb-2">MPEG-2対応環境向け。時刻は断片内の位置です。手動切替では未確定断片を飛ばせます。自動再生はそこで停止します。欠落区間は復元されず、字幕も受信状態に依存します。</div>
                    <div class="d-flex flex-wrap ga-1 mb-2" aria-label="断片選択">
                        <v-btn v-for="item in playbackQueue(preview.sessionId)" :key="item.segmentNo" size="small"
                            :variant="item.segmentNo === preview.segmentNo ? 'flat' : 'outlined'"
                            :disabled="!item.eligible || item.segmentNo === preview.segmentNo"
                            @click="changeFragment(item.segmentNo)">{{ item.segmentNo === 1 ? '主TS' : '断片 ' + item.segmentNo }}</v-btn>
                    </div>
                    <div v-if="preview.segmentNo === 1" class="text-caption mb-2">主TSは保存先障害前の部分です。正常終了・完全性は確認されていません。</div>
                    <v-checkbox v-model="previewAutoAdvance" label="終了後、次の断片を自動再生" density="compact" hide-details></v-checkbox>
                    <v-alert v-if="previewNotice" type="info" density="compact" variant="tonal" class="mb-2">{{ previewNotice }}</v-alert>
                    <div class="mt-2 mb-3" aria-label="計測済み断片の時間軸">
                        <div class="text-subtitle-2">計測済みの再生時間（放送時刻ではありません）</div>
                        <div class="text-caption mb-1">
                            {{ measuredPosition === null ? '現在位置未確定' : '現在位置 ' + formatMediaSeconds(measuredPosition) }}
                            ／ 計測範囲 {{ formatMediaSeconds(measuredTimeline.totalSec) }}
                            {{ measuredTimeline.complete ? '（全断片の時間を取得）' : '（未計測・欠落あり）' }}
                            <span v-if="measuredTimeline.ranges[0]?.segmentNo === 2">／第2断片起点</span>
                        </div>
                        <div class="d-flex flex-wrap ga-1 mb-2">
                            <v-chip v-for="range in measuredTimeline.ranges" :key="range.segmentNo" size="small" variant="outlined">
                                {{ range.segmentNo === 1 ? '主TS' : '断片 ' + range.segmentNo }} {{ formatMediaSeconds(range.startSec) }}–{{ formatMediaSeconds(range.endSec) }}
                            </v-chip>
                        </div>
                        <div class="d-flex flex-wrap align-center ga-2">
                            <v-text-field v-model="measuredSeekText" label="計測範囲の移動先（秒）" type="number" min="0"
                                :max="measuredTimeline.totalSec" step="0.1" density="compact" hide-details
                                 :disabled="measuredTimeline.totalSec <= 0 || previewFailed || measuredSeekPending" style="min-width: 160px; flex: 1"
                                @keydown.enter.prevent="seekMeasured"></v-text-field>
                            <v-btn variant="outlined" :disabled="!measuredSeekAvailable" @click="seekMeasured">移動して停止</v-btn>
                        </div>
                        <div class="text-caption">変換プレイヤーの動画長を合算します。放送の完全性・全編の復号は保証しません。欠落時間は含みません。</div>
                    </div>
                    <NormalVideo :key="preview.token"
                        :programName="preview.name" :videoSrc="fragmentUrl(preview.sessionId, preview.segmentNo)"
                        playbackType="mpeg2toh264" :fragmentServiceId="preview.serviceId"
                        :fragmentPlaybackToken="preview.token" :fragmentInitialSeek="preview.initialSeek"
                        @fragmentPosition="onFragmentPosition" @fragmentSeekRejected="onFragmentSeekRejected" @fragmentSeekCompleted="onFragmentSeekCompleted"
                        @fragmentEnded="onFragmentEnded" @fragmentError="onFragmentError" />
                    <v-alert v-if="previewFailed" type="warning" variant="tonal" density="compact" class="mt-2">
                        再生に失敗しました。TSの取得状態・対応コーデックをご確認ください。
                    </v-alert>
                </v-card-text>
                <v-card-actions class="flex-wrap">
                    <v-btn variant="outlined" :disabled="preview.previous === undefined" @click="changeFragment(preview.previous)">前の断片</v-btn>
                    <v-btn variant="outlined" :disabled="preview.next === undefined" @click="changeFragment(preview.next)">次の断片</v-btn>
                    <v-spacer></v-spacer><v-btn @click="preview = null">閉じる</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </v-main>
</template>

<script lang="ts">
import TitleBar from '@/components/titleBar/TitleBar.vue';
import NormalVideo from '@/components/video/NormalVideo.vue';
import ContinuationPreview from '@/components/video/ContinuationPreview.vue';
import StreamSupportUtil from '@/util/StreamSupportUtil';
import { buildContinuationPlaybackQueue, decideFragmentAdvance, PlaybackFragment } from '../../../src/util/ContinuationPlaybackQueue';
import { buildMeasuredTimeline, resolveMeasuredSeek, measuredPlaybackPosition, validFragmentDuration, MeasuredTimeline } from '../../../src/util/ContinuationMeasuredTimeline';
import container from '@/model/ModelContainer';
import IRecordingResultsState from '@/model/state/recordingResults/IRecordingResultsState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import IRecordingResultsApiModel from '@/model/api/recordingResults/IRecordingResultsApiModel';
import IScrollPositionState from '@/model/state/IScrollPositionState';
import { ISettingStorageModel } from '@/model/storage/setting/ISettingStorageModel';
import RecordingReasonUtil from '@/util/RecordingReasonUtil';
import { Component, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../api';

@Component({ components: { TitleBar, NormalVideo, ContinuationPreview } })
class RecordingResults extends Vue {
    private static readonly PAGE_SIZE = 30;
    public statusFilter: apid.RecordingResultSession['resultStatus'] | null = null;
    public fromDate: string = '';
    public toDate: string = '';
    public keyword: string = '';
    public page: number = 1;
    public isLoading: boolean = false;
    public openedSession: number | null = null;
    public loadingSessionId: number | null = null;
    public items: apid.RecordingResultSession[] = [];
    public total: number = 0;
    public mergeBusyId: number | null = null;
    public preview: { sessionId: number; segmentNo: number; serviceId: number; name: string; token: number; queue: PlaybackFragment[]; initialSeek: { offsetSec: number; durationSec: number } | null; previous?: number; next?: number } | null = null;
    public previewFailed = false;
    public previewAutoAdvance = false;
    public previewNotice = '';
    private previewGeneration = 0;
    private measuredDurations: Partial<Record<number, number>> = {};
    private measuredLocalPosition: number | null = null;
    public measuredSeekText = '';
    public measuredSeekPending = false;
    private measuredSeekRejected = false;

    public get measuredTimeline(): MeasuredTimeline {
        const current = this.preview;
        const latest = current === null ? [] : this.playbackQueue(current.sessionId);
        const queue = current?.queue.map(item => ({ ...item, eligible: item.eligible &&
            latest.some(r => r.segmentNo === item.segmentNo && r.eligible) })) ?? [];
        return buildMeasuredTimeline(queue, this.measuredDurations, current?.queue[0]?.eligible ? 1 : 2);
    }

    public get measuredPosition(): number | null {
        return this.preview === null || this.measuredLocalPosition === null ? null :
            measuredPlaybackPosition(this.measuredTimeline, this.preview.segmentNo, this.measuredLocalPosition);
    }

    public get measuredSeekAvailable(): boolean {
        return this.preview !== null && !this.previewFailed && !this.measuredSeekPending && !this.measuredSeekRejected && this.measuredSeekText.trim() !== '' &&
            resolveMeasuredSeek(this.measuredTimeline, Number(this.measuredSeekText)) !== null;
    }

    public formatMediaSeconds(seconds: number): string {
        const whole = Math.floor(seconds);
        const minutes = Math.floor(whole / 60);
        return minutes + ':' + String(whole % 60).padStart(2, '0');
    }

    public onFragmentPosition(token: number, duration: number | null, position: number): void {
        const current = this.preview;
        if (current === null || current.token !== token || this.previewFailed || this.measuredSeekRejected || this.measuredSeekPending) return;
        if (validFragmentDuration(duration)) this.measuredDurations[current.segmentNo] = duration;
        else delete this.measuredDurations[current.segmentNo];
        this.measuredLocalPosition = Number.isFinite(position) && position >= 0 ? position : null;
    }

    public onFragmentSeekRejected(token: number): void {
        const current = this.preview;
        if (current === null || current.token !== token) return;
        this.previewAutoAdvance = false;
        this.measuredSeekPending = false;
        this.measuredSeekRejected = true;
        this.measuredLocalPosition = null;
        this.previewNotice = '再読込した断片の時間または移動先を確認できないため、移動を中止しました。';
        delete this.measuredDurations[current.segmentNo];
    }

    public onFragmentSeekCompleted(token: number): void {
        if (this.preview?.token !== token || !this.measuredSeekPending) return;
        this.measuredSeekPending = false;
        this.previewNotice = '移動先を確認しました。停止中です。';
    }

    public seekMeasured(): void {
        if (!this.measuredSeekAvailable || this.preview === null) return;
        const current = this.preview;
        const target = resolveMeasuredSeek(this.measuredTimeline, Number(this.measuredSeekText));
        const session = this.items.find(item => item.id === current.sessionId);
        if (target === null || !session) return;
        this.previewFragment(session, target.segmentNo, false, current.queue, target);
    }

    public playbackQueue(sessionId: number): PlaybackFragment[] {
        const detail = this.detail(sessionId);
        if (detail?.continuationReadEnabled !== true) return [];
        return buildContinuationPlaybackQueue(detail.continuations ?? [], detail.continuationPrimaryCandidate === true);
    }

    public sequenceStart(sessionId: number): number | undefined {
        const queue = this.playbackQueue(sessionId);
        if (queue[0]?.eligible) return 1;
        return queue[1]?.eligible ? 2 : undefined;
    }

    public startFragmentSequence(session: apid.RecordingResultSession): void {
        const first = this.sequenceStart(session.id);
        if (first === undefined) return;
        this.previewFragment(session, first, true);
        if (this.preview?.sessionId === session.id && this.preview.segmentNo === first && first === 2)
            this.previewNotice = '主TSの同一性確認候補がないため、第2断片から開始します。';
    }

    public onFragmentError(token: number): void {
        if (this.preview?.token !== token) return;
        this.previewFailed = true;
        this.measuredSeekPending = false;
        this.measuredLocalPosition = null;
        delete this.measuredDurations[this.preview.segmentNo];
        this.previewAutoAdvance = false;
        this.previewNotice = '取得・再生エラーのため自動再生を停止しました。';
    }

    public onFragmentEnded(token: number): void {
        const current = this.preview;
        if (current === null || current.token !== token) return;
        // Keep the original sequence. New evidence can revoke eligibility, but
        // never silently expand the automatic sequence after playback starts.
        const latest = this.playbackQueue(current.sessionId);
        const queue = current.queue.map(item => ({ ...item, eligible: item.eligible &&
            latest.some(value => value.segmentNo === item.segmentNo && value.eligible) }));
        const decision = decideFragmentAdvance(queue, current.segmentNo, this.previewAutoAdvance, true, this.previewFailed);
        if (decision.kind === 'next') {
            const session = this.items.find(item => item.id === current.sessionId);
            if (session) this.previewFragment(session, decision.segmentNo, true, queue);
            if (this.preview?.token === token) {
                this.previewAutoAdvance = false;
                this.previewNotice = '断片の確認情報が変化したため自動再生を停止しました。';
            }
        } else if (decision.kind === 'stopped' && this.previewAutoAdvance) {
            this.previewAutoAdvance = false;
            this.previewNotice = '断片の確認情報が変化したため自動再生を停止しました。';
        } else if (decision.kind === 'blocked' || decision.kind === 'finished') {
            this.previewAutoAdvance = false;
            this.previewNotice = decision.kind === 'blocked'
                ? '次の断片は未確認のため停止しました。後の断片を見る場合は手動で選択してください。'
                : '選択範囲の最後の断片まで再生しました。';
        }
    }

    public canPreview(channelId: number): boolean {
        const sid = channelId % 100000;
        return Number.isSafeInteger(channelId) && channelId > 0 && sid > 0 && sid <= 65535 &&
            StreamSupportUtil.isMpeg2ToH264Supported();
    }

    public fragmentUrl(sessionId: number, segmentNo: number): string {
        return `./api/recording-results/${sessionId}/continuations/${segmentNo}`;
    }

    public previewFragment(session: apid.RecordingResultSession, segmentNo: number, autoAdvance = false,
        sequenceQueue?: PlaybackFragment[], initialSeek?: { offsetSec: number; durationSec: number }): void {
        const detail = this.detail(session.id);
        const ordinals = this.playbackQueue(session.id).filter(item => item.eligible).map(item => item.segmentNo);
        const index = ordinals.indexOf(segmentNo);
        if (session.state !== 'FINISHED' || detail?.continuationReadEnabled !== true || index < 0 || !this.canPreview(session.channelId)) return;
        if (this.preview?.sessionId !== session.id) {
            this.measuredDurations = {};
            this.measuredSeekText = '';
        }
        this.measuredLocalPosition = null;
        this.previewFailed = false;
        this.previewAutoAdvance = autoAdvance;
        this.measuredSeekPending = initialSeek !== undefined;
        this.measuredSeekRejected = false;
        this.previewNotice = initialSeek === undefined ? '' : '移動先の断片を再読込して確認しています。';
        this.preview = { sessionId: session.id, segmentNo, token: ++this.previewGeneration,
            queue: sequenceQueue ?? this.playbackQueue(session.id), initialSeek: initialSeek ?? null, serviceId: session.channelId % 100000,
            name: (session.name ?? '分割録画') + ' 断片 ' + segmentNo,
            previous: ordinals[index - 1], next: ordinals[index + 1] };
    }

    public changeFragment(segmentNo: number | undefined): void {
        if (segmentNo === undefined || this.preview === null) return;
        const session = this.items.find(item => item.id === this.preview?.sessionId);
        if (session) this.previewFragment(session, segmentNo, this.previewAutoAdvance);
    }
    public mergeStatus: Record<number, apid.ContinuationMergeStatus | undefined> = {};
    private recordingResultsState: IRecordingResultsState = container.get<IRecordingResultsState>('IRecordingResultsState');
    private recordingResultsApiModel: IRecordingResultsApiModel = container.get<IRecordingResultsApiModel>('IRecordingResultsApiModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private scrollState: IScrollPositionState = container.get<IScrollPositionState>('IScrollPositionState');
    private setting: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    public statusOptions = [
        { title: '完了', value: 'completed' },
        { title: '一部欠落', value: 'partial' },
        { title: '失敗', value: 'failed' },
        { title: '中止', value: 'canceled' },
    ];

    get isMobile(): boolean {
        return this.$vuetify.display.smAndDown;
    }

    get pageCount(): number {
        return Math.ceil(this.total / RecordingResults.PAGE_SIZE);
    }

    public mounted(): void {
        void this.fetchData();
    }

    public onChangeFilter(): void {
        this.page = 1;
        void this.fetchData();
    }

    public async fetchData(): Promise<void> {
        this.isLoading = true;
        try {
            await this.recordingResultsState.fetch({
                result: this.statusFilter ?? undefined,
                from: this.fromDate ? new Date(`${this.fromDate}T00:00:00`).getTime() : undefined,
                to: this.toDate ? new Date(`${this.toDate}T23:59:59.999`).getTime() : undefined,
                keyword: this.keyword.trim() || undefined,
                isHalfWidth: this.setting.getSavedValue().isHalfWidthDisplayed,
                offset: (this.page - 1) * RecordingResults.PAGE_SIZE,
                limit: RecordingResults.PAGE_SIZE,
            });
            this.items = this.recordingResultsState.getItems();
            this.total = this.recordingResultsState.getTotal();
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: '録画結果の取得に失敗しました' });
        } finally {
            this.isLoading = false;
            await this.scrollState.emitDoneGetData();
        }
    }

    public async onToggleSession(session: apid.RecordingResultSession, isOpen: boolean): Promise<void> {
        if (isOpen !== true || this.recordingResultsState.getDetail(session.id) !== undefined) return;
        this.loadingSessionId = session.id;
        try {
            await this.recordingResultsState.fetchDetail(session.id);
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: '接続試行の取得に失敗しました' });
        } finally {
            this.loadingSessionId = null;
        }
    }

    public async startMerge(sessionId: number): Promise<void> {
        if (this.mergeBusyId !== null) return;
        this.mergeBusyId = sessionId;
        try { this.mergeStatus[sessionId] = await this.recordingResultsApiModel.startContinuationMerge(sessionId); }
        catch (err) { console.error(err); this.snackbarState.open({color:'error',text:'分割保全の作成を開始できませんでした'}); }
        finally { this.mergeBusyId = null; }
    }

    public async refreshMerge(sessionId: number): Promise<void> {
        if (this.mergeBusyId !== null) return;
        this.mergeBusyId = sessionId;
        try { this.mergeStatus[sessionId] = await this.recordingResultsApiModel.getContinuationMergeStatus(sessionId); }
        catch (err) { console.error(err); this.snackbarState.open({color:'error',text:'処理状況を取得できませんでした'}); }
        finally { this.mergeBusyId = null; }
    }

    public detail(id: number): apid.RecordingResultDetail | undefined {
        return this.recordingResultsState.getDetail(id);
    }
    public statusLabel(status: apid.RecordingResultSession['resultStatus']): string {
        switch (status) {
            case 'completed':
                return '完了';
            case 'partial':
                return '一部欠落';
            case 'failed':
                return '失敗';
            case 'canceled':
                return '中止';
            default:
                return '不明';
        }
    }
    public statusColor(status: apid.RecordingResultSession['resultStatus']): string {
        return status === 'completed' ? 'success' : status === 'partial' ? 'warning' : status === 'failed' ? 'error' : 'grey';
    }
    public reasonLabel(reason: string | undefined): string {
        return RecordingReasonUtil.getReasonLabel(reason);
    }
    public transportGaps(id: number): apid.RecordingTransportGap[] {
        return RecordingReasonUtil.getTransportGaps(this.detail(id)?.attempts ?? []);
    }
    public formatGap(ms: number): string {
        return `${(Math.max(0, ms) / 1000).toFixed(2)} 秒`;
    }
    public formatTimestamp(value: number | undefined): string {
        return typeof value !== 'number' || !Number.isFinite(value) ? '—' : new Date(value).toLocaleString('ja-JP');
    }
    public formatBytes(value: number): string {
        return typeof value !== 'number' || !Number.isFinite(value) ? '不明' : `${(value / 1024 / 1024).toFixed(1)} MiB`;
    }
    public openRecorded(recordedId: apid.RecordedId): void {
        void this.$router.push(`/recorded/detail/${recordedId}`);
    }
}

export default toNative(RecordingResults);
</script>

<style lang="sass" scoped>
.result-heading
    min-width: 0
    width: 100%
.attempt-table
    overflow-x: auto
</style>
