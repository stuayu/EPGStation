import { inject, injectable } from 'inversify';
import { DASHBOARD_DEVICES } from '../../../../../src/shared/dashboard/DashboardLayoutTypes';
import type { DashboardDevice, DashboardLayout } from '../../../../../src/shared/dashboard/DashboardLayoutTypes';
import IRepositoryModel from '../../api/IRepositoryModel';
import DashboardLayoutStorageModel, { DashboardStoredPersonalLayout } from './DashboardLayoutStorageModel';

export type VersionedUserDashboardLayout = DashboardStoredPersonalLayout;
export interface DashboardLayoutSettingsResponse {
    authMode: 'authenticated' | 'anonymous';
    defaults: { revision: number; layouts: Record<DashboardDevice, DashboardLayout>; updatedAt: number; updatedBy: number | null };
    personal: Record<DashboardDevice, VersionedUserDashboardLayout>;
    effective: Record<DashboardDevice, { source: 'personal' | 'system' | 'builtin'; revision: number; layout: DashboardLayout }>;
}
export type DashboardLayoutConflictChoice = 'acceptServer' | 'keepLocal' | 'continueEditing';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const inherited = (baseDefaultRevision: number | null = null): VersionedUserDashboardLayout => ({
    mode: 'inherit', layout: null, baseDefaultRevision, updatedAt: Date.now(), revision: 0,
});

/** 個人レイアウトを端末単位で同期し、未送信変更と同一端末の競合を保持する。 */
@injectable()
export default class DashboardLayoutSyncModel {
    private lastResponse: DashboardLayoutSettingsResponse | null = null;
    private initialized = false;

    constructor(
        @inject('IRepositoryModel') private readonly repository: IRepositoryModel,
        @inject('DashboardLayoutStorageModel') private readonly storage: DashboardLayoutStorageModel,
    ) {}

    /** API 接続先・認証状態・ユーザー ID が分かった時点でローカル領域を確定する。 */
    public setScope(serverUrl: string, authEnabled: boolean, userIdentity: string | number | null): void {
        this.storage.setScope(serverUrl, authEnabled, userIdentity);
        this.lastResponse = null;
    }

    /** 接続復帰時に保留中の端末だけを再同期する。 */
    public initialize(): void {
        if (this.initialized) return;
        window.addEventListener('online', this.onOnline);
        this.initialized = true;
    }

    /** 接続イベントを解放する。 */
    public dispose(): void {
        if (!this.initialized) return;
        window.removeEventListener('online', this.onOnline);
        this.initialized = false;
    }

    /** サーバー標準と個人設定を取得し、未送信端末の編集はローカル優先で返す。 */
    public async load(): Promise<DashboardLayoutSettingsResponse> {
        const response = (await this.repository.get('/dashboard/layouts')).data as DashboardLayoutSettingsResponse;
        this.lastResponse = response;
        if (response.authMode === 'anonymous') {
            this.storage.useAnonymousScope();
            const local = this.storage.get();
            response.personal = local.layouts as Record<DashboardDevice, VersionedUserDashboardLayout>;
        } else {
            const merged = this.storage.applyServer(response.personal, true);
            response.personal = merged.layouts as Record<DashboardDevice, VersionedUserDashboardLayout>;
        }
        for (const device of DASHBOARD_DEVICES) {
            const personal = response.personal[device];
            response.effective[device] = personal.mode === 'custom' && personal.layout !== null
                ? { source: 'personal', revision: personal.revision, layout: personal.layout }
                : {
                    source: response.defaults.revision === 0 ? 'builtin' : 'system',
                    revision: response.defaults.revision,
                    layout: response.defaults.layouts[device],
                };
        }
        return response;
    }

