import type { DashboardDevice, DashboardLayout } from '../../../shared/dashboard/DashboardLayoutTypes';
import { DashboardSystemSettingsResponse } from './DashboardLayoutSettingsModel';
import { DashboardLayoutDefaultsLike } from './DashboardLayoutSettingsUtil';

export default interface IDashboardLayoutSettingsModel {
    getPublished(): Promise<DashboardLayoutDefaultsLike>;
    getAdminState(): Promise<DashboardSystemSettingsResponse>;
    saveDraft(
        layouts: Record<DashboardDevice, DashboardLayout>,
        baseRevision: number,
        updatedBy: number | null,
    ): Promise<DashboardSystemSettingsResponse>;
    publish(baseRevision: number, updatedBy: number | null): Promise<DashboardSystemSettingsResponse>;
    rollback(
        historyId: number,
        baseRevision: number,
        updatedBy: number | null,
    ): Promise<DashboardSystemSettingsResponse>;
}
