import { DASHBOARD_DEVICES, DASHBOARD_WIDGET_TYPES } from './DashboardLayoutTypes';
import type { DashboardDevice, DashboardWidgetType, WidgetSettings } from './DashboardLayoutTypes';

export interface WidgetSize {
    w: number;
    h: number;
}
export type WidgetDeviceSizes = Record<DashboardDevice, WidgetSize>;
export type WidgetSettingsMigration = (settings: WidgetSettings) => WidgetSettings;

export interface DashboardWidgetDefinition {
    type: DashboardWidgetType;
    name: string;
    description: string;
    icon: string;
    category: string;
    component: string;
    settingsComponent: string;
    defaultSettings: WidgetSettings;
    defaultSize: WidgetDeviceSizes;
    minSize: WidgetDeviceSizes;
    maxSize: WidgetDeviceSizes;
    devices: readonly DashboardDevice[];
    featureFlags: readonly string[];
    permissions: readonly string[];
    multiple: boolean;
    settingsSchemaVersion: number;
    migrateSettings: (fromVersion: number, settings: WidgetSettings) => WidgetSettings | null;
}

const sizes = (desktop: WidgetSize, tablet: WidgetSize, mobile: WidgetSize): WidgetDeviceSizes => ({
    desktop,
    tablet,
    mobile,
});
const names: Record<DashboardWidgetType, [string, string, string, string]> = {
    continueWatching: ['視聴を再開', '視聴途中の録画を再開します', 'mdi-play-circle', '録画'],
    featuredPrograms: ['注目の番組', '条件に合う注目番組を表示します', 'mdi-star', '番組'],
    toruRanking: ['人気番組ランキング', '人気番組をランキング表示します', 'mdi-fire', '番組'],
    recording: ['録画中', '録画中の番組を表示します', 'mdi-record-rec', '録画'],
    recentRecordings: ['最近の録画', '最近録画した番組を表示します', 'mdi-history', '録画'],
    reserves: ['録画予約', '録画予約を表示します', 'mdi-calendar-clock', '予約'],
    reserveConflicts: ['予約競合', '競合している録画予約を表示します', 'mdi-alert', '予約'],
    onAirPrograms: ['放送中の番組', '現在放送中の番組を表示します', 'mdi-television-play', '番組'],
    upcomingPrograms: ['放送予定の番組', '放送予定の番組を表示します', 'mdi-calendar', '番組'],
    newPrograms: ['新番組', '放送予定の新番組を表示し、ルールの下書きを作れます', 'mdi-new-box', '番組'],
    storage: ['ストレージ', '録画ストレージの使用状況を表示します', 'mdi-harddisk', 'システム'],
    missingEpisodes: ['録り逃しアラート', '録画できていないシリーズ番組を表示します', 'mdi-alert-circle', 'シリーズ'],
    followedSeries: ['フォロー中シリーズ', 'フォロー中のシリーズを表示します', 'mdi-bookmark', 'シリーズ'],
    savedSearches: ['保存済み番組検索', '保存した番組検索を表示します', 'mdi-magnify', '番組'],
    quickAccess: ['クイックアクセス', 'よく使う機能へのリンクを表示します', 'mdi-apps', '便利'],
    systemStatus: ['システムステータス', 'サーバーの状態を表示します', 'mdi-server', 'システム'],
    edcbActivity: [
        'EDCB の状況',
        'EDCB の録画状況・チューナー・通知 (チューナーのオープン失敗など) を表示します',
        'mdi-record-rec',
        'システム',
    ],
    section: ['見出し・区切り線', 'ダッシュボードを区切ります', 'mdi-format-header-1', 'レイアウト'],
    viewRanking: [
        '視聴数ランキング',
        '録画ごとの視聴完了回数で並べます (複数ユーザーの拠点向け)',
        'mdi-podium',
        '録画',
    ],
};

const sizeFor = (type: DashboardWidgetType): WidgetDeviceSizes => {
    const wide = [
        'continueWatching',
        'toruRanking',
        'featuredPrograms',
        'onAirPrograms',
        'upcomingPrograms',
        'recentRecordings',
    ].includes(type);
    return sizes(wide ? { w: 6, h: 3 } : { w: 3, h: 3 }, wide ? { w: 4, h: 3 } : { w: 2, h: 3 }, { w: 1, h: 2 });
};
const defaultSettings = (type: DashboardWidgetType): WidgetSettings => {
    if (type === 'toruRanking')
        return {
            limit: 10,
            period: 'today',
            sort: 'popularity',
            display: 'list',
            showToruCount: true,
            showPopularity: true,
            showReserveButton: true,
        };
    if (type === 'section') return { title: '', spacing: 'normal' };
    if (type === 'edcbActivity') return { limit: 5 };
    if (
        [
            'continueWatching',
            'recording',
            'recentRecordings',
            'reserves',
            'reserveConflicts',
            'missingEpisodes',
            'newPrograms',
            'viewRanking',
        ].includes(type)
    )
        return { limit: 5 };
    return {};
};

export const dashboardWidgetRegistry: Readonly<Record<DashboardWidgetType, DashboardWidgetDefinition>> = Object.freeze(
    Object.fromEntries(
        DASHBOARD_WIDGET_TYPES.map(type => {
            const [name, description, icon, category] = names[type];
            const base = sizeFor(type);
            const min = sizes({ w: 1, h: 1 }, { w: 1, h: 1 }, { w: 1, h: 1 });
            const max = sizes({ w: 12, h: 12 }, { w: 12, h: 12 }, { w: 12, h: 12 });
            const definition: DashboardWidgetDefinition = {
                type,
                name,
                description,
                icon,
                category,
                component: `Dashboard${type[0].toUpperCase()}${type.slice(1)}`,
                settingsComponent: `Dashboard${type[0].toUpperCase()}${type.slice(1)}Settings`,
                defaultSettings: defaultSettings(type),
                defaultSize: base,
                minSize: min,
                maxSize: max,
                devices: DASHBOARD_DEVICES,
                featureFlags: type === 'toruRanking' ? ['toruCount'] : type === 'viewRanking' ? ['watchHistory'] : [],
                permissions: type === 'systemStatus' ? ['admin'] : [],
                multiple: type !== 'systemStatus',
                settingsSchemaVersion: 1,
                migrateSettings: (from, settings) => (from === 1 ? { ...settings } : null),
            };
            return [type, definition];
        }),
    ) as Record<DashboardWidgetType, DashboardWidgetDefinition>,
);

export function getDashboardWidgetDefinition(type: string): DashboardWidgetDefinition | undefined {
    if (typeof type !== 'string' || !Object.hasOwn(dashboardWidgetRegistry, type)) return undefined;
    return dashboardWidgetRegistry[type as DashboardWidgetType];
}
