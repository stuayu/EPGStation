import { inject, injectable } from 'inversify';
import AppSetting from '../../db/entities/AppSetting';
import ILogger from '../ILogger';
import ILoggerModel from '../ILoggerModel';
import IDBOperator from './IDBOperator';
import IAppSettingDB from './IAppSettingDB';
@injectable()
export default class AppSettingDB implements IAppSettingDB {
    private log: ILogger;
    constructor(
        @inject('IDBOperator') private op: IDBOperator,
        @inject('ILoggerModel') logger: ILoggerModel,
    ) {
        this.log = logger.getLogger();
    }
    async getAll() {
        const c = await this.op.getConnection();
        const rows = await c.getRepository(AppSetting).find();
        const result: Record<string, unknown> = {};
        for (const row of rows) {
            try {
                result[row.key] = JSON.parse(row.value);
            } catch (err) {
                // 値が壊れている行があっても getAll() 全体を落とさない (設定画面・ダッシュボード・
                // 通知が軒並み動かなくなるのを防ぐ)。壊れた行はログに残しつつ無視する
                this.log.system.error(`AppSettingDB: failed to parse value for key "${row.key}"`);
                this.log.system.error(err);
            }
        }
        return result;
    }
    async getEntry(key: string): Promise<{ value: unknown; updatedAt: number } | null> {
        const c = await this.op.getConnection();
        const row = await c.getRepository(AppSetting).findOneBy({ key });
        if (row === null) return null;
        let value: unknown = null;
        try {
            value = JSON.parse(row.value);
        } catch (err) {
            this.log.system.error(`AppSettingDB: failed to parse value for key "${key}"`);
            this.log.system.error(err);
        }
        return { value, updatedAt: Number(row.updatedAt) };
    }
    async compareAndSwap(key: string, expectedUpdatedAt: number | null, value: unknown): Promise<boolean> {
        const c = await this.op.getConnection();
        const repository = c.getRepository(AppSetting);
        const updatedAt = Math.max(Date.now(), (expectedUpdatedAt ?? 0) + 1);
        const serialized = JSON.stringify(value);
        if (expectedUpdatedAt === null) {
            try {
                await repository.insert(repository.create({ key, value: serialized, updatedAt }));
                return true;
            } catch (error) {
                if (AppSettingDB.isUniqueConstraintError(error)) return false;
                throw error;
            }
        }
        const result = await repository.update({ key, updatedAt: expectedUpdatedAt }, { value: serialized, updatedAt });
        return result.affected === 1;
    }
    private static isUniqueConstraintError(error: unknown): boolean {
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
    async upsert(values: Record<string, unknown>) {
        const c = await this.op.getConnection();
        const repo = c.getRepository(AppSetting);
        for (const [key, value] of Object.entries(values)) {
            if (key !== 'dashboard') {
                await repo.save(repo.create({ key, value: JSON.stringify(value), updatedAt: Date.now() }));
                continue;
            }
            if (
                typeof value !== 'object' ||
                value === null ||
                Array.isArray(value) ||
                Object.hasOwn(value, 'systemLayouts')
            ) {
                throw new Error('DashboardSystemLayoutsUseDedicatedApi');
            }
            let saved = false;
            for (let attempt = 0; attempt < 5 && saved === false; attempt++) {
                const current = await this.getEntry(key);
                const currentValue =
                    typeof current?.value === 'object' && current.value !== null && !Array.isArray(current.value)
                        ? (current.value as Record<string, unknown>)
                        : {};
                const next = { ...(value as Record<string, unknown>) };
                if (Object.hasOwn(currentValue, 'systemLayouts')) next.systemLayouts = currentValue.systemLayouts;
                saved = await this.compareAndSwap(key, current?.updatedAt ?? null, next);
            }
            if (saved === false) throw new Error('AppSettingConflict:dashboard');
        }
    }
}
