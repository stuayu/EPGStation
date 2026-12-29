import { RegionalToruRecord, ToruCacheSnapshot, ToruStatistics } from './ToruCountTypes';

/** Atomic in-memory cache; persistence adapters can store/export snapshot(). */
export default class ToruCountCache {
    private current: ToruCacheSnapshot | null = null;

    /** @return 現在の読み取り専用スナップショット。参照専用として共有する */
    public snapshot(): ToruCacheSnapshot | null {
        return this.current;
    }

    /**
     * 検証済みスナップショットに置き換える。
     * @param input 新しい完全なデータセット
     */
    public replace(input: Omit<ToruCacheSnapshot, 'schemaVersion'>): void {
        validateSnapshot(input);
        this.current = cloneSnapshot({ ...input, schemaVersion: 2 });
    }

    /** @param serialized JSON 保存値 @return 復元成功 여부 */
    public restore(serialized: string): boolean {
        try {
            const value: unknown = JSON.parse(serialized);
            if (!isSnapshot(value)) return false;
            validateSnapshot(value);
            // JSON.parse が新しいオブジェクトを作るため、ここでは再度全件を複製しない。
            this.current = value;
            return true;
        } catch (_error) {
            return false;
        }
    }

    /** @return 永続化に使う JSON */
    public serialize(): string | null {
        return this.current === null ? null : JSON.stringify(this.current);
    }

    /** 大きなキャッシュをイベントループへ制御を返しながら JSON 化する。 */
    public async *serializeChunks(): AsyncGenerator<string> {
        const snapshot = this.current;
        if (snapshot === null) return;
        const metadata = JSON.stringify({
            schemaVersion: snapshot.schemaVersion,
            updatedAt: snapshot.updatedAt,
            rangeStart: snapshot.rangeStart,
            rangeDays: snapshot.rangeDays,
            regions: snapshot.regions,
        });
        yield `${metadata.slice(0, -1)},"regionalRecords":[`;

        let first = true;
        let pendingRecords: string[] = [];
        for (const record of snapshot.regionalRecords) {
            pendingRecords.push(JSON.stringify(record));
            if (pendingRecords.length >= SERIALIZE_CHUNK_RECORDS) {
                yield `${first ? '' : ','}${pendingRecords.join(',')}`;
                first = false;
                pendingRecords = [];
                await yieldToEventLoop();
            }
        }
        if (pendingRecords.length > 0) yield `${first ? '' : ','}${pendingRecords.join(',')}`;
        yield `],"statistics":${JSON.stringify(snapshot.statistics)},"programCounts":{`;

        first = true;
        let pendingProgramCounts: string[] = [];
        for (const programId in snapshot.programCounts) {
            if (!Object.prototype.hasOwnProperty.call(snapshot.programCounts, programId)) continue;
            const serialized = `${first ? '' : ','}${JSON.stringify(programId)}:${JSON.stringify(snapshot.programCounts[programId])}`;
            first = false;
            pendingProgramCounts.push(serialized);
            if (pendingProgramCounts.length >= SERIALIZE_CHUNK_RECORDS) {
                yield pendingProgramCounts.join('');
                pendingProgramCounts = [];
                await yieldToEventLoop();
            }
        }
        if (pendingProgramCounts.length > 0) yield pendingProgramCounts.join('');
        yield '}}';
    }

    /**
     * 地域別生データを新しい EPG に再照合した結果から表示キャッシュを置換する。
     * @param records 地域別レコード
     * @param statistics 全国集計の統計
     * @param updatedAt 取得時刻
     * @param rangeStart 対象期間開始
     * @param rangeDays 対象日数
     */
    public replaceData(
        records: readonly RegionalToruRecord[],
        statistics: ToruStatistics,
        updatedAt: number,
        rangeStart: string,
        rangeDays: number,
        programCounts: ToruCacheSnapshot['programCounts'] = {},
        regionIds?: readonly number[],
    ): void {
        const regions = [...new Set(regionIds ?? records.map(item => item.regionId))].sort((a, b) => a - b);
        const snapshot: Omit<ToruCacheSnapshot, 'schemaVersion'> = {
            updatedAt,
            rangeStart,
            rangeDays,
            regions,
            regionalRecords: records,
            statistics,
            programCounts,
        };
        validateSnapshot(snapshot, false);
        this.current = { ...snapshot, schemaVersion: 2 };
    }
}

function validateSnapshot(
    value: Omit<ToruCacheSnapshot, 'schemaVersion'> | ToruCacheSnapshot,
    validateRecords = true,
): void {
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
    if (validateRecords)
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

const SERIALIZE_CHUNK_RECORDS = 8192;

function yieldToEventLoop(): Promise<void> {
    return new Promise(resolve => setImmediate(resolve));
}

function isSnapshot(value: unknown): value is ToruCacheSnapshot {
    return typeof value === 'object' && value !== null && (value as ToruCacheSnapshot).schemaVersion === 2;
}

function cloneSnapshot(value: ToruCacheSnapshot): ToruCacheSnapshot {
    return JSON.parse(JSON.stringify(value)) as ToruCacheSnapshot;
}
