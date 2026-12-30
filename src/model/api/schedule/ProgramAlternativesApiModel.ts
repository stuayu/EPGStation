import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import IChannelDB from '../../db/IChannelDB';
import IProgramDB from '../../db/IProgramDB';
import IRecordedDB from '../../db/IRecordedDB';
import IReserveDB from '../../db/IReserveDB';
import IBroadcastAffiliation from '../../channel/IBroadcastAffiliation';
import { normalizeSeriesTitle, parseSeriesInfo } from '../../series/SeriesNormalizer';
import { rankingBroadcastKey } from '../toru/RankingBroadcastKey';
import { compareStationScale } from '../../../util/StationScaleUtil';
import { reservationSummary } from '../toru/ReservationSummary';
import IProgramAlternativesApiModel from './IProgramAlternativesApiModel';
import IProgramSeriesApiModel from './IProgramSeriesApiModel';
import IScheduleApiModel from './IScheduleApiModel';

interface AlternativeEntry {
    program: import('../../../db/entities/Program').default;
    relation: 'simulcast' | 'delayed';
    certainty: 'certain' | 'candidate' | null;
    evidence: string | null;
}

@injectable()
export default class ProgramAlternativesApiModel implements IProgramAlternativesApiModel {
    private static readonly DELAYED_WINDOW_MS = 8 * 24 * 60 * 60 * 1000;

    public constructor(
        @inject('IProgramDB') private readonly programs: IProgramDB,
        @inject('IReserveDB') private readonly reserves: IReserveDB,
        @inject('IRecordedDB') private readonly recorded: IRecordedDB,
        @inject('IScheduleApiModel') private readonly schedules: IScheduleApiModel,
        @inject('IChannelDB') private readonly channels: IChannelDB,
        @inject('IBroadcastAffiliation') private readonly affiliation: IBroadcastAffiliation,
        @inject('IProgramSeriesApiModel') private readonly programSeries: IProgramSeriesApiModel,
    ) {}

