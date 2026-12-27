import { inject, injectable } from 'inversify';
import type { DataSource } from 'typeorm';
import * as apid from '../../../../api';
import ClientSetting from '../../../db/entities/ClientSetting';
import { DASHBOARD_DEVICES } from '../../../shared/dashboard/DashboardLayoutTypes';
import type { DashboardDevice } from '../../../shared/dashboard/DashboardLayoutTypes';
import { validateDashboardLayout as validateSharedDashboardLayout } from '../../../shared/dashboard/DashboardLayoutValidation';
import IDBOperator from '../../db/IDBOperator';
import IClientSettingsApiModel, { DashboardPersonalLayoutEntry } from './IClientSettingsApiModel';

@injectable()
export default class ClientSettingsApiModel implements IClientSettingsApiModel {
    private static readonly putTailsByOperator = new WeakMap<IDBOperator, Map<number, Promise<void>>>();
    private static readonly writeTailsByConnection = new WeakMap<object, Promise<void>>();

    constructor(@inject('IDBOperator') private readonly dbOperator: IDBOperator) {}

    /** クライアント設定を取得する */
    public async get(userId: number | null): Promise<apid.ClientSettingsResponse> {
        const repository = (await this.dbOperator.getConnection()).getRepository(ClientSetting);
        const entity = await repository.findOneBy({ userId: userId ?? 0 });
        return entity === null ? { settings: {}, updatedAt: 0 } : this.toResponse(entity);
    }

    /** クライアント設定を保存し、競合時はサーバー側の値を返す */
    public async put(
        userId: number | null,
        settings: Record<string, unknown>,
        baseUpdatedAt: number,
    ): Promise<apid.ClientSettingsResponse> {
        if (Object.hasOwn(settings, 'dashboardLayouts')) throw new Error('InvalidClientSettings');
        const normalizedUserId = userId ?? 0;
        const connection = await this.dbOperator.getConnection();
        return this.withConnectionLock(connection, () =>
            this.withUserLock(normalizedUserId, () =>
                this.putTransaction(connection, normalizedUserId, settings, baseUpdatedAt),
            ),
        );
    }

    /** 個人レイアウトを取得する。認証無効環境では共有匿名行を読まず、ローカル用初期値を返す。 */
    public async getDashboardLayouts(
        userId: number | null,
    ): Promise<Record<DashboardDevice, DashboardPersonalLayoutEntry>> {
        if (userId === null) return this.emptyDashboardLayouts();
        const repository = (await this.dbOperator.getConnection()).getRepository(ClientSetting);
        const entity = await repository.findOneBy({ userId });
        if (entity === null) return this.emptyDashboardLayouts();
        try {
            const settings = JSON.parse(entity.settings) as Record<string, unknown>;
            return this.normalizeDashboardLayouts(settings.dashboardLayouts);
        } catch {
            return this.emptyDashboardLayouts();
        }
    }

    /** 認証ユーザーの端末別個人設定を compare-and-swap で保存する。匿名利用は必ずクライアントローカルに留める。 */
    public async putDashboardLayout(
        userId: number | null,
        device: DashboardDevice,
        value: DashboardPersonalLayoutEntry,
        baseRevision: number,
    ): Promise<Record<DashboardDevice, DashboardPersonalLayoutEntry>> {
        if (userId === null) throw new Error('DashboardPersonalSettingsAnonymousLocalOnly');
        if (!DASHBOARD_DEVICES.includes(device) || !Number.isSafeInteger(baseRevision) || baseRevision < 0) {
            throw new Error('DashboardPersonalSettingsInvalid');
        }
        const normalizedValue = this.validateDashboardEntry(value, device);
        const connection = await this.dbOperator.getConnection();
        return this.withConnectionLock(connection, () =>
            this.withUserLock(userId, async () => {
                for (let attempt = 0; attempt < 5; attempt++) {
                    const result = await connection.transaction(async manager => {
                        const repository = manager.getRepository(ClientSetting);
                        const entity = await repository.findOneBy({ userId });
                        const settings =
                            entity === null ? {} : (JSON.parse(entity.settings) as Record<string, unknown>);
                        const current = this.normalizeDashboardLayouts(settings.dashboardLayouts);
                        if (current[device].revision !== baseRevision) {
                            throw Object.assign(new Error('DashboardPersonalLayoutConflict'), {
                                current: current[device],
                                personal: current,
                            });
                        }
                        current[device] = { ...normalizedValue, revision: baseRevision + 1, updatedAt: Date.now() };
                        settings.dashboardLayouts = { layouts: current };
                        const updatedAt = Math.max(Date.now(), (entity?.updatedAt ?? 0) + 1);
                        const serialized = JSON.stringify(settings);
                        if (entity === null) {
                            try {
                                await repository.insert(repository.create({ userId, settings: serialized, updatedAt }));
                                return { saved: true, current };
                            } catch (error) {
                                if (this.isDuplicateClientSettingError(error)) return { saved: false, current };
                                throw error;
                            }
                        }
                        const update = await repository.update(
                            { userId, updatedAt: entity.updatedAt },
                            { settings: serialized, updatedAt },
                        );
                        return { saved: update.affected === 1, current };
                    });
                    if (result.saved) return result.current;
                }
                const latest = await this.getDashboardLayouts(userId);
                throw Object.assign(new Error('DashboardPersonalLayoutConflict'), {
                    current: latest[device],
                    personal: latest,
                });
            }),
        );
    }

