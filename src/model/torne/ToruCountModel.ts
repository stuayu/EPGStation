import { inject, injectable } from 'inversify';
import { ITorneClient } from './ITorneClient';
import { IToruCountModel, ToruChannelIdentity } from './IToruCountModel';
import ToruCountCache from './ToruCountCache';
import ToruCountMatcher from './ToruCountMatcher';
import ToruCountParser from './ToruCountParser';
import ToruCountStatistics from './ToruCountStatistics';
import { toruProgramGroupKey } from './ToruProgramKey';
import {
    RegionalToruRecord,
    ToruBroadcastGroup,
    ToruCacheSnapshot,
    ToruProgramCount,
    ToruProgramIdentity,
} from './ToruCountTypes';

@injectable()
export default class ToruCountModel implements IToruCountModel {
    private readonly parser = new ToruCountParser();
    private readonly statistics = new ToruCountStatistics();
    private readonly matcher = new ToruCountMatcher();
    private readonly cache = new ToruCountCache();
    private refreshPromise: Promise<boolean> | null = null;
    private lastAttemptAt = 0;
    private lastManualAttemptAt = 0;
    private failures = 0;

    public constructor(@inject('ITorneClient') private readonly client: ITorneClient) {}

    /**
     * 地域 10〜62 を順に取得し、少なくとも 1 地域を解析できたときにキャッシュを置き換える。
     * 同時更新は一本化し、失敗時は直近成功データを保持する。
     * @param channels 受信可能なEPGチャンネル
     * @param programs 現在のEPG番組
     * @param now 現在時刻
     * @return 更新成功
     */
    public refresh(
        _channels: readonly ToruChannelIdentity[],
        programs: readonly ToruProgramIdentity[],
        now = new Date(),
    ): Promise<boolean> {
        if (this.refreshPromise !== null) return this.refreshPromise;
        const retryMinutes = [15, 30, 60, 180];
        const waitMs =
            this.failures > 0
                ? retryMinutes[Math.min(this.failures - 1, retryMinutes.length - 1)] * 60_000
                : 3 * 60 * 60_000;
        if (this.lastAttemptAt > 0 && now.getTime() - this.lastAttemptAt < waitMs) return Promise.resolve(false);
        this.lastAttemptAt = now.getTime();
        this.refreshPromise = this.doRefresh(programs, now).finally(() => {
            this.refreshPromise = null;
        });
        return this.refreshPromise;
    }

    /**
     * 管理者の手動更新。手動要求同士は15分で制限し、実行中の更新と一本化する。
     * @param channels 受信可能なEPGチャンネル
     * @param programs 現在のEPG番組
     * @param now 現在時刻
     * @return 更新成功
     */
    public refreshManually(
        _channels: readonly ToruChannelIdentity[],
        programs: readonly ToruProgramIdentity[],
        now = new Date(),
    ): Promise<boolean> {
        if (this.refreshPromise !== null) return this.refreshPromise;
        if (this.lastManualAttemptAt > 0 && now.getTime() - this.lastManualAttemptAt < 15 * 60_000) {
            return Promise.resolve(false);
        }
        this.lastManualAttemptAt = now.getTime();
        this.lastAttemptAt = now.getTime();
        this.refreshPromise = this.doRefresh(programs, now).finally(() => {
            this.refreshPromise = null;
        });
        return this.refreshPromise;
    }

    /** EPG 更新後に外部取得をせず既存データを再照合する。 */
    public async rematch(programs: readonly ToruProgramIdentity[]): Promise<void> {
        const previous = this.cache.snapshot();
        if (previous === null) return;
        const built = await this.buildProgramCounts(
            previous.regionalRecords,
            programs,
            previous.updatedAt,
            new Date(previous.rangeStart),
            previous.rangeDays,
        );
        this.cache.replaceData(
            previous.regionalRecords,
            built.statistics,
            previous.updatedAt,
            previous.rangeStart,
            previous.rangeDays,
            built.programCounts,
            previous.regions,
        );
    }

    public snapshot(): ToruCacheSnapshot | null {
        return this.cache.snapshot();
    }

    /** 永続化された正常キャッシュを検証して復元する。 */
    public restoreCache(serialized: string): boolean {
        return this.cache.restore(serialized);
    }

    /** 永続化へ渡す検証済みキャッシュを JSON 化する。 */
    public serializeCache(): string | null {
        return this.cache.serialize();
    }

    public serializeCacheChunks(): AsyncIterable<string> {
        return this.cache.serializeChunks();
    }

