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
    private cacheMtime = 0;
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

    public async ranking(query: Record<string, unknown>): Promise<apid.ToruRankingResponse> {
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
        let items = await Promise.all(
            programs.map(async program => ({
                program: await this.schedules.getSchedule(program.id, false),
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
            })),
        );
        if (reservationFilter !== null)
            items = items.filter(item => reservationFilter.includes(reservationCategory(item.reservation.status)));
        const sort = query.sort === 'toruCount' || query.sort === 'startAt' ? query.sort : 'popularity';
        items.sort((a, b) => {
            if (sort === 'toruCount')
                return (
                    (b.toru?.count ?? -1) - (a.toru?.count ?? -1) ||
                    (a.program?.startAt ?? 0) - (b.program?.startAt ?? 0) ||
                    (a.program?.id ?? 0) - (b.program?.id ?? 0)
                );
            if (sort === 'startAt')
                return (
                    (a.program?.startAt ?? 0) - (b.program?.startAt ?? 0) || (a.program?.id ?? 0) - (b.program?.id ?? 0)
                );
            return (
                (b.toru?.ratio ?? -1) - (a.toru?.ratio ?? -1) ||
                (b.toru?.count ?? -1) - (a.toru?.count ?? -1) ||
                (a.program?.startAt ?? 0) - (b.program?.startAt ?? 0) ||
                (a.program?.id ?? 0) - (b.program?.id ?? 0)
            );
        });
        const total = items.length;
        const offset = Math.max(0, Number(query.offset) || 0);
        const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
        return {
            total,
            items: items.slice(offset, offset + limit).filter(item => item.program !== null) as apid.ToruRankingItem[],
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