    private isDuplicateClientSettingError(error: unknown): boolean {
        if (typeof error !== 'object' || error === null) return false;
        const wrapper = error as {
            code?: unknown;
            message?: unknown;
            driverError?: { code?: unknown; message?: unknown };
        };
        const value = wrapper.driverError ?? wrapper;
        return (
            value.code === 'ER_DUP_ENTRY' ||
            value.code === '23505' || // PostgreSQL unique_violation
            value.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
            value.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
            (value.code === 'SQLITE_CONSTRAINT' &&
                typeof value.message === 'string' &&
                value.message.includes('UNIQUE'))
        );
    }

    private async withUserLock<T>(normalizedUserId: number, operation: () => Promise<T>): Promise<T> {
        let putTails = ClientSettingsApiModel.putTailsByOperator.get(this.dbOperator);
        if (putTails === undefined) {
            putTails = new Map<number, Promise<void>>();
            ClientSettingsApiModel.putTailsByOperator.set(this.dbOperator, putTails);
        }
        const previous = putTails.get(normalizedUserId) ?? Promise.resolve();
        let release!: () => void;
        const current = new Promise<void>(resolve => (release = resolve));
        const tail = previous.then(() => current);
        putTails.set(normalizedUserId, tail);
        await previous;
        try {
            return await operation();
        } finally {
            release();
            if (putTails.get(normalizedUserId) === tail) putTails.delete(normalizedUserId);
        }
    }

    private async withConnectionLock<T>(connection: DataSource, operation: () => Promise<T>): Promise<T> {
        const databaseType = connection.options.type as string;
        if (databaseType !== 'sqlite' && databaseType !== 'better-sqlite3') {
            return operation();
        }
        const previous = ClientSettingsApiModel.writeTailsByConnection.get(connection) ?? Promise.resolve();
        let release!: () => void;
        const current = new Promise<void>(resolve => (release = resolve));
        const tail = previous.then(() => current);
        ClientSettingsApiModel.writeTailsByConnection.set(connection, tail);
        await previous;
        try {
            return await operation();
        } finally {
            release();
            if (ClientSettingsApiModel.writeTailsByConnection.get(connection) === tail) {
                ClientSettingsApiModel.writeTailsByConnection.delete(connection);
            }
        }
    }

    private emptyDashboardLayouts(): Record<DashboardDevice, DashboardPersonalLayoutEntry> {
        return {
            desktop: { mode: 'inherit', layout: null, baseDefaultRevision: null, updatedAt: 0, revision: 0 },
            tablet: { mode: 'inherit', layout: null, baseDefaultRevision: null, updatedAt: 0, revision: 0 },
            mobile: { mode: 'inherit', layout: null, baseDefaultRevision: null, updatedAt: 0, revision: 0 },
        };
    }

    private normalizeDashboardLayouts(value: unknown): Record<DashboardDevice, DashboardPersonalLayoutEntry> {
        const rawSettings =
            typeof value === 'object' && value !== null && !Array.isArray(value)
                ? (value as Record<string, unknown>).layouts
                : undefined;
        const raw =
            typeof rawSettings === 'object' && rawSettings !== null && !Array.isArray(rawSettings)
                ? (rawSettings as Record<string, unknown>)
                : {};
        const result = this.emptyDashboardLayouts();
        for (const device of DASHBOARD_DEVICES) {
            const entry = raw[device];
            if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
            const candidate = entry as Record<string, unknown>;
            if (candidate.mode === 'inherit') {
                result[device] = {
                    mode: 'inherit',
                    layout: null,
                    baseDefaultRevision: this.nonNegativeInt(candidate.baseDefaultRevision),
                    updatedAt: this.nonNegativeInt(candidate.updatedAt) ?? 0,
                    revision: this.nonNegativeInt(candidate.revision) ?? 0,
                };
            } else if (candidate.mode === 'custom') {
                const normalized = validateSharedDashboardLayout(candidate.layout);
                if (normalized.layout === null) continue;
                result[device] = {
                    mode: 'custom',
                    layout: normalized.layout,
                    baseDefaultRevision: this.nonNegativeInt(candidate.baseDefaultRevision),
                    updatedAt: this.nonNegativeInt(candidate.updatedAt) ?? 0,
                    revision: this.nonNegativeInt(candidate.revision) ?? 0,
                };
            }
        }
        return result;
    }