    private async doRefresh(programs: readonly ToruProgramIdentity[], now: Date): Promise<boolean> {
        const startDate = getJstDayStart(now);
        const records: RegionalToruRecord[] = [];
        const successfulRegions: number[] = [];
        try {
            // Torne は地域番号 10〜62 を順番に要求する。存在しない地域の失敗は欠損として扱う。
            for (let regionId = 10; regionId <= 62; regionId += 1) {
                try {
                    const payload = await this.client.fetchRegion(regionId, startDate, 8);
                    for (const record of await this.parser.parseYielding(payload))
                        records.push({ ...record, regionId });
                    successfulRegions.push(regionId);
                } catch (_error) {
                    // 全国に存在しない地域や応答不能な地域があっても、残りの地域を集計する。
                }
            }
            if (successfulRegions.length === 0) throw new Error('No Torne regions could be read');
            const built = await this.buildProgramCounts(records, programs, now.getTime(), startDate, 8);
            this.cache.replaceData(
                records,
                built.statistics,
                now.getTime(),
                startDate.toISOString(),
                8,
                built.programCounts,
                successfulRegions,
            );
            this.failures = 0;
            return true;
        } catch (_error) {
            this.failures += 1;
            return false;
        }
    }

    private async buildProgramCounts(
        records: readonly RegionalToruRecord[],
        programs: readonly ToruProgramIdentity[],
        updatedAt: number,
        rangeStart: Date,
        rangeDays: number,
    ): Promise<{ programCounts: Record<string, ToruProgramCount>; statistics: ToruCacheSnapshot['statistics'] }> {
        const rangeEnd = rangeStart.getTime() + rangeDays * 24 * 60 * 60_000;
        const inRangePrograms: ToruProgramIdentity[] = [];
        for (let index = 0; index < programs.length; index += 1) {
            const program = programs[index];
            const start = program.startAt instanceof Date ? program.startAt.getTime() : program.startAt;
            if (start >= rangeStart.getTime() && start < rangeEnd) inRangePrograms.push(program);
            if (index > 0 && index % BUILD_YIELD_INTERVAL === 0) await yieldToEventLoop();
        }

        const localByProgram = new Map<string, LocalToruProgram>();
        await this.matcher.forEachMatchYielding(records, inRangePrograms, (record, candidates) => {
            if (Array.isArray(candidates)) {
                for (const program of candidates) addMatchedProgram(localByProgram, program, record);
            } else {
                addMatchedProgram(localByProgram, candidates, record);
            }
        });

        const pairOwners = new Map<string, string>();
        const conflictingPairs = new Set<string>();
        let processed = 0;
        for (const local of localByProgram.values()) {
            const owner = pairOwners.get(local.pairKey);
            if (owner === undefined) pairOwners.set(local.pairKey, local.nationalKey);
            else if (owner !== local.nationalKey) conflictingPairs.add(local.pairKey);
            if (++processed % BUILD_YIELD_INTERVAL === 0) await yieldToEventLoop();
        }

        const nationalGroups = new Map<string, NationalToruGroup>();
        processed = 0;
        for (const [programId, local] of localByProgram) {
            if (conflictingPairs.has(local.pairKey)) continue;
            let national = nationalGroups.get(local.nationalKey);
            if (national === undefined) {
                national = {
                    group: local.group,
                    programIds: [],
                    firstPairKey: local.pairKey,
                    firstCount: local.count,
                };
                nationalGroups.set(local.nationalKey, national);
            } else if (national.stationCounts !== undefined) {
                national.stationCounts.set(
                    local.pairKey,
                    Math.max(national.stationCounts.get(local.pairKey) ?? 0, local.count),
                );
            } else if (national.firstPairKey === local.pairKey) {
                national.firstCount = Math.max(national.firstCount, local.count);
            } else {
                national.stationCounts = new Map([
                    [national.firstPairKey, national.firstCount],
                    [local.pairKey, local.count],
                ]);
            }
            national.programIds.push(programId);
            if (++processed % BUILD_YIELD_INTERVAL === 0) await yieldToEventLoop();
        }

        const nationalValues: Array<{ group: ToruBroadcastGroup; count: number }> = [];
        processed = 0;
        for (const national of nationalGroups.values()) {
            if (national.group === 1) {
                nationalValues.push({
                    group: national.group,
                    count:
                        national.stationCounts === undefined
                            ? national.firstCount
                            : await sumStationCounts(national.stationCounts),
                });
            }
            if (++processed % BUILD_YIELD_INTERVAL === 0) await yieldToEventLoop();
        }
        // BS / CS の基準値は EPG の照合可否に左右されない全国値の分布から出す。
        const nationalSatelliteCounts = new Map<string, { group: ToruBroadcastGroup; count: number }>();
        for (const record of records) {
            if (record.group !== 2 && record.group !== 5) continue;
            const key = `${record.group}/${record.serviceId}/${record.eventId}`;
            const current = nationalSatelliteCounts.get(key);
            if (current === undefined) nationalSatelliteCounts.set(key, { group: record.group, count: record.count });
            else current.count = Math.max(current.count, record.count);
            if (++processed % BUILD_YIELD_INTERVAL === 0) await yieldToEventLoop();
        }
        for (const value of nationalSatelliteCounts.values()) {
            nationalValues.push(value);
            if (++processed % BUILD_YIELD_INTERVAL === 0) await yieldToEventLoop();
        }
        const statistics = this.statistics.calculateNational(nationalValues);
        // Keep the pre-national regional thresholds available for the local display mode.
        const localStatistics = this.statistics.calculate(records);
        const programCounts: Record<string, ToruProgramCount> = {};
        processed = 0;
        for (const [nationalKey, national] of nationalGroups) {
            const count =
                national.stationCounts === undefined
                    ? national.firstCount
                    : await sumStationCounts(national.stationCounts);
            const stationCount = national.stationCounts?.size ?? 1;
            const highlightBase = statistics.highlightBases[national.group] ?? null;
            const ratio = this.statistics.ratio(count, highlightBase);
            for (const programId of national.programIds) {
                const local = localByProgram.get(programId);
                if (local === undefined || local.nationalKey !== nationalKey) continue;
                const localHighlightBase = localStatistics[local.winningRegionId]?.highlightBases[local.group] ?? null;
                const localRatio = this.statistics.ratio(local.count, localHighlightBase);
                programCounts[programId] = {
                    count,
                    stationCount,
                    localCount: local.count,
                    localHighlightBase,
                    localRatio,
                    localPopularityLevel: this.statistics.level(localRatio),
                    highlightBase,
                    ratio,
                    popularityLevel: this.statistics.level(ratio),
                    regions: [...local.regions].sort((a, b) => a - b),
                    updatedAt,
                };
                if (++processed % BUILD_YIELD_INTERVAL === 0) await yieldToEventLoop();
            }
        }
        return { programCounts, statistics };
    }
}

