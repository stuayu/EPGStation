import { injectable } from 'inversify';
import { DASHBOARD_DEVICES } from '../../../../../src/shared/dashboard/DashboardLayoutTypes';
import type { DashboardDevice, DashboardLayout, UserDashboardLayout } from '../../../../../src/shared/dashboard/DashboardLayoutTypes';
import { validateUserDashboardSettings } from '../../../../../src/shared/dashboard/DashboardLayoutValidation';

export type DashboardStoredPersonalLayout = UserDashboardLayout & { revision: number };

export interface DashboardLayoutLocalCache {
    layouts: Record<DashboardDevice, DashboardStoredPersonalLayout>;
    pending: DashboardDevice[];
    conflicts: Partial<Record<DashboardDevice, { local: DashboardStoredPersonalLayout; server: DashboardStoredPersonalLayout }>>;
}

const emptyEntry = (): DashboardStoredPersonalLayout => ({ mode: 'inherit', layout: null, baseDefaultRevision: null, updatedAt: 0, revision: 0 });
const emptyCache = (): DashboardLayoutLocalCache => ({
    layouts: { desktop: emptyEntry(), tablet: emptyEntry(), mobile: emptyEntry() },
    pending: [],
    conflicts: {},
});
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** ローカルの個人レイアウトを接続先・ユーザー単位で分離して保存する。 */
@injectable()
export default class DashboardLayoutStorageModel {
    private serverKey = '';
    private userKey = 'anonymous-local';

    constructor(private readonly storage: Storage = localStorage) {}

    /** 接続先と認証ユーザーを切り替える。認証無効時はサーバー保存を避けるローカル専用枠を選ぶ。 */
    public setScope(serverUrl: string, authEnabled: boolean, userIdentity: string | number | null): void {
        const parsed = new URL(serverUrl, window.location.href);
        this.serverKey = `${parsed.origin}${parsed.pathname.replace(/\/$/, '')}`;
        this.userKey = authEnabled === true ? `user:${String(userIdentity ?? 'unknown')}` : 'anonymous-local';
    }

    /** セッション失効・ログアウト後に認証ユーザーのローカルデータを匿名表示へ引き継がない。 */
    public useAnonymousScope(): void {
        this.userKey = 'anonymous-local';
    }

    /** 現在のスコープの保存値を読み、壊れていた場合は空設定へ戻す。 */
    public get(): DashboardLayoutLocalCache {
        try {
            const raw = this.storage.getItem(this.getStorageKey());
            if (raw === null) return emptyCache();
            const parsed: unknown = JSON.parse(raw);
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return emptyCache();
            const value = parsed as Partial<DashboardLayoutLocalCache>;
            const normalized = validateUserDashboardSettings({ layouts: value.layouts });
            const layouts = emptyCache().layouts;
            for (const device of DASHBOARD_DEVICES) {
                const entry = value.layouts?.[device] as (UserDashboardLayout & { revision?: unknown }) | undefined;
                const revision = typeof entry?.revision === 'number' && Number.isSafeInteger(entry.revision) && entry.revision >= 0 ? entry.revision : 0;
                layouts[device] = { ...normalized.layouts[device], revision };
            }
            return {
                layouts,
                pending: Array.isArray(value.pending) ? value.pending.filter((device): device is DashboardDevice => DASHBOARD_DEVICES.includes(device)) : [],
                conflicts: value.conflicts ?? {},
            };
        } catch {
            return emptyCache();
        }
    }

    /** 指定した端末の個人設定をローカルに保存する。 */
    public setDevice(device: DashboardDevice, value: DashboardStoredPersonalLayout, pending = true): void {
        const cache = this.get();
        cache.layouts[device] = clone(value);
        if (pending && cache.pending.includes(device) === false) cache.pending.push(device);
        this.save(cache);
    }

    /** サーバー取得値を反映し、明示的な未送信編集は保持する。 */
    public applyServer(layouts: Record<DashboardDevice, DashboardStoredPersonalLayout>, keepPending = true): DashboardLayoutLocalCache {
        const cache = this.get();
        const pending = new Set(keepPending ? cache.pending : []);
        for (const device of DASHBOARD_DEVICES) if (pending.has(device) === false) cache.layouts[device] = clone(layouts[device]);
        cache.pending = [...pending];
        this.save(cache);
        return cache;
    }

    /** 端末の未送信状態を消す。 */
    public clearPending(device: DashboardDevice): void {
        const cache = this.get();
        cache.pending = cache.pending.filter(item => item !== device);
        delete cache.conflicts[device];
        this.save(cache);
    }

    /** 同一端末の競合をローカルに保持する。 */
    public setConflict(device: DashboardDevice, local: DashboardStoredPersonalLayout, server: DashboardStoredPersonalLayout): void {
        const cache = this.get();
        cache.conflicts[device] = { local: clone(local), server: clone(server) };
        cache.layouts[device] = clone(local);
        if (cache.pending.includes(device) === false) cache.pending.push(device);
        this.save(cache);
    }

    private save(cache: DashboardLayoutLocalCache): void {
        this.storage.setItem(this.getStorageKey(), JSON.stringify(cache));
    }

    private getStorageKey(): string {
        if (this.serverKey === '') throw new Error('DashboardLayoutScopeNotSet');
        return `DashboardLayout:${encodeURIComponent(this.serverKey)}:${encodeURIComponent(this.userKey)}`;
    }
}

export type { DashboardDevice, DashboardLayout, UserDashboardLayout };