    private validateDashboardEntry(
        value: DashboardPersonalLayoutEntry,
        device: DashboardDevice,
    ): DashboardPersonalLayoutEntry {
        if (value.mode === 'inherit') {
            if (
                !Number.isSafeInteger(value.revision) ||
                value.revision < 0 ||
                !(
                    value.baseDefaultRevision === null ||
                    (Number.isSafeInteger(value.baseDefaultRevision) && value.baseDefaultRevision >= 0)
                )
            ) {
                throw new Error('DashboardPersonalSettingsInvalid');
            }
            return {
                mode: 'inherit',
                layout: null,
                baseDefaultRevision: value.baseDefaultRevision,
                updatedAt: 0,
                revision: value.revision,
            };
        }
        if (value.mode !== 'custom') throw new Error('DashboardPersonalSettingsInvalid');
        const result = validateSharedDashboardLayout(value.layout);
        if (result.layout === null)
            throw new Error(`DashboardPersonalSettingsInvalid:${device}:${result.errors.join('; ')}`);
        if (
            !Number.isSafeInteger(value.revision) ||
            value.revision < 0 ||
            !(
                value.baseDefaultRevision === null ||
                (Number.isSafeInteger(value.baseDefaultRevision) && value.baseDefaultRevision >= 0)
            )
        ) {
            throw new Error('DashboardPersonalSettingsInvalid');
        }
        return { ...value, layout: result.layout, updatedAt: 0 };
    }

    private nonNegativeInt(value: unknown): number | null {
        return Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : null;
    }

    private async putTransaction(
        connection: DataSource,
        normalizedUserId: number,
        settings: Record<string, unknown>,
        baseUpdatedAt: number,
    ): Promise<apid.ClientSettingsResponse> {
        for (let attempt = 0; attempt < 5; attempt++) {
            const result = await connection.transaction(async manager => {
                const repository = manager.getRepository(ClientSetting);
                const entity = await repository.findOneBy({ userId: normalizedUserId });
                if (entity !== null && entity.updatedAt > baseUpdatedAt) {
                    throw Object.assign(new Error('ClientSettingsConflict'), { response: this.toResponse(entity) });
                }
                const nextSettings = { ...settings };
                if (entity !== null) {
                    const currentSettings = JSON.parse(entity.settings) as Record<string, unknown>;
                    if (Object.hasOwn(currentSettings, 'dashboardLayouts'))
                        nextSettings.dashboardLayouts = currentSettings.dashboardLayouts;
                }
                const serialized = JSON.stringify(nextSettings);
                const updatedAt = Math.max(Date.now(), baseUpdatedAt + 1, (entity?.updatedAt ?? 0) + 1);
                if (entity === null) {
                    try {
                        const inserted = repository.create({
                            userId: normalizedUserId,
                            settings: serialized,
                            updatedAt,
                        });
                        await repository.insert(inserted);
                        return { saved: true, response: this.toResponse(inserted) };
                    } catch (error) {
                        if (this.isDuplicateClientSettingError(error)) return { saved: false, response: null };
                        throw error;
                    }
                }
                const update = await repository.update(
                    { userId: normalizedUserId, updatedAt: entity.updatedAt },
                    { settings: serialized, updatedAt },
                );
                return {
                    saved: update.affected === 1,
                    response: { settings: nextSettings, updatedAt },
                };
            });
            if (result.saved && result.response !== null) return result.response;
        }
        const current = await this.get(normalizedUserId);
        if (current.updatedAt > baseUpdatedAt) {
            throw Object.assign(new Error('ClientSettingsConflict'), { response: current });
        }
        throw new Error('ClientSettingsConflict');
    }

    private toResponse(entity: ClientSetting): apid.ClientSettingsResponse {
        return { settings: JSON.parse(entity.settings) as Record<string, unknown>, updatedAt: entity.updatedAt };
    }
}
