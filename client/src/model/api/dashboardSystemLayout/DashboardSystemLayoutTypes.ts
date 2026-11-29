import type { DashboardDevice, DashboardLayout, SystemDashboardDefaults } from '../../../../../src/shared/dashboard/DashboardLayoutTypes';

/**
 * システム共通デフォルト (管理者の標準レイアウト) の状態
 * GET /dashboard/layouts/system の応答 (settings-api.md の契約)。
 * 下書きは公開前の編集内容で、一般ユーザーへは公開されるまで反映されない。
 */
export interface SystemDashboardDraft {
    /** 下書きの版。保存・公開時の CAS (楽観ロック) に使う */
    revision: number;
    layouts: Record<DashboardDevice, DashboardLayout>;
    updatedAt: number;
    updatedBy: number | null;
}

export interface SystemDashboardHistoryEntry {
    id: number;
    revision: number;
    updatedAt: number;
    updatedBy: number | null;
}

export interface SystemDashboardState {
    published: SystemDashboardDefaults;
    draft: SystemDashboardDraft | null;
    history: SystemDashboardHistoryEntry[];
}

/**
 * 競合 (409) のときに返る最新状態
 */
export class DashboardSystemLayoutConflictError extends Error {
    public readonly latest: SystemDashboardState | null;

    constructor(latest: SystemDashboardState | null) {
        super('DashboardSystemLayoutConflict');
        this.name = 'DashboardSystemLayoutConflictError';
        this.latest = latest;
    }
}
