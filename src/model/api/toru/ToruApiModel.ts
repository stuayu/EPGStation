import * as fs from 'fs';
import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import Program from '../../../db/entities/Program';
import IProgramDB from '../../db/IProgramDB';
import IChannelDB from '../../db/IChannelDB';
import IReserveDB from '../../db/IReserveDB';
import IRecordedDB from '../../db/IRecordedDB';
import IScheduleApiModel from '../schedule/IScheduleApiModel';
import { IToruCountModel } from '../../torne/IToruCountModel';
import IToruCountManageModel from '../../torne/IToruCountManageModel';
import IToruApiModel from './IToruApiModel';

@injectable()
export default class ToruApiModel implements IToruApiModel {
    private static readonly RANKING_CACHE_MS = 5_000;
    private static readonly RANKING_MAX_CONCURRENCY = 2;
    private cacheMtime = 0;
    private readonly rankingCache = new Map<
        string,
        { promise: Promise<apid.ToruRankingResponse>; expiresAt: number }
    >();
    private rankingRunning = 0;
    private readonly rankingWaiters: (() => void)[] = [];
    public constructor(
        @inject('IToruCountModel') private readonly toru: IToruCountModel,
        @inject('IToruCountManageModel') private readonly manager: IToruCountManageModel,
        @inject('IProgramDB') private readonly programs: IProgramDB,
        @inject('IChannelDB') private readonly channels: IChannelDB,
        @inject('IReserveDB') private readonly reserves: IReserveDB,
        @inject('IRecordedDB') private readonly recorded: IRecordedDB,
        @inject('IScheduleApiModel') private readonly schedules: IScheduleApiModel,
    ) {}

    public async counts(
        programIds?: number[],
        regionId?: number,
        groupId?: 1 | 2 | 5,
    ): Promise<apid.ToruCountsResponse> {
        await this.ensureCache();
        const snapshot = this.toru.snapshot();
        const countMap =
            snapshot !== null && Date.now() - snapshot.updatedAt < 24 * 60 * 60_000 ? snapshot.programCounts : {};
        const ids = programIds === undefined ? Object.keys(countMap).map(Number) : [...new Set(programIds)];
        const [programRows, channelRows] = await Promise.all([this.programs.findIds(ids), this.channels.findAll()]);
        const channelsById = new Map(channelRows.map(channel => [channel.id, channel]));
        const items = programRows.flatMap(program => {
            const count = countMap[String(program.id)];
            if (!count) return [];
            const item = this.toItem(
                program,
                count,
                snapshot?.updatedAt ?? null,
                channelsById.get(program.channelId)?.channelType,
            );
            if (item === null) return [];
            return item &&
                (regionId === undefined || item.regionId === regionId) &&
                (groupId === undefined || item.groupId === groupId)
                ? [item]
                : [];
        });
        return {
            updatedAt: snapshot?.updatedAt ?? null,
            stale: snapshot === null || Date.now() - snapshot.updatedAt >= 6 * 60 * 60_000,
            items,
        };
    }

    /**
     * ランキングは期間内の全番組と予約・録画の照会を伴い、1 回で数万行を扱う。
     * 同じ条件の要求が重なったときは 1 回の計算を共有し (同時に開いた複数の画面)、結果は短時間だけ再利用する。
     * 異なる条件の計算は同時 RANKING_MAX_CONCURRENCY 件までに絞る (Service のメモリと CPU を使い切らないため)
     */
    public async ranking(input: Record<string, unknown>): Promise<apid.ToruRankingResponse> {
        const key = JSON.stringify(
            Object.keys(input)
                .sort()
                .map(name => [name, input[name]]),
        );
        const now = Date.now();
        const cached = this.rankingCache.get(key);
        if (cached !== undefined && cached.expiresAt > now) return cached.promise;
        for (const [cachedKey, entry] of this.rankingCache) {
            if (entry.expiresAt <= now) this.rankingCache.delete(cachedKey);
        }
        const promise = this.runRankingLimited(input);
        // 計算中は期限を持たせず、完了後に結果の再利用期間を数える。失敗は残さない
        const entry = { promise, expiresAt: Number.MAX_SAFE_INTEGER };
        this.rankingCache.set(key, entry);
        promise.then(
            () => {
                entry.expiresAt = Date.now() + ToruApiModel.RANKING_CACHE_MS;
            },
            () => {
                if (this.rankingCache.get(key) === entry) this.rankingCache.delete(key);
            },
        );
        return promise;
    }

