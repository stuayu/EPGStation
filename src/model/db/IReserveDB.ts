import type { QueryRunner } from 'typeorm';
import * as apid from '../../../api';
import Reserve from '../../db/entities/Reserve';
import { IReserveUpdateValues } from '../event/IReserveEvent';

export interface IFindReserveOption {
    hasSkip: boolean; // スキップされた予約を含むか
    hasConflict: boolean; // 競合した予約を含むか
    hasOverlap: boolean; // 重複した予約情報を含むか
}

export interface IReserveTimeOption {
    startAt: apid.UnixtimeMS;
    endAt: apid.UnixtimeMS;
}

export interface IFindTimeRangesOption extends IFindReserveOption {
    times: IReserveTimeOption[];
    excludeRuleId?: apid.RuleId;
    excludeReserveId?: apid.ReserveId;
}

export interface IFindRuleOption extends IFindReserveOption {
    ruleId: apid.RuleId;
    hasEventRelay: boolean; // イベントリレーによる予約情報を含むか
}

export interface IGetManualIdsOption {
    hasTimeReserve: boolean;
}

export interface IFindTimeSpecificationOption {
    channelId: apid.ChannelId;
    startAt: apid.UnixtimeMS;
    endAt: apid.UnixtimeMS;
}

export interface RuleIdCountResult {
    ruleId: apid.RuleId;
    ruleIdCnt: number;
}

export default interface IReserveDB {
    restore(items: Reserve[], queryRunner?: QueryRunner): Promise<void>;
    insertOnce(reserve: Reserve): Promise<apid.ReserveId>;
    updateOnce(reserve: Reserve): Promise<void>;
    updateFollowingSchedule(reserveId: apid.ReserveId, isFollowingSchedule: boolean): Promise<void>;
    updatePlannedEndAt(
        reserveId: apid.ReserveId,
        plannedEndAt: number,
        expected: Pick<Reserve, 'programId' | 'startAt' | 'endAt' | 'updateTime' | 'plannedEndAt'>,
    ): Promise<boolean>;
    updateMany(values: IReserveUpdateValues): Promise<void>;
    findId(reserveId: apid.ReserveId): Promise<Reserve | null>;
    findAll(option: apid.GetReserveOption): Promise<[Reserve[], number]>;
    findNextUpcomingForPower(now: number): Promise<Reserve | null>;
    findFutureForStorage(now: number): Promise<Reserve[]>;
    findLists(option?: apid.GetReserveListsOption): Promise<Reserve[]>;
    findProgramId(programId: apid.ProgramId): Promise<Reserve[]>;
    findRuleIdsByChannelAndShortName(channelId: apid.ChannelId, shortName: string): Promise<apid.RuleId[]>;
    findProgramIds(programIds: apid.ProgramId[]): Promise<Reserve[]>;
    findTimeRanges(option: IFindTimeRangesOption): Promise<Reserve[]>;
    findRuleId(option: IFindRuleOption): Promise<Reserve[]>;
    findOldTime(baseTime: apid.UnixtimeMS): Promise<Reserve[]>;
    findTimeSpecification(option: IFindTimeSpecificationOption): Promise<Reserve | null>;
    getManualIds(option: IGetManualIdsOption): Promise<apid.ReserveId[]>;
    getRuleEventRelayIds(): Promise<apid.ReserveId[]>;
    countRuleIds(ruleIds: apid.RuleId[], type: apid.GetReserveType): Promise<RuleIdCountResult[]>;
}