    /** 端末単位で個人設定を保存する。匿名環境・オフライン時は端末ローカルだけへ保存する。 */
    public async saveDevice(
        device: DashboardDevice,
        value: VersionedUserDashboardLayout,
        baseRevision: number,
    ): Promise<DashboardLayoutSettingsResponse | null> {
        this.storage.setDevice(device, value, true);
        if (this.lastResponse?.authMode !== 'authenticated' || navigator.onLine === false) return null;
        try {
            const response = (await this.repository.put('/dashboard/layouts', {
                changes: { [device]: value.mode === 'inherit' ? { mode: 'inherit', baseRevision } : { mode: 'custom', layout: value.layout, baseRevision } },
            })).data as DashboardLayoutSettingsResponse;
            this.lastResponse = response;
            this.storage.setDevice(device, response.personal[device], false);
            this.storage.clearPending(device);
            return response;
        } catch (error: any) {
            if (error?.response?.status !== 409) throw error;
            const body = error.response.data as DashboardLayoutSettingsResponse | { personal?: Record<DashboardDevice, VersionedUserDashboardLayout>; current?: VersionedUserDashboardLayout };
            const serverEntry = 'personal' in body ? body.personal?.[device] : body.current;
            if (serverEntry === undefined) throw error;
            this.storage.setConflict(device, value, serverEntry);
            if ('authMode' in body) this.lastResponse = body;
            return null;
        }
    }

    /** 選択端末を継承状態へ戻す。 */
    public async resetDevice(device: DashboardDevice): Promise<DashboardLayoutSettingsResponse | null> {
        const baseRevision = this.lastResponse?.personal[device].revision ?? 0;
        return this.saveDevice(device, inherited(this.lastResponse?.defaults.revision ?? null), baseRevision);
    }

    /** 全端末を継承状態へ戻す。 */
    public async resetAll(): Promise<void> {
        for (const device of DASHBOARD_DEVICES) await this.resetDevice(device);
    }

    /** 再接続後に未送信端末を再同期する。同じ端末の server revision が変わっていれば競合を保持する。 */
    public async syncPending(): Promise<void> {
        const response = await this.load();
        if (response.authMode !== 'authenticated' || navigator.onLine === false) return;
        const cache = this.storage.get();
        for (const device of cache.pending) {
            if (cache.conflicts[device] !== undefined) continue;
            const local = cache.layouts[device] as VersionedUserDashboardLayout;
            const remote = response.personal[device];
            if (local.revision !== remote.revision) {
                this.storage.setConflict(device, local, remote);
                continue;
            }
            await this.saveDevice(device, local, remote.revision);
        }
    }

    private onOnline = (): void => {
        void this.syncPending().catch(error => console.warn('dashboard layout sync failed', error));
    };

    /** 現在の共通標準を個人編集として複製する。 */
    public async copyEffectiveToPersonal(device: DashboardDevice): Promise<DashboardLayoutSettingsResponse | null> {
        if (this.lastResponse === null) await this.load();
        const current = this.lastResponse as DashboardLayoutSettingsResponse;
        const value: VersionedUserDashboardLayout = {
            mode: 'custom',
            layout: clone(current.effective[device].layout),
            baseDefaultRevision: current.defaults.revision,
            updatedAt: Date.now(),
            revision: current.personal[device].revision,
        };
        return this.saveDevice(device, value, value.revision);
    }

    /** 同端末競合を解決する。keepLocal は最新 revision を基準に再保存する。 */
    public async resolveConflict(device: DashboardDevice, choice: DashboardLayoutConflictChoice): Promise<void> {
        const conflict = this.storage.get().conflicts[device];
        if (conflict === undefined) return;
        if (choice === 'continueEditing') return;
        if (choice === 'acceptServer') {
            this.storage.setDevice(device, conflict.server, false);
            this.storage.clearPending(device);
            return;
        }
        const local = { ...conflict.local, revision: conflict.server.revision, updatedAt: Date.now() } as VersionedUserDashboardLayout;
        await this.saveDevice(device, local, conflict.server.revision);
    }

    /** ローカルの同一端末競合を返す。 */
    public getConflict(device: DashboardDevice): { local: VersionedUserDashboardLayout; server: VersionedUserDashboardLayout } | null {
        return this.storage.get().conflicts[device] ?? null;
    }
}
