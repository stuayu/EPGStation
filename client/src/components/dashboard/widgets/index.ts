import type { Component } from 'vue';
import ContinueWatchingWidget from './ContinueWatchingWidget.vue';
import EdcbActivityWidget from './EdcbActivityWidget.vue';
import FeaturedProgramsWidget from './FeaturedProgramsWidget.vue';
import ToruRankingWidget from './ToruRankingWidget.vue';
import FollowedSeriesWidget from './FollowedSeriesWidget.vue';
import MissingEpisodesWidget from './MissingEpisodesWidget.vue';
import OnAirProgramsWidget from './OnAirProgramsWidget.vue';
import QuickAccessWidget from './QuickAccessWidget.vue';
import RecentRecordingsWidget from './RecentRecordingsWidget.vue';
import RecordingWidget from './RecordingWidget.vue';
import ReserveConflictsWidget from './ReserveConflictsWidget.vue';
import ReservesWidget from './ReservesWidget.vue';
import SavedSearchesWidget from './SavedSearchesWidget.vue';
import NewProgramsWidget from './NewProgramsWidget.vue';
import SectionWidget from './SectionWidget.vue';
import StorageWidget from './StorageWidget.vue';
import SystemStatusWidget from './SystemStatusWidget.vue';
import UpcomingProgramsWidget from './UpcomingProgramsWidget.vue';
import ViewRankingWidget from './ViewRankingWidget.vue';
import { DashboardWidgetKind } from './widgetSettings';

/**
 * 種別ごとの描画コンポーネント。
 * 新しいウィジェットはここへ 1 行足し、widgetSettings.ts のスキーマと既定値を揃える。
 */
export const DASHBOARD_WIDGET_COMPONENTS: { [K in DashboardWidgetKind]: Component } = {
    continueWatching: ContinueWatchingWidget,
    featuredPrograms: FeaturedProgramsWidget,
    toruRanking: ToruRankingWidget,
    recording: RecordingWidget,
    recentRecordings: RecentRecordingsWidget,
    reserves: ReservesWidget,
    reserveConflicts: ReserveConflictsWidget,
    storage: StorageWidget,
    missingEpisodes: MissingEpisodesWidget,
    followedSeries: FollowedSeriesWidget,
    section: SectionWidget,
    quickAccess: QuickAccessWidget,
    systemStatus: SystemStatusWidget,
    edcbActivity: EdcbActivityWidget,
    onAirPrograms: OnAirProgramsWidget,
    upcomingPrograms: UpcomingProgramsWidget,
    savedSearches: SavedSearchesWidget,
    newPrograms: NewProgramsWidget,
    viewRanking: ViewRankingWidget,
};

/**
 * 種別の表示名 (枠の既定タイトル)。見出し・区切り線は自前の見出しを持つため空
 */
export const DASHBOARD_WIDGET_TITLES: { [K in DashboardWidgetKind]: string } = {
    continueWatching: '視聴を再開',
    featuredPrograms: '注目の番組',
    toruRanking: '人気番組ランキング',
    recording: '録画中',
    recentRecordings: '最近の録画',
    reserves: '録画予約',
    reserveConflicts: '予約競合',
    storage: 'ストレージ',
    missingEpisodes: '録り逃しアラート',
    followedSeries: 'フォロー中シリーズ',
    section: '',
    quickAccess: 'クイックアクセス',
    systemStatus: 'システムステータス',
    edcbActivity: 'EDCB の状況',
    onAirPrograms: '放映中の番組',
    upcomingPrograms: '放送予定の番組',
    savedSearches: '保存した検索',
    newPrograms: '新番組',
    viewRanking: '視聴数ランキング',
};
