<template>
    <div class="edcb-activity-widget px-4 pb-3" data-testid="edcb-activity-widget">
        <WidgetStatus v-if="status !== 'ready'" :state="status" :message="message"></WidgetStatus>
        <template v-else>
            <div class="d-flex flex-wrap align-center ga-2 mb-2">
                <v-chip size="small" variant="flat" :color="statusView.color" :prepend-icon="statusView.icon">{{ statusView.label }}</v-chip>
                <span v-if="isStale === true" class="text-caption text-error" role="status">更新できません (前回の内容を表示中)</span>
                <span v-else-if="activity !== null && activity.watching === false" class="text-caption text-warning" role="status">通知を受け取れていません</span>
            </div>

            <div v-if="recentView !== null" class="mb-2" data-testid="edcb-recent-widget">
                <v-chip size="small" variant="tonal" :color="recentView.color" :prepend-icon="recentView.hasProblem === true ? 'mdi-alert-circle-outline' : 'mdi-check-circle-outline'">
                    {{ recentView.text }}
                </v-chip>
                <ul v-if="activity !== null && activity.recent !== null && activity.recent.items.length > 0" class="recent-list mt-1">
                    <li v-for="item in activity.recent.items.slice(0, 3)" :key="item.id" class="recent-item">
                        <v-chip size="x-small" variant="flat" :color="item.level === 'error' ? 'error' : 'warning'" class="flex-shrink-0">{{ item.statusLabel }}</v-chip>
                        <span class="recent-title">{{ item.title }}</span>
                    </li>
                </ul>
            </div>

            <div v-for="item in tuners" :key="item.tuner.tunerId" class="tuner-row mb-2">
                <div class="d-flex flex-wrap align-center ga-2">
                    <v-chip size="x-small" variant="flat" :color="item.view.stateColor">{{ item.view.stateLabel }}</v-chip>
                    <span class="tuner-name text-body-2">{{ item.view.name }}</span>
                </div>
                <div v-if="item.view.programText !== null" class="text-body-2 ml-1 mt-1">{{ item.view.programText }}</div>
                <div class="text-caption ml-1" :class="item.view.hasQualityIssue === true ? 'text-warning' : 'text-medium-emphasis'">{{ item.view.qualityText }}</div>
            </div>
            <div v-if="tuners.length === 0" class="text-body-2 text-medium-emphasis mb-2">いま録画・EPG 取得をしているチューナーはありません</div>

            <ul v-if="events.length > 0" class="event-list">
                <li v-for="event in events" :key="event.count" class="event-item" :class="`level-${event.level}`">
                    <v-chip size="x-small" variant="flat" :color="describeColor(event.level)" class="flex-shrink-0">{{ event.kind }}</v-chip>
                    <span class="event-message">{{ event.message }}</span>
                    <span class="event-time text-caption text-medium-emphasis flex-shrink-0">{{ formatTime(event.time) }}</span>
                </li>
            </ul>
            <div v-else class="text-caption text-medium-emphasis">通知はまだありません</div>
        </template>
    </div>
</template>

<script lang="ts">
import WidgetStatus from '@/components/dashboard/widgets/WidgetStatus.vue';
import container from '@/model/ModelContainer';
import IEdcbApiModel from '@/model/api/edcb/IEdcbApiModel';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import {
    describeEdcbEventColor,
    describeEdcbRecentSummary,
    EdcbRecentSummaryView,
    describeEdcbServerStatus,
    describeEdcbTuner,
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
import { Component, Prop, Vue, toNative } from 'vue-facing-decorator';
import * as apid from '../../../../../api';
import { EdcbActivitySettings } from './widgetSettings';

interface TunerRow {
    tuner: apid.EdcbActivityTuner;
    view: EdcbTunerView;
}

/**
 * EDCB の状況ウィジェット: EDCB の動作状況 (待機中 / 録画中 / EPG 取得中)、起動中のチューナー、
 * 最近の通知 (チューナーのオープン失敗などの失敗は赤) を出す。予約画面の「EDCB の状況」と同じ情報。
 * edcb.allowControl が true でないときは「利用できません」を出し、EDCB へは取りに行かない。
 * 取得に失敗したら前回の内容を残して知らせ、開いたあとに起きた失敗はスナックバーでも知らせる。
 * 非表示のタブでは更新しない
 */
@Component({
    components: {
        WidgetStatus,
    },
})
class EdcbActivityWidget extends Vue {
    @Prop({ required: true })
    public settings!: EdcbActivitySettings;

    public status: 'loading' | 'ready' | 'disabled' | 'error' = 'loading';
    public message: string = '';
    public activity: apid.EdcbActivity | null = null;
    public isStale: boolean = false;

    private apiModel: IEdcbApiModel = container.get<IEdcbApiModel>('IEdcbApiModel');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private timer: ReturnType<typeof setInterval> | null = null;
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

    /** 画面に出す通知 (新しい順。予約情報の更新など目立たないものは出さない) */
    get events(): apid.EdcbActivityEvent[] {
        return selectEdcbActivityEvents(this.activity?.events ?? [], false, this.settings.limit);
    }

    public describeColor(level: apid.EdcbActivityEvent['level']): string {
        return describeEdcbEventColor(level);
    }

    public formatTime(millis: number): string {
        return formatEdcbEventTime(millis);
    }

    public async created(): Promise<void> {
        if (isOfflineStartup() === true) {
            this.status = 'disabled';
            this.message = 'オフラインのため表示できません';

            return;
        }
        try {
            if (shouldShowEdcbActivity(await this.apiModel.getStatus()) === false) {
                this.status = 'disabled';
                this.message = 'EDCB の操作が許可されていません (config.yml の edcb.ctrlUrl)';

                return;
            }
        } catch (err) {
            console.error(err);
            this.status = 'error';
            this.message = '取得できませんでした';

            return;
        }
        await this.refresh();
        this.timer = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden === true) return;
            void this.refresh();
        }, EDCB_ACTIVITY_POLL_MS);
    }

    public beforeUnmount(): void {
        if (this.timer !== null) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    /**
     * 動作状況を取り直す。最初の取得に失敗したら取得失敗を出し、あとの失敗は前回の内容を残して知らせる
     */
    private async refresh(): Promise<void> {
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
            this.status = 'ready';
        } catch (err) {
            console.error(err);
            if (this.activity === null) {
                this.status = 'error';
                this.message = 'EDCB の状況を取得できませんでした';
            } else {
                this.isStale = true;
            }
        } finally {
            this.loading = false;
        }
    }
}

export default toNative(EdcbActivityWidget);
</script>

<style lang="sass" scoped>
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
</style>
