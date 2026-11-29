export default interface IAppSettingDB {
    getAll(): Promise<Record<string, unknown>>;
    getEntry(key: string): Promise<{ value: unknown; updatedAt: number } | null>;
    compareAndSwap(key: string, expectedUpdatedAt: number | null, value: unknown): Promise<boolean>;
    upsert(values: Record<string, unknown>): Promise<void>;
}
