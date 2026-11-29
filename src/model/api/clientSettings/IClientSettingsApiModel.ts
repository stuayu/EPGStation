import * as apid from '../../../../api';
import type { DashboardDevice } from '../../../shared/dashboard/DashboardLayoutTypes';

export interface DashboardPersonalLayoutEntry {
    mode: 'inherit' | 'custom';
    layout: import('../../../shared/dashboard/DashboardLayoutTypes').DashboardLayout | null;
    baseDefaultRevision: number | null;
    updatedAt: number;
    revision: number;
}

export default interface IClientSettingsApiModel {
    get(userId: number | null): Promise<apid.ClientSettingsResponse>;
    put(
        userId: number | null,
        settings: Record<string, unknown>,
        baseUpdatedAt: number,
    ): Promise<apid.ClientSettingsResponse>;
    getDashboardLayouts(userId: number | null): Promise<Record<DashboardDevice, DashboardPersonalLayoutEntry>>;
    putDashboardLayout(
        userId: number | null,
        device: DashboardDevice,
        value: DashboardPersonalLayoutEntry,
        baseRevision: number,
    ): Promise<Record<DashboardDevice, DashboardPersonalLayoutEntry>>;
}