    private async runRankingLimited(input: Record<string, unknown>): Promise<apid.ToruRankingResponse> {
        while (this.rankingRunning >= ToruApiModel.RANKING_MAX_CONCURRENCY) {
            await new Promise<void>(resolve => this.rankingWaiters.push(resolve));
        }
        this.rankingRunning++;
        try {
            return await this.computeRanking(input);
        } finally {
            this.rankingRunning--;
            this.rankingWaiters.shift()?.();
        }
    }

    private async computeRanking(input: Record<string, unknown>): Promise<apid.ToruRankingResponse> {
        const query = normalizeRankingWindow(input);
        await this.ensureCache();
        const snapshot = this.toru.snapshot();
        const counts =
            snapshot !== null && Date.now() - snapshot.updatedAt < 24 * 60 * 60_000 ? snapshot.programCounts : {};
        const now = Date.now();
        const range = typeof query.range === 'number' ? query.range : 7 * 24 * 60 * 60_000;
        const channelRows = await this.channels.findAll();
        const channelsById = new Map(channelRows.map(channel => [channel.id, channel]));
        const startAt = typeof query.startAt === 'number' ? query.startAt : now;
        const endAt = typeof query.endAt === 'number' ? query.endAt : startAt + range;
        if (
            !Number.isSafeInteger(startAt) ||
            !Number.isSafeInteger(endAt) ||
            endAt <= startAt ||
            endAt - startAt > 8 * 24 * 60 * 60_000
        ) {
            throw new Error('ToruRankingQueryInvalid');
        }
        const reservationFilter =
            typeof query.reservation === 'string'
                ? query.reservation
                      .split(',')
                      .map(value => value.trim())
                      .filter(Boolean)
                : null;
        const validReservationCategories = new Set(['reserved', 'unreserved', 'conflict', 'skipped', 'duplicate']);
        if (reservationFilter !== null && reservationFilter.some(value => !validReservationCategories.has(value))) {
            throw new Error('ToruRankingQueryInvalid');
        }
        let programs = (await this.programs.findAll()).filter(
            program => program.startAt < endAt && program.endAt > startAt,
        );
        if (query.isFree === true) programs = programs.filter(program => program.isFree);
        if (query.includeOnAir === false) programs = programs.filter(program => program.startAt > now);
        if (typeof query.genre === 'number') {
            programs = programs.filter(
                program =>
                    program.genre1 === query.genre || program.genre2 === query.genre || program.genre3 === query.genre,
            );
        }
        if (query.groupId === 1 || query.groupId === 2 || query.groupId === 5) {
            programs = programs.filter(
                program => groupForType(channelsById.get(program.channelId)?.channelType) === query.groupId,
            );
        }
        if (typeof query.regionId === 'number')
            programs = programs.filter(program =>
                counts[String(program.id)]?.regions.includes(query.regionId as number),
            );
        const programIds = programs.map(p => p.id);
        const [reserveRows, recordedRows] = await Promise.all([
            this.reserves.findProgramIds(programIds),
            this.recorded.findProgramIds(programIds),
        ]);
        const reserveByProgram = new Map<number, typeof reserveRows>();
        const recordedByProgram = new Map<number, typeof recordedRows>();
        for (const reserve of reserveRows) {
            if (reserve.programId === null) continue;
            reserveByProgram.set(reserve.programId, [...(reserveByProgram.get(reserve.programId) ?? []), reserve]);
        }
        for (const row of recordedRows) {
            if (row.programId === null) continue;
            recordedByProgram.set(row.programId, [...(recordedByProgram.get(row.programId) ?? []), row]);
        }
        // 並べ替え・絞り込み・ページングは番組エンティティとトル数だけで行い、
        // 番組詳細 (getSchedule) はページに載る分だけ取得する。期間内の全番組に取得を掛けると 1 週間分で約 50 秒かかる
        let rows: RankingRow[] = programs.map(program => ({
            program,
            toru: this.toItem(
                program,
                counts[String(program.id)] ?? null,
                snapshot?.updatedAt ?? null,
                channelsById.get(program.channelId)?.channelType,
            ),
            reservation: reservationSummary(
                reserveByProgram.get(program.id) ?? [],
                recordedByProgram.get(program.id) ?? [],
            ),
        }));
        if (query.groupBroadcasts === true) rows = groupRankingBroadcasts(rows);
        if (reservationFilter !== null)
            rows = rows.filter(row => {
                const reservations = row.broadcasts?.map(broadcast => broadcast.reservation) ?? [row.reservation];
                return reservations.some(reservation =>
                    reservationFilter.includes(reservationCategory(reservation.status)),
                );
            });
        const sort = query.sort === 'toruCount' || query.sort === 'startAt' ? query.sort : 'popularity';
        rows.sort((a, b) => {
            if (sort === 'toruCount')
                return (
                    (b.toru?.count ?? -1) - (a.toru?.count ?? -1) ||
                    a.program.startAt - b.program.startAt ||
                    a.program.id - b.program.id
                );
            if (sort === 'startAt') return a.program.startAt - b.program.startAt || a.program.id - b.program.id;
            return (
                (b.toru?.ratio ?? -1) - (a.toru?.ratio ?? -1) ||
                (b.toru?.count ?? -1) - (a.toru?.count ?? -1) ||
                a.program.startAt - b.program.startAt ||
                a.program.id - b.program.id
            );
        });
        const total = rows.length;
        const offset = Math.max(0, Number(query.offset) || 0);
        const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
        const page = rows.slice(offset, offset + limit);
        const items = await Promise.all(
            page.map(async row => {
                const program = await this.schedules.getSchedule(row.program.id, false);
                if (program === null) return null;
                const broadcasts =
                    row.broadcasts === undefined
                        ? undefined
                        : await Promise.all(
                              row.broadcasts.map(async broadcast => ({
                                  program: await this.schedules.getSchedule(broadcast.program.id, false),
                                  toru: broadcast.toru,
                                  reservation: broadcast.reservation,
                              })),
                          );
                return {
                    program,
                    toru: row.toru,
                    reservation: row.reservation,
                    ...(broadcasts !== undefined
                        ? { broadcasts: broadcasts.filter(item => item.program !== null) }
                        : {}),
                };
            }),
        );
        return {
            total,
            items: items.filter((item): item is NonNullable<typeof item> => item !== null) as apid.ToruRankingItem[],
        };
    }

