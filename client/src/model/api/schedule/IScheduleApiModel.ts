import * as apid from '../../../../../api';

export default interface IScheduleApiModel {
    getSchedule(programId: apid.ProgramId, isHalfWidth: boolean): Promise<apid.ScheduleProgramItem>;
    getProgramSeries(programId: apid.ProgramId): Promise<{ seriesId: number } | null>;
    getSchedules(option: apid.ScheduleOption): Promise<apid.Schedule[]>;
    getChannelSchedule(option: apid.ChannelScheduleOption): Promise<apid.Schedule[]>;
    getScheduleSearch(option: apid.ScheduleSearchOption): Promise<apid.ScheduleProgramItem[]>;
    getScheduleOnAir(option: apid.BroadcastingScheduleOption): Promise<apid.Schedule[]>;
    /** 同時放送の局の候補 (2 局以上のときだけ items を返す) */
    getProgramAlternatives(programId: apid.ProgramId, isHalfWidth: boolean): Promise<apid.ProgramAlternativesResponse>;
}
