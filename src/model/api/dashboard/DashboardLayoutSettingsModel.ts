import { inject, injectable } from 'inversify';
import type { DashboardDevice, DashboardLayout } from '../../../shared/dashboard/DashboardLayoutTypes';
import { createBuiltinDashboardLayouts } from '../../../shared/dashboard/BuiltinDashboardLayout';
import IAppSettingDB from '../../db/IAppSettingDB';
import { validateAppSettingValue } from '../config/AppSettingSchema';
import {
    DashboardDefaultsStateLike,
    DashboardLayoutDefaultsLike,
    publishDashboardDefaults,
    rollbackDashboardDefaults,
    saveDashboardDefaultsDraft,
    validateDashboardDefaultsState,
} from './DashboardLayoutSettingsUtil';

const APP_SETTING_KEY = 'dashboard';
const SYSTEM_LAYOUTS_KEY = 'systemLayouts';
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && Array.isArray(value) === false;

export interface DashboardLayoutHistoryItem extends DashboardLayoutDefaultsLike {
    id: number;
}

export interface DashboardSystemSettingsResponse {
    published: DashboardLayoutDefaultsLike;
    draft: DashboardLayoutDefaultsLike;
    history: DashboardLayoutHistoryItem[];
}

interface DashboardSettingsSnapshot {
    state: DashboardDefaultsStateLike;
    dashboard: Record<string, unknown>;
    updatedAt: number | null;
}

/** システム標準レイアウトの下書き・公開・履歴を app_setting.dashboard に保持する。 */
@injectable()
export default class DashboardLayoutSettingsModel {
    private writeTail: Promise<void> = Promise.resolve();

    constructor(@inject('IAppSettingDB') private readonly db: IAppSettingDB) {
        this.builtInLayouts = createBuiltinDashboardLayouts();
    }

    private readonly builtInLayouts: Record<DashboardDevice, DashboardLayout>;

    /** 公開済み標準だけを返す。下書きは含めない。 */
    public async getPublished(): Promise<DashboardLayoutDefaultsLike> {
        const snapshot = await this.getSnapshot();
        return clone(snapshot.state.published);
    }

    /** 管理者向けの公開値・下書き・公開履歴を返す。 */
    public async getAdminState(): Promise<DashboardSystemSettingsResponse> {
        const { published, draft, history } = (await this.getSnapshot()).state;
        return { published: clone(published), draft: clone(draft), history: clone(history) };
    }

    /** 下書きを保存する。baseRevision が現行下書きと異なる場合は変更せず競合にする。 */
    public async saveDraft(
        layouts: Record<DashboardDevice, DashboardLayout>,
        baseRevision: number,
        updatedBy: number | null,
    ): Promise<DashboardSystemSettingsResponse> {
        return this.mutate(state => saveDashboardDefaultsDraft(state, layouts, baseRevision, Date.now(), updatedBy));
    }

    /** 下書きを公開し、旧公開版を履歴に記録する。 */
    public async publish(baseRevision: number, updatedBy: number | null): Promise<DashboardSystemSettingsResponse> {
        return this.mutate(state => publishDashboardDefaults(state, baseRevision, Date.now(), updatedBy));
    }

    /** 選択した公開履歴を新しい公開 revision として復元する。 */
    public async rollback(
        historyId: number,
        baseRevision: number,
        updatedBy: number | null,
    ): Promise<DashboardSystemSettingsResponse> {
        return this.mutate(state => rollbackDashboardDefaults(state, historyId, baseRevision, Date.now(), updatedBy));
    }

    private async getSnapshot(): Promise<DashboardSettingsSnapshot> {
        const entry = await this.db.getEntry(APP_SETTING_KEY);
        const dashboard = isRecord(entry?.value) ? clone(entry.value) : {};
        const systemLayouts = dashboard[SYSTEM_LAYOUTS_KEY];
        if (typeof systemLayouts !== 'undefined') {
            try {
                validateDashboardDefaultsState(systemLayouts);
                return { state: clone(systemLayouts), dashboard, updatedAt: entry?.updatedAt ?? null };
            } catch {
                // DB に直接書かれた壊れた値では画面や管理 API を落とさず、組み込み値へ戻す。
            }
        }
        return { state: this.createInitialState(), dashboard, updatedAt: entry?.updatedAt ?? null };
    }

    private createInitialState(): DashboardDefaultsStateLike {
        const base: DashboardLayoutDefaultsLike = {
            schemaVersion: 1,
            revision: 0,
            layouts: clone(this.builtInLayouts),
            updatedAt: 0,
            updatedBy: null,
        };
        return { published: base, draft: clone(base), history: [] };
    }

    private async mutate(
        operation: (state: DashboardDefaultsStateLike) => DashboardDefaultsStateLike,
    ): Promise<DashboardSystemSettingsResponse> {
        return this.serialize(async () => {
            for (let attempt = 0; attempt < 5; attempt++) {
                const snapshot = await this.getSnapshot();
                const next = operation(snapshot.state);
                const dashboard = { ...snapshot.dashboard, [SYSTEM_LAYOUTS_KEY]: next };
                validateAppSettingValue(APP_SETTING_KEY, dashboard);
                if (await this.db.compareAndSwap(APP_SETTING_KEY, snapshot.updatedAt, dashboard)) {
                    return this.asAdminResponse(next);
                }
            }
            throw new Error('DashboardDefaultsConflict');
        });
    }

    private async serialize<T>(operation: () => Promise<T>): Promise<T> {
        const previous = this.writeTail;
        let release!: () => void;
        this.writeTail = new Promise<void>(resolve => (release = resolve));
        await previous;
        try {
            return await operation();
        } finally {
            release();
        }
    }

    private asAdminResponse(state: DashboardDefaultsStateLike): DashboardSystemSettingsResponse {
        return { published: clone(state.published), draft: clone(state.draft), history: clone(state.history) };
    }
}