    public async status(): Promise<apid.ToruStatusResponse> {
        await this.ensureCache();
        return this.manager.status();
    }

    public async refresh(): Promise<apid.ToruRefreshResponse> {
        const accepted = await this.manager.refreshManually();
        const status = this.manager.status();
        if (!accepted && !status.refreshing && status.lastError !== null) throw new Error('ToruRefreshFailed');
        return { accepted, refreshing: status.refreshing, retryAfterMs: status.refreshing ? null : 15 * 60_000 };
    }

    private toItem(
        program: Program,
        count: any,
        updatedAt: number | null,
        channelType?: string,
    ): apid.ToruCountItem | null {
        if (count === null) return null;
        const groupId = groupForType(channelType);
        if (groupId === null) return null;
        return {
            programId: program.id,
            count: count.count,
            highlightBase: count.highlightBase,
            ratio: count.ratio,
            popularityLevel: count.popularityLevel,
            regionId: count.regions[0] ?? null,
            groupId,
            updatedAt: count.updatedAt ?? updatedAt,
            stale: Date.now() - (count.updatedAt ?? updatedAt ?? 0) >= 6 * 60 * 60_000,
        };
    }

    private async ensureCache(): Promise<void> {
        try {
            const cachePath = 'data/toru-cache.json';
            const stat = await fs.promises.stat(cachePath);
            if (stat.mtimeMs <= this.cacheMtime) return;
            if (this.toru.restoreCache(await fs.promises.readFile(cachePath, 'utf8'))) this.cacheMtime = stat.mtimeMs;
        } catch (_error) {
            /* cache unavailable */
        }
    }
}

