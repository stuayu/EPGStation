import type { DashboardLayout } from '../../../../src/shared/dashboard/DashboardLayoutTypes';
import type { DashboardGridDevice, DashboardWidgetPlacement } from './dashboardGridPlacement';

/**
 * 組み込み初期レイアウト (EPGStation 標準のホーム画面)
 * 既存の Dashboard.vue の配置 (視聴を続ける・録画中・録画済み・予約・ストレージ・録り逃し) を基礎にする。
 * 利用者の保存レイアウトが無い・読めないときだけ使う。保存値の解決は共通デフォルト・個人設定の層で行う。
 * 配置に固有の設定だけを指定し、残りは描画時に種別の既定値で補う。
 */
const BUILTIN_PLACEMENTS: { [D in DashboardGridDevice]: readonly DashboardWidgetPlacement[] } = {
    // 12 列: 上段に視聴を再開、中段に放送予定と録画予約、下段に録画済み・録画中、最下段にストレージ・録り逃し・競合
    desktop: [
        { id: 'builtin-continue', type: 'continueWatching', x: 0, y: 0, w: 12, h: 2, settings: {} },
        { id: 'builtin-upcoming', type: 'upcomingPrograms', x: 0, y: 2, w: 6, h: 4, settings: {} },
        { id: 'builtin-reserves', type: 'reserves', x: 6, y: 2, w: 6, h: 4, settings: {} },
        { id: 'builtin-recent', type: 'recentRecordings', x: 0, y: 6, w: 6, h: 4, settings: { limit: 5 } },
        { id: 'builtin-recording', type: 'recording', x: 6, y: 6, w: 6, h: 4, settings: {} },
        { id: 'builtin-storage', type: 'storage', x: 0, y: 10, w: 4, h: 2, settings: {} },
        { id: 'builtin-missing', type: 'missingEpisodes', x: 4, y: 10, w: 4, h: 2, settings: {} },
        { id: 'builtin-conflicts', type: 'reserveConflicts', x: 8, y: 10, w: 4, h: 2, settings: {} },
        { id: 'builtin-edcb', type: 'edcbActivity', x: 0, y: 12, w: 12, h: 3, settings: {} },
    ],
    // 8 列: 視聴を再開・録画予約・放送予定を優先し、2 列で並べる
    tablet: [
        { id: 'builtin-continue', type: 'continueWatching', x: 0, y: 0, w: 8, h: 2, settings: {} },
        { id: 'builtin-reserves', type: 'reserves', x: 0, y: 2, w: 4, h: 4, settings: {} },
        { id: 'builtin-upcoming', type: 'upcomingPrograms', x: 4, y: 2, w: 4, h: 4, settings: {} },
        { id: 'builtin-recording', type: 'recording', x: 0, y: 6, w: 4, h: 3, settings: {} },
        { id: 'builtin-recent', type: 'recentRecordings', x: 4, y: 6, w: 4, h: 3, settings: { limit: 4 } },
        { id: 'builtin-storage', type: 'storage', x: 0, y: 9, w: 4, h: 2, settings: {} },
        { id: 'builtin-missing', type: 'missingEpisodes', x: 4, y: 9, w: 4, h: 2, settings: {} },
        { id: 'builtin-conflicts', type: 'reserveConflicts', x: 0, y: 11, w: 8, h: 2, settings: {} },
        { id: 'builtin-edcb', type: 'edcbActivity', x: 0, y: 13, w: 8, h: 3, settings: {} },
    ],
    // 4 列: 縦スクロール前提。視聴を再開 → 放送予定 → 録画中 → 録画予約 → 最近の録画 → ストレージ → 録り逃し
    mobile: [
        { id: 'builtin-continue', type: 'continueWatching', x: 0, y: 0, w: 4, h: 2, settings: {} },
        { id: 'builtin-upcoming', type: 'upcomingPrograms', x: 0, y: 2, w: 4, h: 3, settings: {} },
        { id: 'builtin-recording', type: 'recording', x: 0, y: 5, w: 4, h: 2, settings: {} },
        { id: 'builtin-reserves', type: 'reserves', x: 0, y: 7, w: 4, h: 3, settings: {} },
        { id: 'builtin-recent', type: 'recentRecordings', x: 0, y: 10, w: 4, h: 3, settings: { limit: 3 } },
        { id: 'builtin-storage', type: 'storage', x: 0, y: 13, w: 4, h: 2, settings: {} },
        { id: 'builtin-missing', type: 'missingEpisodes', x: 0, y: 15, w: 4, h: 2, settings: {} },
        { id: 'builtin-conflicts', type: 'reserveConflicts', x: 0, y: 17, w: 4, h: 2, settings: {} },
        { id: 'builtin-edcb', type: 'edcbActivity', x: 0, y: 19, w: 4, h: 3, settings: {} },
    ],
};

/**
 * 端末区分の組み込み初期レイアウトを返す (呼び出しごとに新しい配列を返す)
 * @param device: 端末区分
 * @return 配置の配列
 */
export function createBuiltinDashboardPlacements(device: DashboardGridDevice): DashboardWidgetPlacement[] {
    return BUILTIN_PLACEMENTS[device].map(p => ({ ...p, settings: { ...(p.settings as Record<string, unknown>) } }));
}

/**
 * 端末区分の組み込み初期レイアウトを保存形式 (DashboardLayout) で返す。
 * システム標準の「組み込み初期値へ戻す」と、保存済みレイアウトが読めないときの代替に使う。
 * @param device: 端末区分
 * @return DashboardLayout (schemaVersion 1 / revision 0)
 */
export function createBuiltinDashboardLayout(device: DashboardGridDevice): DashboardLayout {
    return {
        schemaVersion: 1,
        revision: 0,
        widgets: createBuiltinDashboardPlacements(device).map(p => ({
            id: p.id,
            type: p.type,
            x: p.x,
            y: p.y,
            w: p.w,
            h: p.h,
            settings: p.settings as Record<string, unknown>,
            settingsSchemaVersion: 1,
        })),
    };
}
