import * as apid from '../../../api';
import * as mapid from '../../../node_modules/mirakurun/api';
import Program from '../../db/entities/Program';
import IChannelTypeIndex from './IChannelTypeHash';
import { EitOnAirRecord } from '../api/schedule/EitOnAirResolver';

import type { GuideBatch } from '../gguide/GGuideMerge';

export interface ProgramWithOverlap extends Program {
    overlap: boolean;
}

export interface ProgramUpdateValues {
    insert: mapid.Program[];
    update: mapid.Program[];
    delete: mapid.ProgramId[];
}

/**
 * ルール検索オプション
 */
export interface FindRuleOption {
    searchOption: apid.RuleSearchOption;
    reserveOption?: apid.RuleReserveOption;
    limit?: number;
    /** Cache-based ranking needs every matched candidate before applying its final page limit. */
    skipLimit?: boolean;
    /** 指定時刻に放送中の番組だけに絞る (開始 <= 時刻 < 終了)。ルールの検索条件には使わない */
    onAirAt?: apid.UnixtimeMS;
}

/**
 * 番組情報取得ベースオプション
 */
export interface FindScheduleBaseOption {
    startAt: apid.UnixtimeMS;
    endAt: apid.UnixtimeMS;
    isHalfWidth: boolean;
    isFree?: boolean;
}

/**
 * 放送波指定の番組表情報取得オプション
 */
export interface FindScheduleIdOption extends FindScheduleBaseOption {
    channelId: apid.ChannelId;
}

/**
 * 放送局指定の番組情報取得オプション
 */
export interface FindScheduleOption extends FindScheduleBaseOption {
    types: apid.ChannelType[];
}

/**
 * 番組情報の全件更新時に「残す」番組を指定するオプション
 */
export interface ProgramKeepOption {
    now: apid.UnixtimeMS; // 現在時刻。これ以降に終了する番組は入れ直すため削除する
    /** 指定時は取得できた放送局の現行番組だけを置換する。未取得局は保持する。 */
    replaceChannelIds?: apid.ChannelId[];
    /** 明示除外SIDは未取得局保護の対象外とする。 */
    excludedServiceIds?: number[];
    /** 明示除外局ID。部分取得の時間範囲保護に優先する。 */
    excludedChannelIds?: apid.ChannelId[];
    /** 取得した確定番組の連続時間範囲外を保持する。欠落応答を削除通知とみなさない。 */
    preserveUncovered?: boolean;
    retentionThreshold: apid.UnixtimeMS | null; // これより前に終了した番組は削除する。null で無期限保存
}

export default interface IProgramDB {
    insert(
        channelTypes: IChannelTypeIndex,
        programs: mapid.Program[],
        deleteChannelIds?: mapid.ServiceId[],
        keepOption?: ProgramKeepOption,
        guide?: GuideBatch,
    ): Promise<void>;
    replaceGuide(channelTypes: IChannelTypeIndex, guide: GuideBatch): Promise<void>;
    update(channelTypes: IChannelTypeIndex, values: ProgramUpdateValues): Promise<void>;
    deleteOld(time: apid.UnixtimeMS): Promise<void>;
    findId(programId: apid.ProgramId): Promise<Program | null>;
    findIds(programIds: apid.ProgramId[]): Promise<Program[]>;
    findEventRelayProgram(
        networkId: apid.NetworkId,
        serviceId: apid.ServiceId,
        eventId: apid.EventId,
    ): Promise<Program | null>;
    findRule(option: FindRuleOption): Promise<ProgramWithOverlap[]>;
    findChannelIdAndTime(channelId: apid.ChannelId, startAt: apid.UnixtimeMS): Promise<Program | null>;
    /** 開始・終了時刻が一致する番組を返す (同時放送の候補を絞るため。開始時刻の索引を使い、全件は走査しない) */
    findByTitleKeyword(
        channelIds: apid.ChannelId[],
        from: apid.UnixtimeMS,
        to: apid.UnixtimeMS,
        keyword: string,
    ): Promise<Program[]>;
    findSameTime(startAt: apid.UnixtimeMS, endAt: apid.UnixtimeMS): Promise<Program[]>;
    findAll(): Promise<Program[]>;
    /** 放送開始が [from, to) で番組名に新番組記号「[新]」を含む番組 (C5 の新番組検出) */
    findNewMarkedPrograms(from: apid.UnixtimeMS, to: apid.UnixtimeMS): Promise<Program[]>;
    findSchedule(option: FindScheduleOption | FindScheduleIdOption): Promise<Program[]>;
    findBroadcasting(option: apid.BroadcastingScheduleOption): Promise<Program[]>;
    applyEitProgram(channelId: apid.ChannelId, event: EitOnAirRecord): Promise<Program | null>;
}
