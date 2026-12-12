import { DASHBOARD_DEVICES } from './DashboardLayoutTypes';
import type { DashboardDevice, DashboardLayout, DashboardWidgetType } from './DashboardLayoutTypes';

type Placement = {
    id: string;
    type: DashboardWidgetType;
    x: number;
    y: number;
    w: number;
    h: number;
    settings?: Record<string, unknown>;
};
const BUILTIN: Record<DashboardDevice, readonly Placement[]> = {
    desktop: [
        { id: 'builtin-continue', type: 'continueWatching', x: 0, y: 0, w: 12, h: 2 },
        { id: 'builtin-upcoming', type: 'upcomingPrograms', x: 0, y: 2, w: 6, h: 4 },
        { id: 'builtin-reserves', type: 'reserves', x: 6, y: 2, w: 6, h: 4 },
        { id: 'builtin-recent', type: 'recentRecordings', x: 0, y: 6, w: 6, h: 4, settings: { limit: 5 } },
        { id: 'builtin-recording', type: 'recording', x: 6, y: 6, w: 6, h: 4 },
        { id: 'builtin-storage', type: 'storage', x: 0, y: 10, w: 4, h: 2 },
        { id: 'builtin-missing', type: 'missingEpisodes', x: 4, y: 10, w: 4, h: 2 },
        { id: 'builtin-conflicts', type: 'reserveConflicts', x: 8, y: 10, w: 4, h: 2 },
        { id: 'builtin-edcb', type: 'edcbActivity', x: 0, y: 12, w: 12, h: 3 },
    ],
    tablet: [
        { id: 'builtin-continue', type: 'continueWatching', x: 0, y: 0, w: 8, h: 2 },
        { id: 'builtin-reserves', type: 'reserves', x: 0, y: 2, w: 4, h: 4 },
        { id: 'builtin-upcoming', type: 'upcomingPrograms', x: 4, y: 2, w: 4, h: 4 },
        { id: 'builtin-recording', type: 'recording', x: 0, y: 6, w: 4, h: 3 },
        { id: 'builtin-recent', type: 'recentRecordings', x: 4, y: 6, w: 4, h: 3, settings: { limit: 4 } },
        { id: 'builtin-storage', type: 'storage', x: 0, y: 9, w: 4, h: 2 },
        { id: 'builtin-missing', type: 'missingEpisodes', x: 4, y: 9, w: 4, h: 2 },
        { id: 'builtin-conflicts', type: 'reserveConflicts', x: 0, y: 11, w: 8, h: 2 },
        { id: 'builtin-edcb', type: 'edcbActivity', x: 0, y: 13, w: 8, h: 3 },
    ],
    mobile: [
        { id: 'builtin-continue', type: 'continueWatching', x: 0, y: 0, w: 4, h: 2 },
        { id: 'builtin-upcoming', type: 'upcomingPrograms', x: 0, y: 2, w: 4, h: 3 },
        { id: 'builtin-recording', type: 'recording', x: 0, y: 5, w: 4, h: 2 },
        { id: 'builtin-reserves', type: 'reserves', x: 0, y: 7, w: 4, h: 3 },
        { id: 'builtin-recent', type: 'recentRecordings', x: 0, y: 10, w: 4, h: 3, settings: { limit: 3 } },
        { id: 'builtin-storage', type: 'storage', x: 0, y: 13, w: 4, h: 2 },
        { id: 'builtin-missing', type: 'missingEpisodes', x: 0, y: 15, w: 4, h: 2 },
        { id: 'builtin-conflicts', type: 'reserveConflicts', x: 0, y: 17, w: 4, h: 2 },
        { id: 'builtin-edcb', type: 'edcbActivity', x: 0, y: 19, w: 4, h: 3 },
    ],
};

/** Existing Dashboard.vue arrangement in the versioned persistence format. */
export function createBuiltinDashboardLayout(device: DashboardDevice): DashboardLayout {
    return {
        schemaVersion: 1,
        revision: 0,
        widgets: BUILTIN[device].map(widget => ({
            ...widget,
            settings: { ...widget.settings },
            settingsSchemaVersion: 1,
        })),
    };
}

export function createBuiltinDashboardLayouts(): Record<DashboardDevice, DashboardLayout> {
    return Object.fromEntries(
        DASHBOARD_DEVICES.map(device => [device, createBuiltinDashboardLayout(device)]),
    ) as Record<DashboardDevice, DashboardLayout>;
}