    public async get(programId: apid.ProgramId, isHalfWidth: boolean): Promise<apid.ProgramAlternativesResponse> {
        const target = await this.programs.findId(programId);
        if (target === null) return { items: [] };

        const key = rankingBroadcastKey(target);
        const sameTime = await this.programs.findSameTime(target.startAt, target.endAt);
        const matched = sameTime
            .filter(program => rankingBroadcastKey(program) === key)
            .sort((a, b) => a.startAt - b.startAt || a.channelId - b.channelId);

        const targetChannel = await this.channels.findId(target.channelId);
        const targetAffiliation =
            targetChannel === null
                ? null
                : this.affiliation.getAffiliation({
                      networkId: targetChannel.networkId,
                      channelType: targetChannel.channelType,
                      name: targetChannel.halfWidthName ?? targetChannel.name,
                  });
        const allChannels = await this.channels.findAll();
        const channelById = new Map(allChannels.map(channel => [channel.id, channel]));
        const candidateChannels = allChannels.filter(channel => {
            if (channel.id === target.channelId) return false;
            if (/^NW\d+$/u.test(channel.channelType)) return true;
            if (targetAffiliation === null) return false;
            return (
                this.affiliation.getAffiliation({
                    networkId: channel.networkId,
                    channelType: channel.channelType,
                    name: channel.halfWidthName ?? channel.name,
                })?.id === targetAffiliation.id
            );
        });
        matched.sort((a, b) => {
            const category = (channelId: number): number => {
                if (channelId === target.channelId) return 0;
                const channel = channelById.get(channelId);
                if (channel === undefined) return 4;
                const affiliationId = this.affiliation.getAffiliation({
                    networkId: channel.networkId,
                    channelType: channel.channelType,
                    name: channel.halfWidthName ?? channel.name,
                })?.id;
                if (targetAffiliation !== null && affiliationId === targetAffiliation.id) return 1;
                return /^NW\d+$/u.test(channel.channelType) ? 3 : 2;
            };
            return (
                category(a.channelId) - category(b.channelId) ||
                compareStationScale(channelById.get(a.channelId), channelById.get(b.channelId)) ||
                a.channelId - b.channelId
            );
        });
        const seriesByProgram = new Map<number, Awaited<ReturnType<IProgramSeriesApiModel['get']>>>();
        const getSeries = async (id: number): Promise<Awaited<ReturnType<IProgramSeriesApiModel['get']>>> => {
            if (seriesByProgram.has(id)) return seriesByProgram.get(id) ?? null;
            try {
                const result = await this.programSeries.get(id);
                seriesByProgram.set(id, result);
                return result;
            } catch (error) {
                if (error instanceof Error && error.message === 'ProgramSeriesMappingFeatureIsDisabled') return null;
                throw error;
            }
        };
        const targetSeries = await getSeries(target.id);
        const targetDuration = target.endAt - target.startAt;
        const normalizeDescription = (value: string | null): string =>
            (value ?? '')
                .normalize('NFKC')
                .replace(/[\s\u3000]+/gu, ' ')
                .trim();
        const parsedTarget = parseSeriesInfo(target.name);
        const normalizedTargetName = normalizeSeriesTitle(target.name);
        // 局ごとに番組表を丸ごと読むと NW の多い拠点で重いため、番組名の一番長い文字の並びで DB 側を先に絞る
        const keyword = (normalizedTargetName.match(/[\p{L}\p{N}]+/gu) ?? [])
            .reduce((longest, word) => (word.length > longest.length ? word : longest), '')
            .slice(0, 6);
        const delayedRows = await this.programs.findByTitleKeyword(
            candidateChannels.map(channel => channel.id),
            Math.max(0, target.startAt - ProgramAlternativesApiModel.DELAYED_WINDOW_MS),
            target.startAt + ProgramAlternativesApiModel.DELAYED_WINDOW_MS,
            keyword,
        );
        const potential = new Map<number, import('../../../db/entities/Program').default>();
        const sameTimeIds = new Set(matched.map(program => program.id));
        for (const program of delayedRows) {
            if (sameTimeIds.has(program.id) || potential.has(program.id)) continue;
            const parsed = parseSeriesInfo(program.name);
            if (parsed.normalizedTitle !== parsedTarget.normalizedTitle) continue;
            potential.set(program.id, program);
        }
        const potentialRows = [...potential.values()];
        const potentialLinks = await Promise.all(potentialRows.map(program => getSeries(program.id)));
        const delayedEntries: AlternativeEntry[] = [];
        for (const [index, program] of potentialRows.entries()) {
            const linked = potentialLinks[index];
            const certain =
                targetSeries !== null &&
                linked !== null &&
                targetSeries.episodeId !== null &&
                linked.seriesId === targetSeries.seriesId &&
                linked.episodeId === targetSeries.episodeId;
            const sameNameDescriptionAndLength =
                normalizeSeriesTitle(program.name) === normalizedTargetName &&
                normalizeDescription(program.description) === normalizeDescription(target.description) &&
                program.endAt - program.startAt === targetDuration;
            if (!certain && !sameNameDescriptionAndLength) continue;
            delayedEntries.push({
                program,
                relation: 'delayed',
                certainty: certain ? 'certain' : 'candidate',
                evidence: certain
                    ? '話数が一致'
                    : normalizeDescription(program.description) === ''
                      ? '番組名と長さが一致'
                      : '番組名と説明が一致',
            });
        }
        delayedEntries.sort(
            (a, b) => a.program.startAt - b.program.startAt || a.program.channelId - b.program.channelId,
        );
        const entries: AlternativeEntry[] = [
            ...matched.map(program => ({ program, relation: 'simulcast' as const, certainty: null, evidence: null })),
            ...delayedEntries,
        ];
        if (new Set(matched.map(program => program.channelId)).size < 2 && delayedEntries.length === 0)
            return { items: [] };
        if (!entries.some(entry => entry.program.id === target.id)) {
            entries.unshift({ program: target, relation: 'simulcast', certainty: null, evidence: null });
        }

        const ids = entries.map(entry => entry.program.id);
        const [reserveRows, recordedRows] = await Promise.all([
            this.reserves.findProgramIds(ids),
            this.recorded.findProgramIds(ids),
        ]);
        const reserveByProgram = new Map<number, typeof reserveRows>();
        const recordedByProgram = new Map<number, typeof recordedRows>();
        for (const reserve of reserveRows) {
            if (reserve.programId !== null)
                reserveByProgram.set(reserve.programId, [...(reserveByProgram.get(reserve.programId) ?? []), reserve]);
        }
        for (const row of recordedRows) {
            if (row.programId !== null)
                recordedByProgram.set(row.programId, [...(recordedByProgram.get(row.programId) ?? []), row]);
        }
        const items = await Promise.all(
            entries.map(async entry => {
                const schedule = await this.schedules.getSchedule(entry.program.id, isHalfWidth);
                if (schedule === null) return null;
                return {
                    channelId: entry.program.channelId,
                    program: schedule,
                    relation: entry.relation,
                    certainty: entry.certainty,
                    evidence: entry.evidence,
                    reservation: reservationSummary(
                        reserveByProgram.get(entry.program.id) ?? [],
                        recordedByProgram.get(entry.program.id) ?? [],
                    ),
                };
            }),
        );
        return { items: items.filter((item): item is apid.ProgramAlternativeItem => item !== null) };
    }
}
