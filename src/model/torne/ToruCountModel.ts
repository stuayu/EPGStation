import { inject, injectable } from 'inversify';
import { ITorneClient } from './ITorneClient';
import { IToruCountModel, ToruChannelIdentity } from './IToruCountModel';
import ToruCountCache from './ToruCountCache';
import ToruCountMatcher from './ToruCountMatcher';
import ToruCountParser from './ToruCountParser';
import ToruCountStatistics from './ToruCountStatistics';
import { RegionalToruRecord, ToruCacheSnapshot, ToruProgramCount, ToruProgramIdentity } from './ToruCountTypes';
import { toruRegionsOfService } from './ToruRegion';

const GROUP_BY_TYPE: Record<string, 1 | 2 | 5> = {
    GR: 1,
    BS: 2,
    CS: 5,
    ...Object.fromEntries(Array.from({ length: 40 }, (_value, index) => [`NW${index + 1}`, 1])),
};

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
     * 全地域を取得し、全解析が成功した場合に限って旧キャッシュを置換する。
     * 同時更新は一本化し、失敗時は直近成功データを保持する。
     * @param channels 受信可能なEPGチャンネル
     * @param programs 現在のEPG番組
     * @param now 現在時刻
     * @return 更新成功
     */
    public refresh(
        channels: readonly ToruChannelIdentity[],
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
        this.refreshPromise = this.doRefresh(channels, programs, now).finally(() => {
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
        channels: readonly ToruChannelIdentity[],
        programs: readonly ToruProgramIdentity[],
        now = new Date(),
    ): Promise<boolean> {
        if (this.refreshPromise !== null) return this.refreshPromise;
        if (this.lastManualAttemptAt > 0 && now.getTime() - this.lastManualAttemptAt < 15 * 60_000) {
            return Promise.resolve(false);
        }
        this.lastManualAttemptAt = now.getTime();
        this.lastAttemptAt = now.getTime();
        this.refreshPromise = this.doRefresh(channels, programs, now).finally(() => {
            this.refreshPromise = null;
        });
        return this.refreshPromise;
    }

    /** EPG 更新後に外部取得をせず既存データを再照合する。 */
    public rematch(programs: readonly ToruProgramIdentity[]): void {
        const previous = this.cache.snapshot();
        if (previous === null) return;
        const counts = this.buildProgramCounts(
            previous.regionalRecords,
            previous.statistics,
            programs,
            previous.updatedAt,
            new Date(previous.rangeStart),
            previous.rangeDays,
        );
        this.cache.replaceData(
            previous.regionalRecords,
            previous.statistics,
            previous.updatedAt,
            previous.rangeStart,
            previous.rangeDays,
            counts,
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

    private async doRefresh(
        channels: readonly ToruChannelIdentity[],
        programs: readonly ToruProgramIdentity[],
        now: Date,
    ): Promise<boolean> {
        const serviceMap = new Map<string, number>();
        const regions = new Set<number>();
        for (const channel of channels) {
            const group = GROUP_BY_TYPE[channel.type];
            if (!channel.isWatchable || group === undefined) continue;
            serviceMap.set(`${group}/${channel.serviceId}`, channel.networkId);
            if (channel.type === 'GR' || /^NW(?:[1-9]|[1-3]\d|40)$/.test(channel.type)) {
                for (const regionId of toruRegionsOfService(channel.serviceId)) regions.add(regionId);
            }
        }
        if (serviceMap.size === 0) return false;
        if (regions.size === 0) regions.add(23);
        const startDate = getJstDayStart(now);
        const records: RegionalToruRecord[] = [];
        try {
            for (const regionId of [...regions].sort((a, b) => a - b)) {
                const payload = await this.client.fetchRegion(regionId, startDate, 8);
                for (const record of this.parser.parse(payload)) records.push({ ...record, regionId });
            }
            const statistics = this.statistics.calculate(records);
            const programCounts = this.buildProgramCounts(records, statistics, programs, now.getTime(), startDate, 8);
            this.cache.replaceData(records, statistics, now.getTime(), startDate.toISOString(), 8, programCounts);
            this.failures = 0;
            return true;
        } catch (_error) {
            this.failures += 1;
            return false;
        }
    }

    private buildProgramCounts(
        records: readonly RegionalToruRecord[],
        statistics: ToruCacheSnapshot['statistics'],
        programs: readonly ToruProgramIdentity[],
        updatedAt: number,
        rangeStart: Date,
        rangeDays: number,
    ): Record<string, ToruProgramCount> {
        const result: Record<string, ToruProgramCount> = {};
        const rangeEnd = rangeStart.getTime() + rangeDays * 24 * 60 * 60_000;
        const inRangePrograms = programs.filter(program => {
            const start = program.startAt instanceof Date ? program.startAt.getTime() : program.startAt;
            return start >= rangeStart.getTime() && start < rangeEnd;
        });
        for (const { programId, record } of this.matcher.match(records, inRangePrograms)) {
            const base = statistics[record.regionId]?.highlightBases[record.group] ?? null;
            const ratio = this.statistics.ratio(record.count, base);
            const current = result[programId];
            if (current !== undefined && current.count >= record.count) {
                // 広域局は複数の都府県で同じ番組に当たる。地域の絞り込みで拾えるように覚える
                if (!current.regions.includes(record.regionId)) current.regions.push(record.regionId);
                continue;
            }
            result[programId] = {
                count: record.count,
                highlightBase: base,
                ratio,
                popularityLevel: this.statistics.level(ratio),
                // 先頭は採用したトル数の地域
                regions: [record.regionId, ...(current?.regions.filter(id => id !== record.regionId) ?? [])],
                updatedAt,
            };
        }
        return result;
    }
}

export function getJstDayStart(now: Date): Date {
    const jst = new Date(now.getTime() + 9 * 60 * 60_000);
    jst.setUTCHours(0, 0, 0, 0);
    return new Date(jst.getTime() - 9 * 60 * 60_000);
}