const BUILD_YIELD_INTERVAL = 8192;

interface NationalToruGroup {
    group: ToruBroadcastGroup;
    programIds: string[];
    firstPairKey: string;
    firstCount: number;
    stationCounts?: Map<string, number>;
}

interface LocalToruProgram {
    pairKey: string;
    group: ToruBroadcastGroup;
    count: number;
    winningRegionId: number;
    regions: Set<number>;
    nationalKey: string;
}

function addMatchedProgram(
    localByProgram: Map<string, LocalToruProgram>,
    program: ToruProgramIdentity,
    record: RegionalToruRecord,
): void {
    const pairKey = `${record.group}/${record.serviceId}/${record.eventId}`;
    const nationalKey = toruProgramGroupKey(program, record.group);
    const current = localByProgram.get(program.id);
    if (current === undefined) {
        localByProgram.set(program.id, {
            pairKey,
            group: record.group,
            count: record.count,
            winningRegionId: record.regionId,
            regions: new Set([record.regionId]),
            nationalKey,
        });
    } else if (current.pairKey === pairKey && current.nationalKey === nationalKey) {
        if (record.count > current.count) current.winningRegionId = record.regionId;
        current.count = Math.max(current.count, record.count);
        current.regions.add(record.regionId);
    }
}

async function sumStationCounts(stationCounts: Map<string, number>): Promise<number> {
    let sum = 0;
    let processed = 0;
    for (const count of stationCounts.values()) {
        sum += count;
        if (++processed % BUILD_YIELD_INTERVAL === 0) await yieldToEventLoop();
    }
    return sum;
}

function yieldToEventLoop(): Promise<void> {
    return new Promise(resolve => setImmediate(resolve));
}

export function getJstDayStart(now: Date): Date {
    const jst = new Date(now.getTime() + 9 * 60 * 60_000);
    jst.setUTCHours(0, 0, 0, 0);
    return new Date(jst.getTime() - 9 * 60 * 60_000);
}
