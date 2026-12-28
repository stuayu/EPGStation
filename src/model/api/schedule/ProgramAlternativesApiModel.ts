import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import IProgramDB from '../../db/IProgramDB';
import IRecordedDB from '../../db/IRecordedDB';
import IReserveDB from '../../db/IReserveDB';
import { rankingBroadcastKey } from '../toru/RankingBroadcastKey';
import { reservationSummary } from '../toru/ReservationSummary';
import IProgramAlternativesApiModel from './IProgramAlternativesApiModel';
import IScheduleApiModel from './IScheduleApiModel';

@injectable()
export default class ProgramAlternativesApiModel implements IProgramAlternativesApiModel {
    public constructor(
        @inject('IProgramDB') private readonly programs: IProgramDB,
        @inject('IReserveDB') private readonly reserves: IReserveDB,
        @inject('IRecordedDB') private readonly recorded: IRecordedDB,
        @inject('IScheduleApiModel') private readonly schedules: IScheduleApiModel,
    ) {}

    public async get(programId: apid.ProgramId, isHalfWidth: boolean): Promise<apid.ProgramAlternativesResponse> {
        const target = await this.programs.findId(programId);
        if (target === null) return { items: [] };

        // 開始・終了時刻が同じ番組だけを DB から取り、そのうえで判定する (同時放送の判定キーは時刻を含むため、結果は変わらない)
        const key = rankingBroadcastKey(target);
        const sameTime = await this.programs.findSameTime(target.startAt, target.endAt);
        const matched = sameTime
            .filter(program => rankingBroadcastKey(program) === key)
            .sort((a, b) => a.startAt - b.startAt || a.channelId - b.channelId);
        // ランキングと同じく、局が 2 つ以上そろったときだけ同時放送とする
        if (new Set(matched.map(program => program.channelId)).size < 2) return { items: [] };

        const programIds = matched.map(program => program.id);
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

        const items = await Promise.all(
            matched.map(async program => {
                const schedule = await this.schedules.getSchedule(program.id, isHalfWidth);
                if (schedule === null) return null;
                return {
                    channelId: program.channelId,
                    program: schedule,
                    reservation: reservationSummary(
                        reserveByProgram.get(program.id) ?? [],
                        recordedByProgram.get(program.id) ?? [],
                    ),
                };
            }),
        );
        return { items: items.filter((item): item is apid.ProgramAlternativeItem => item !== null) };
    }
}
