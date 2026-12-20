<template>
    <v-card v-if="visible === true" variant="outlined" class="edcb-activity-card" data-testid="edcb-activity">
        <v-card-title class="text-subtitle-1 d-flex flex-wrap align-center ga-2">
            <span>EDCB の状況</span>
            <v-chip size="small" variant="flat" :color="statusView.color" :prepend-icon="statusView.icon">{{ statusView.label }}</v-chip>
            <v-spacer></v-spacer>
            <span v-if="isStale === true" class="text-caption text-error" role="status">更新できません (前回の内容を表示中)</span>
            <v-btn
                size="small"
                variant="text"
                :disabled="epgCapBusy === true || (activity !== null && activity.serverStatus === 'epgcap')"
                aria-label="EDCB に EPG 取得を要求"
                v-on:click="isEpgCapOpen = true"
            >
                {{ activity !== null && activity.serverStatus === 'epgcap' ? 'EPG 取得中' : 'EPG を取得' }}
            </v-btn>
        </v-card-title>
        <v-card-text>
            <div v-if="activity !== null && activity.watching === false" class="text-caption text-warning mb-2" role="status">
                EDCB の通知を受け取れていません。録画の開始・終了やエラーが表示に遅れる、または欠ける場合があります
            </div>

            <!-- 直近 24 時間の録画結果 (失敗・注意があれば新しいものを数件) -->
            <div v-if="recentView !== null" class="mb-3" data-testid="edcb-recent">
                <v-chip size="small" variant="tonal" :color="recentView.color" :prepend-icon="recentView.hasProblem === true ? 'mdi-alert-circle-outline' : 'mdi-check-circle-outline'">
                    {{ recentView.text }}
                </v-chip>
                <ul v-if="activity !== null && activity.recent !== null && activity.recent.items.length > 0" class="recent-list mt-1">
                    <li v-for="item in activity.recent.items" :key="item.id" class="recent-item" :class="`level-${item.level}`">
                        <v-chip size="x-small" variant="flat" :color="item.level === 'error' ? 'error' : 'warning'" class="flex-shrink-0">{{ item.statusLabel }}</v-chip>
                        <span class="recent-title">{{ item.title }}</span>
                    </li>
                </ul>
            </div>

            <!-- 起動中のチューナー (録画・EPG 取得をしている EDCB の子プロセス) -->
            <div v-if="tuners.length > 0" class="mb-3">
                <div v-for="item in tuners" :key="item.tuner.tunerId" class="tuner-row mb-2">
                    <div class="d-flex flex-wrap align-center ga-2">
                        <v-chip size="x-small" variant="flat" :color="item.view.stateColor">{{ item.view.stateLabel }}</v-chip>
                        <span class="tuner-name text-body-2">{{ item.view.name }}</span>
                    </div>
                    <div v-if="item.view.programText !== null" class="text-body-2 ml-1 mt-1">{{ item.view.programText }}</div>
                    <div class="text-caption ml-1" :class="item.view.hasQualityIssue === true ? 'text-warning' : 'text-medium-emphasis'">{{ item.view.qualityText }}</div>
                </div>
            </div>
            <div v-else-if="activity !== null" class="text-body-2 text-medium-emphasis mb-3">いま録画・EPG 取得をしているチューナーはありません</div>

            <!-- EDCB から受けた通知 (チューナーのオープン失敗などのメッセージ。失敗は赤) -->
            <div class="d-flex align-center mb-1">
                <div class="text-caption text-medium-emphasis">最近の通知</div>
                <v-spacer></v-spacer>
                <v-switch v-model="showMinor" density="compact" hide-details color="primary" label="予約情報の更新も表示" class="minor-switch"></v-switch>
            </div>
            <div v-if="events.length === 0" class="text-body-2 text-medium-emphasis">通知はまだありません</div>
            <ul v-else class="event-list">
                <li v-for="event in events" :key="event.count" class="event-item" :class="`level-${event.level}`">
                    <v-chip size="x-small" variant="flat" :color="describeColor(event.level)" class="flex-shrink-0">{{ event.kind }}</v-chip>
                    <span class="event-message">{{ event.message }}</span>
                    <span class="event-time text-caption text-medium-emphasis flex-shrink-0">{{ formatTime(event.time) }}</span>
                </li>
            </ul>
            <v-btn v-if="hasMoreEvents === true" size="small" variant="text" v-on:click="showAllEvents = true">すべて表示</v-btn>
        </v-card-text>

        <!-- EPG 取得の確認 -->
        <v-dialog v-model="isEpgCapOpen" max-width="420">
            <v-card>
                <v-card-title class="text-subtitle-1">EDCB に EPG を取得させますか?</v-card-title>
                <v-card-text class="text-body-2">EDCB に EPG の取得を開始させます。録画中のチューナーがあるときは、空いているチューナーで取得されます。</v-card-text>
                <v-card-actions>
                    <v-spacer></v-spacer>
                    <v-btn variant="text" :disabled="epgCapBusy === true" v-on:click="isEpgCapOpen = false">キャンセル</v-btn>
                    <v-btn color="primary" variant="text" :loading="epgCapBusy === true" :disabled="epgCapBusy === true" v-on:click="onEpgCap">取得する</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </v-card>
