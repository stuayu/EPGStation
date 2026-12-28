/** Dashboard layout persistence and widget registry contracts. */
export const DASHBOARD_LAYOUT_SCHEMA_VERSION = 1;
export const DASHBOARD_MAX_WIDGETS = 50;
export const DASHBOARD_MAX_LAYOUT_BYTES = 256 * 1024;
export const DASHBOARD_DEVICES = ['desktop', 'tablet', 'mobile'] as const;

export type DashboardDevice = (typeof DASHBOARD_DEVICES)[number];

export const DASHBOARD_WIDGET_TYPES = [
    'continueWatching',
    'featuredPrograms',
    'toruRanking',
    'recording',
    'recentRecordings',
    'reserves',
    'reserveConflicts',
    'onAirPrograms',
    'upcomingPrograms',
    'newPrograms',
    'storage',
    'missingEpisodes',
    'followedSeries',
    'savedSearches',
    'quickAccess',
    'systemStatus',
    'edcbActivity',
    'section',
    'viewRanking',
] as const;
export type DashboardWidgetType = (typeof DASHBOARD_WIDGET_TYPES)[number];
export type WidgetSettings = Record<string, unknown>;

export interface DashboardWidget {
    id: string;
    /** Unknown widget types are retained as opaque data so upgrades can restore them. */
    type: string;
    x: number;
    y: number;
    w: number;
    h: number;
    /** Hidden widgets remain in the persisted layout and can be restored in the builder. */
    hidden?: boolean;
    settings: WidgetSettings;
    settingsSchemaVersion: number;
}

export interface DashboardLayout {
    schemaVersion: number;
    revision: number;
    widgets: DashboardWidget[];
}

export interface UserDashboardLayout {
    mode: 'inherit' | 'custom';
    layout: DashboardLayout | null;
    baseDefaultRevision: number | null;
    updatedAt: number;
}

export type DashboardDeviceLayouts<T> = Record<DashboardDevice, T>;
export interface UserDashboardSettings {
    layouts: DashboardDeviceLayouts<UserDashboardLayout>;
}
export interface SystemDashboardDefaults {
    schemaVersion: number;
    revision: number;
    layouts: DashboardDeviceLayouts<DashboardLayout>;
    updatedAt: number;
    updatedBy: number | null;
}
