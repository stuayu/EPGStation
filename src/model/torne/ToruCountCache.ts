import { RegionalToruRecord, ToruCacheSnapshot, ToruStatistics } from './ToruCountTypes';

/** Atomic in-memory cache; persistence adapters can store/export snapshot(). */
export default class ToruCountCache {
    private current: ToruCacheSnapshot | null = null;

    /** @return 現在の読み取り専用スナップショット */
    public snapshot(): ToruCacheSnapshot | null {
        return this.current === null ? null : cloneSnapshot(this.current);
    }

    /**
     * 全地域取得が成功した後にのみ新しい世代へ置換する。
     * @param input 新しい完全なデータセット
     */
    public replace(input: Omit<ToruCacheSnapshot, 'schemaVersion'>): void {
        validateSnapshot(input);
        this.current = cloneSnapshot({ ...input, schemaVersion: 1 });
    }

    /** @param serialized JSON 保存値 @return 復元成功 여부 */
    public restore(serialized: string): boolean {
        try {
            const value: unknown = JSON.parse(serialized);
            if (!isSnapshot(value)) return false;
            validateSnapshot(value);
            this.current = cloneSnapshot(value);
            return true;
        } catch (_error) {
            return false;
        }
    }

    /** @return 永続化に使う JSON */
    public serialize(): string | null {
        return this.current === null ? null : JSON.stringify(this.current);
    }

    /**
     * 地域別生データを新しい EPG に再照合した結果から表示キャッシュを置換する。
     * @param records 地域別レコード
     * @param statistics 地域別統計
     * @param updatedAt 取得時刻
     * @param rangeStart 対象期間開始
     * @param rangeDays 対象日数
     */
    public replaceData(
        records: RegionalToruRecord[],
        statistics: Record<number, ToruStatistics>,
        updatedAt: number,
        rangeStart: string,
        rangeDays: number,
        programCounts: ToruCacheSnapshot['programCounts'] = {},
    ): void {
        const regions = [...new Set(records.map(item => item.regionId))].sort((a, b) => a - b);
        this.replace({
            updatedAt,
            rangeStart,
            rangeDays,
            regions,
            regionalRecords: records,
            statistics,
            programCounts,
        });
    }
}

function validateSnapshot(value: Omit<ToruCacheSnapshot, 'schemaVersion'> | ToruCacheSnapshot): void {
    const invalidMetadata =
        !Number.isFinite(value.updatedAt) ||
        value.updatedAt > Date.now() ||
        !Number.isInteger(value.rangeDays) ||
        value.rangeDays <= 0 ||
        !Number.isFinite(Date.parse(value.rangeStart));
    const invalidCollections =
        !Array.isArray(value.regions) ||
        !Array.isArray(value.regionalRecords) ||
        typeof value.statistics !== 'object' ||
        value.statistics === null ||
        typeof value.programCounts !== 'object' ||
        value.programCounts === null;
    if (invalidMetadata || invalidCollections) {
        throw new Error('Invalid Toru cache snapshot');
    }
    if (value.regions.some(region => !Number.isInteger(region) || region < 10 || region > 62)) {
        throw new Error('Invalid Toru cache regions');
    }
    for (const record of value.regionalRecords) {
        const invalidRecord =
            !Number.isInteger(record.regionId) ||
            record.regionId < 10 ||
            record.regionId > 62 ||
            ![1, 2, 5].includes(record.group) ||
            !Number.isInteger(record.serviceId) ||
            record.serviceId < 0 ||
            record.serviceId > 65535 ||
            !Number.isInteger(record.eventId) ||
            record.eventId < 0 ||
            record.eventId > 65535 ||
            !Number.isInteger(record.count) ||
            record.count < 0 ||
            record.count > 0xffffffff;
        if (invalidRecord) {
            throw new Error('Invalid Toru cache record');
        }
    }
}

function isSnapshot(value: unknown): value is ToruCacheSnapshot {
    return typeof value === 'object' && value !== null && (value as ToruCacheSnapshot).schemaVersion === 1;
}

function cloneSnapshot(value: ToruCacheSnapshot): ToruCacheSnapshot {
    return JSON.parse(JSON.stringify(value)) as ToruCacheSnapshot;
}