</template>

<script lang="ts">
import container from '@/model/ModelContainer';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import {
    describeEdcbControlError,
    describeEdcbEventColor,
    describeEdcbRecentSummary,
    EdcbRecentSummaryView,
    describeEdcbServerStatus,
    describeEdcbTuner,
    EDCB_ACTIVITY_EVENT_LIMIT,
    EDCB_ACTIVITY_POLL_MS,
    EdcbServerStatusView,
    EdcbTunerView,
    findNewEdcbErrorEvents,
    formatEdcbEventTime,
    maxEdcbEventCount,
    selectEdcbActivityEvents,
    shouldShowEdcbActivity,
} from '@/util/EdcbViewUtil';
import { isOfflineStartup } from '@/util/OfflineStartup';
import { Component, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../api';

interface TunerRow {
    tuner: apid.EdcbActivityTuner;
    view: EdcbTunerView;
}

/**
 * 予約画面に出す「EDCB の状況」。EDCB の動作状況 (待機中 / 録画中 / EPG 取得中)、いま録画・EPG 取得をしている
 * チューナー (番組名・ドロップ・スクランブル・信号レベル)、EDCB から受けた通知 (録画の開始・終了、
 * チューナーのオープン失敗などのメッセージ) を一定間隔で更新して出す。
 * edcb.allowControl が true のときだけ出す。取得に失敗したら前回の内容を残して「更新できません」を出し、
 * 画面を開いたあとに起きた失敗の通知はスナックバーでも知らせる。非表示のタブでは更新しない
 */
@Component({})
class EdcbActivityCard extends Vue {
    private apiModel: IEdcbApiModel = container.get<IEdcbApiModel>('IEdcbApiModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');

    public visible: boolean = false;
    public activity: apid.EdcbActivity | null = null;
    /** 最新の取得に失敗しているか (前回の内容は残す) */
    public isStale: boolean = false;
    public showMinor: boolean = false;
    public showAllEvents: boolean = false;
    public isEpgCapOpen: boolean = false;
    public epgCapBusy: boolean = false;

    private timer: ReturnType<typeof setInterval> | null = null;
    /** これまでに見た通知の最大カウンタ (null = 初回。画面を開く前の失敗は知らせない) */
    private lastCount: number | null = null;
    private loading: boolean = false;

    get statusView(): EdcbServerStatusView {
        return describeEdcbServerStatus(this.activity?.serverStatus ?? 'unknown');
    }

    get recentView(): EdcbRecentSummaryView | null {
        return describeEdcbRecentSummary(this.activity?.recent);
    }

    get tuners(): TunerRow[] {
        return (this.activity?.tuners ?? []).map(tuner => ({ tuner, view: describeEdcbTuner(tuner) }));
    }

    /** 画面に出す通知 (新しい順。目立たないものは設定で) */
    get events(): apid.EdcbActivityEvent[] {
        const limit = this.showAllEvents === true ? Number.MAX_SAFE_INTEGER : EDCB_ACTIVITY_EVENT_LIMIT;

        return selectEdcbActivityEvents(this.activity?.events ?? [], this.showMinor, limit);
    }

    get hasMoreEvents(): boolean {
        if (this.showAllEvents === true) return false;

        return selectEdcbActivityEvents(this.activity?.events ?? [], this.showMinor, Number.MAX_SAFE_INTEGER).length > EDCB_ACTIVITY_EVENT_LIMIT;
    }

    public describeColor(level: apid.EdcbActivityEvent['level']): string {
        return describeEdcbEventColor(level);
    }

    public formatTime(millis: number): string {
        return formatEdcbEventTime(millis);
    }

    public async mounted(): Promise<void> {
        if (isOfflineStartup() === true) return;
        try {
            if (shouldShowEdcbActivity(await this.apiModel.getStatus()) === false) return;
        } catch (err) {
            console.error(err);

            return;
        }
        await this.refresh(true);
        if (this.visible === false) return;
        this.timer = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden === true) return;
            void this.refresh(false);
        }, EDCB_ACTIVITY_POLL_MS);
    }

    /**
     * EDCB に EPG 取得を要求する。成功・失敗はスナックバーで知らせ、状況はすぐ取り直す
     */
    public async onEpgCap(): Promise<void> {
        if (this.epgCapBusy === true) return;
        this.epgCapBusy = true;
        try {
            await this.apiModel.requestControlEpgCap();
            this.isEpgCapOpen = false;
            this.snackbarState.open({ text: 'EPG 取得を要求しました' });
            await this.refresh(false);
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: describeEdcbControlError(err).message });
        } finally {
            this.epgCapBusy = false;
        }
    }

    public beforeUnmount(): void {
        if (this.timer !== null) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    /**
     * 動作状況を取り直す。最初の取得に失敗したら欄を出さず、あとの失敗は前回の内容を残して知らせる
     * @param isFirst: boolean 最初の取得か
     */
    private async refresh(isFirst: boolean): Promise<void> {
        if (this.loading === true) return;
        this.loading = true;
        try {
            const activity = await this.apiModel.getControlActivity();
            for (const event of findNewEdcbErrorEvents(activity.events, this.lastCount).slice(0, 3)) {
                this.snackbarState.open({ color: 'error', text: `EDCB: ${event.message}` });
            }
            this.lastCount = maxEdcbEventCount(activity.events);
            this.activity = activity;
            this.isStale = false;
            this.visible = true;
        } catch (err) {
            console.error(err);
            if (isFirst === true) {
                this.visible = false;
            } else {
                this.isStale = true;
            }
        } finally {
            this.loading = false;
        }
    }
}

export default toNative(EdcbActivityCard);
</script>

<style lang="sass" scoped>
.edcb-activity-card
    max-width: 100%

.tuner-name
    word-break: break-all

.recent-list
    list-style: none
    padding: 0
    margin: 0

.recent-item
    display: flex
    flex-wrap: wrap
    align-items: center
    gap: 4px 8px
    padding: 2px 0

.recent-title
    min-width: 0
    overflow-wrap: anywhere
    font-size: 0.8125rem

.event-list
    list-style: none
    padding: 0
    margin: 0

.event-item
    display: flex
    flex-wrap: wrap
    align-items: center
    gap: 4px 8px
    padding: 4px 0
    border-top: 1px solid rgba(128, 128, 128, 0.2)

    &.level-error .event-message
        color: rgb(var(--v-theme-error))
        font-weight: 500

    &.level-warn .event-message
        color: rgb(var(--v-theme-warning))

.event-message
    flex: 1 1 12em
    min-width: 0
    overflow-wrap: anywhere
    font-size: 0.875rem

.minor-switch
    flex: 0 0 auto
    :deep(.v-label)
        font-size: 0.75rem
</style>