/**
 * ランキングの期間 (startAt / endAt) を数値に揃える。
 * api.yml の startAt / endAt は $ref 付きスキーマのため express-openapi が数値へ変換せず、文字列のまま届く。
 * 文字列のまま判定すると期間指定が黙って無視され、既定の 1 週間になるため、ここで数値へ直す。
 * 数字として読めない値は ToruRankingQueryInvalid (400) にする。
 * @param query 受け取ったクエリ
 * @return 期間を数値にしたクエリ (元のオブジェクトは変更しない)
 */
function normalizeRankingWindow(query: Record<string, unknown>): Record<string, unknown> {
    const result = { ...query };
    for (const key of ['startAt', 'endAt'] as const) {
        const value = result[key];
        if (value === undefined || typeof value === 'number') continue;
        if (typeof value === 'string' && /^\d+$/.test(value)) {
            result[key] = Number(value);
            continue;
        }
        throw new Error('ToruRankingQueryInvalid');
    }
    return result;
}

function groupForType(type?: string): 1 | 2 | 5 | null {
    if (type === 'GR' || /^NW(?:[1-9]|[1-3]\d|40)$/.test(type ?? '')) return 1;
    if (type === 'BS') return 2;
    if (type === 'CS') return 5;
    return null;
}
function reservationSummary(reserves: any[], recorded: any[]): apid.ToruReservationSummary {
    const completedRecords = recorded.filter(row => !row.isRecording && row.recordingStatus === 'completed');
    const hasUnconfirmedRecording = recorded.some(row => !row.isRecording && row.recordingStatus !== 'completed');
    const status: apid.ToruReservationStatus = recorded.some(row => row.isRecording)
        ? 'recording'
        : reserves.some(row => row.isConflict)
          ? 'conflict'
          : reserves.some(row => row.isSkip)
            ? 'skipped'
            : reserves.some(row => row.isOverlap)
              ? 'duplicate'
              : completedRecords.length > 0
                ? 'recorded'
                : reserves.some(row => row.ruleId !== null)
                  ? 'rule'
                  : reserves.length > 0
                    ? 'manual'
                    : hasUnconfirmedRecording
                      ? 'unknown'
                      : 'unreserved';
    return {
        status,
        reserveIds: reserves.map(row => row.id),
        recordedIds: recorded.map(row => row.id),
        ruleId: reserves.find(row => row.ruleId !== null)?.ruleId ?? undefined,
    };
}

function reservationCategory(status: apid.ToruReservationStatus): string {
    if (status === 'manual' || status === 'rule' || status === 'recorded' || status === 'recording') return 'reserved';
    return status;
}

type RankingRow = {
    program: Program;
    toru: apid.ToruCountItem | null;
    reservation: apid.ToruReservationSummary;
    broadcasts?: RankingRow[];
};

function groupRankingBroadcasts(rows: RankingRow[]): RankingRow[] {
    const groups = new Map<string, RankingRow[]>();
    for (const row of rows) {
        const key = rankingBroadcastKey(row.program);
        const group = groups.get(key);
        if (group === undefined) groups.set(key, [row]);
        else group.push(row);
    }

    const result: RankingRow[] = [];
    for (const group of groups.values()) {
        const channelIds = new Set(group.map(row => row.program.channelId));
        if (group.length < 2 || channelIds.size < 2) {
            result.push(...group);
            continue;
        }
        const ordered = [...group].sort(compareRankingCount);
        const representative = ordered[0];
        result.push({
            ...representative,
            toru: representative.toru,
            broadcasts: [...group].sort(
                (a, b) => a.program.startAt - b.program.startAt || a.program.channelId - b.program.channelId,
            ),
        });
    }
    return result;
}

function rankingBroadcastKey(program: Program): string {
    const name = normalizeBroadcastText(program.name);
    const description = normalizeBroadcastText(program.description ?? '');
    const extended = normalizeBroadcastText(program.extended ?? '');
    if (description === '' && extended === '') return JSON.stringify([program.id]);
    return JSON.stringify([name, description, extended, program.genre1, program.startAt, program.endAt]);
}

function normalizeBroadcastText(value: string): string {
    return value.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function compareRankingCount(a: RankingRow, b: RankingRow): number {
    return (b.toru?.count ?? -1) - (a.toru?.count ?? -1) || a.program.channelId - b.program.channelId;
}
