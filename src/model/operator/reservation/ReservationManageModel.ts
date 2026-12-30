import { inject, injectable } from 'inversify';
import * as apid from '../../../../api';
import * as mapid from '../../../../node_modules/mirakurun/api';
import Channel from '../../../db/entities/Channel';
import Program from '../../../db/entities/Program';
import Reserve from '../../../db/entities/Reserve';
import { getJstDay, getJstMidnight } from '../../../util/JstDateUtil';
import TunerCompatibilityUtil from '../../../util/TunerCompatibilityUtil';
import { isDurationUndefined, resolveProgramEndTimes } from '../../../util/ProgramDuration';
import { formatDurationUndefinedChange, formatLogDuration, formatTimeChange } from '../../../util/ProgramTimeLog';
import StrUtil from '../../../util/StrUtil';
import Util from '../../../util/Util';
import IChannelDB from '../../db/IChannelDB';
import IProgramDB, { ProgramWithOverlap } from '../../db/IProgramDB';
import IReserveDB, { IFindTimeRangesOption, IReserveTimeOption } from '../../db/IReserveDB';
import IRuleDB, { RuleWithCnt } from '../../db/IRuleDB';
import IReserveEvent, { IReserveUpdateValues } from '../../event/IReserveEvent';
import IConfigFile from '../../IConfigFile';
import IConfiguration from '../../IConfiguration';
import IExecutionManagementModel from '../../IExecutionManagementModel';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IReserveOptionChecker from '../IReserveOptionChecker';
import IReservationManageModel from './IReservationManageModel';
import Tuner from './Tuner';
import { getRuleOverlapProgramIds, isRuleOverlapSource, shouldPropagateRuleOverlap } from './RuleOverlapPropagation';
import { planSchedule } from './planner/SchedulePlanner';
import { resolveReservationRuntimeConfig } from './ReservationRuntimeConfig';
import { isRelayTargetCurrent } from '../recording/EventRelayTiming';
import { buildRelayAncestry } from '../recording/EventRelayAncestry';
import { resolveRecordingFollowConfig } from '../recording/RecordingFollowConfig';
import { resolveRecordingTimingConfig } from '../recording/RecordingTimingConfig';
import IRecordingStreamCreator from '../recording/IRecordingStreamCreator';
import telemetry from '../../observability/Telemetry';

interface ReserveDiffData {
    reserve: Reserve;
    isChecked: boolean;
}

@injectable()
class ReservationManageModel implements IReservationManageModel {
    private log: ILogger;
    private configuration: IConfiguration;
    private config: IConfigFile;
    private executeManagementModel: IExecutionManagementModel;
    private optionChecker: IReserveOptionChecker;
    private reserveDB: IReserveDB;
    private channelDB: IChannelDB;
    private programDB: IProgramDB;
    private ruleDB: IRuleDB;
    private reserveEvent: IReserveEvent;
    private recordingStreamCreator?: IRecordingStreamCreator;
    private plannerReasons = new Map<number, string[]>();
    private plannerDifferenceLogs = new Map<number, string>();
    private tuners: Tuner[] = [];
    // チューナ情報から放送波を判定できなかったときにチャンネル情報から作る代替値
    private broadcastStatusFallback: apid.BroadcastStatus | null = null;
    private broadcastStatusFallbackUpdatedAt = 0;
    private broadcastStatusFallbackUpdating: Promise<apid.BroadcastStatus | null> | null = null;
    private broadcastStatus: apid.BroadcastStatus = {
        GR: false,
        BS: false,
        CS: false,
        SKY: false,
        NW1: false,
        NW2: false,
        NW3: false,
        NW4: false,
        NW5: false,
        NW6: false,
        NW7: false,
        NW8: false,
        NW9: false,
        NW10: false,
        NW11: false,
        NW12: false,
        NW13: false,
        NW14: false,
        NW15: false,
        NW16: false,
        NW17: false,
        NW18: false,
        NW19: false,
        NW20: false,
        NW21: false,
        NW22: false,
        NW23: false,
        NW24: false,
        NW25: false,
        NW26: false,
        NW27: false,
        NW28: false,
        NW29: false,
        NW30: false,
        NW31: false,
        NW32: false,
        NW33: false,
        NW34: false,
        NW35: false,
        NW36: false,
        NW37: false,
        NW38: false,
        NW39: false,
        NW40: false,
        BS4K: false,
        CS4K: false,
    };

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('IExecutionManagementModel') executeManagementModel: IExecutionManagementModel,
        @inject('IReserveOptionChecker') optionChecker: IReserveOptionChecker,
        @inject('IReserveDB') reserveDB: IReserveDB,
        @inject('IChannelDB') channelDB: IChannelDB,
        @inject('IProgramDB') programDB: IProgramDB,
        @inject('IRuleDB') ruleDB: IRuleDB,
        @inject('IReserveEvent') reserveEvent: IReserveEvent,
        @inject('IRecordingStreamCreator') recordingStreamCreator?: IRecordingStreamCreator,
    ) {
        this.log = logger.getLogger();
        this.configuration = configuration;
        this.config = configuration.getConfig();
        this.executeManagementModel = executeManagementModel;
        this.optionChecker = optionChecker;
        this.reserveDB = reserveDB;
        this.channelDB = channelDB;
        this.programDB = programDB;
        this.ruleDB = ruleDB;
        this.reserveEvent = reserveEvent;
        this.recordingStreamCreator = recordingStreamCreator;
    }

    /**
     * チューナ情報をセット
     * @param tuners: TunerDevice[]
     */
    public setTuners(tuners: mapid.TunerDevice[]): void {
        for (const key of Object.keys(this.broadcastStatus) as (keyof apid.BroadcastStatus)[]) {
            this.broadcastStatus[key] = false;
        }
        const seen = new Set<number>();
        this.tuners = tuners
            .filter(tuner => {
                if (!Number.isSafeInteger(tuner.index) || tuner.index < 0 || seen.has(tuner.index)) return false;
                seen.add(tuner.index);
                return true;
            })
            .map(tuner => {
                // set this.broadcastStatus
                for (const key in this.broadcastStatus) {
                    if (TunerCompatibilityUtil.isTunerCompatibleWithChannelType(tuner.types, key)) {
                        (<any>this.broadcastStatus)[key] = true;
                    }
                }

                return new Tuner(tuner);
            });
    }

    /**
     * 放送波の状態を返す
     *
     * チューナ情報の types が空で返る互換実装 (recisdb-proxy 等) では全ての放送波が false のままとなり
     * クライアントの放映中タブが 1 つも作られないため、その場合は登録済みチャンネルの種別で補完する
     * @return Promise<apid.BroadcastStatus>
     */
    public async getBroadcastStatus(): Promise<apid.BroadcastStatus> {
        const hasEnabledType = Object.keys(this.broadcastStatus).some(key => (<any>this.broadcastStatus)[key] === true);
        if (hasEnabledType === true) {
            return this.broadcastStatus;
        }

        // チャンネル情報からの補完 (毎回全件取得しないように一定時間キャッシュする)
        const now = new Date().getTime();
        const runtimeConfig = resolveReservationRuntimeConfig(this.configuration.getConfig());
        if (
            this.broadcastStatusFallback !== null &&
            now - this.broadcastStatusFallbackUpdatedAt < runtimeConfig.broadcastStatusFallbackTtlMs
        ) {
            return this.broadcastStatusFallback;
        }

        // 起動直後の一括同期などで DB が詰まっていると IPC 側がタイムアウトするため、
        // 取得は待ち時間に上限を設けて行い、間に合わなければ古い値 (無ければチューナ由来の値) を返す
        const updating = this.updateBroadcastStatusFallback();
        const updated = await Promise.race([
            updating,
            new Promise<null>(resolve => {
                const timer = setTimeout(() => {
                    resolve(null);
                }, runtimeConfig.broadcastStatusFallbackTimeoutMs);
                timer.unref();
            }),
        ]);

        return updated ?? this.broadcastStatusFallback ?? this.broadcastStatus;
    }

    /**
     * 登録済みチャンネルの放送波種別から broadcastStatus の代替値を作る
     * 実行中に再度呼ばれた場合は同じ Promise を返す
     * @return Promise<apid.BroadcastStatus | null> 取得に失敗した場合は null
     */
    private updateBroadcastStatusFallback(): Promise<apid.BroadcastStatus | null> {
        if (this.broadcastStatusFallbackUpdating !== null) {
            return this.broadcastStatusFallbackUpdating;
        }

        this.broadcastStatusFallbackUpdating = (async () => {
            const status: apid.BroadcastStatus = Object.assign({}, this.broadcastStatus);
            try {
                const channelTypes = await this.channelDB.findChannelTypeList();
                for (const channelType of channelTypes) {
                    if (typeof (<any>status)[channelType] !== 'undefined') {
                        (<any>status)[channelType] = true;
                    }
                }
            } catch (err: any) {
                this.log.system.error('get broadcast status fallback error');
                this.log.system.error(err);

                return null;
            } finally {
                this.broadcastStatusFallbackUpdating = null;
            }

            this.broadcastStatusFallback = status;
            this.broadcastStatusFallbackUpdatedAt = new Date().getTime();

            return status;
        })();

        return this.broadcastStatusFallbackUpdating;
    }

    /**
     * 手動予約追加
     */
    public async add(option: apid.ManualReserveOption): Promise<apid.AddedReserve> {
        this.log.system.info(
            'add reservation' + (typeof option.programId !== 'undefined' ? `: ${option.programId}` : ''),
        );

        // オプションチェック
        if (this.checkManualReserveOption(option) === false) {
            this.log.system.error('add reservation option error');
            throw new Error('AddReservationOptionError');
        }

        // 実行権取得
        const exeId = await this.executeManagementModel.getExecution(ReservationManageModel.ADD_RESERVE_PRIORITY);
        const finalize = () => {
            this.executeManagementModel.unLockExecution(exeId);
        };

        // 予約情報の生成
        let newReserve: Reserve;
        try {
            if (typeof option.programId === 'undefined') {
                newReserve = await this.createManualReserveWithSpecifiedTime(option);
            } else {
                newReserve = await this.createManualReserveWithProgramId(option);
            }
        } catch (err) {
            // 予約情報の生成失敗
            finalize();
            throw err;
        }

        // 追加する予約情報が競合するかチェック
        const preemptedReserves = await this.checkSingleReserveConflict(newReserve).catch(err => {
            finalize();
            throw err;
        });

        // 追加
        const insertedId = await this.reserveDB.insertOnce(newReserve).catch(err => {
            this.log.system.info(`add reservation error: ${option.programId}`);
            this.log.system.error(err);
            finalize();
            throw new Error('ReservationManageModelAddReserveError');
        });
        newReserve.id = insertedId;

        try {
            await this.replanConnectedReservations(newReserve);
        } finally {
            // 追加後の planner 更新に失敗しても実行権を解放する
            finalize();
        }

        this.log.system.info(
            `successful add reservation: ${insertedId}` +
                (typeof option.programId !== 'undefined' ? `, ${option.programId}` : ''),
        );

        // イベント発行
        this.reserveEvent.emitUpdated({
            insert: [newReserve],
            isSuppressLog: false,
        });

        return { reserveId: insertedId, preemptedReserves };
    }

    /**
     * イベントリレーによる予約追加
     * @param programId: apid.ProgramId リレー先の program id
     * @param parentReserve: Reserve リレー元の予約情報
     * @returns Promise<apid.ReserveId | null>
     *              apid.ReserveId: 予約 Id. 予約が追加された場合返される
     *              null: すでに予約済み
     */
    public async addEventRelay(programId: apid.ProgramId, parentReserve: Reserve): Promise<apid.ReserveId | null> {
        this.log.system.info(`add event relay. reserveId: ${parentReserve.id}, programId: ${programId}`);

        // 実行権取得
        const exeId = await this.executeManagementModel.getExecution(ReservationManageModel.ADD_RESERVE_PRIORITY);
        let newReserve: Reserve;
        let insertedId: apid.ReserveId;
        try {
            const ancestry = buildRelayAncestry(parentReserve, programId);
            if (ancestry === null) {
                this.log.system.warn(`event relay cycle or invalid ancestry. programId: ${programId}`);
                return null;
            }

            // すでに録画されていないか検索する
            const reservedPrograms = await this.reserveDB.findProgramId(programId);
            if (reservedPrograms.length > 0) {
                this.log.system.warn(
                    `already reserved program. reserveId: ${parentReserve.id}, programId: ${programId}`,
                );
                return null;
            }

            // 予約情報を生成する
            newReserve = await this.createEventRelayReserve(programId, parentReserve);
            // 番組DBが非同期に更新される可能性があるため、追加直前にも時間を再照合する。
            const { eventRelayTimeToleranceMs } = resolveRecordingFollowConfig(
                this.configuration.getConfig().recording,
            );
            if (
                newReserve.programId !== programId ||
                newReserve.channelId !== Math.floor(programId / 100000) ||
                !isRelayTargetCurrent(parentReserve, newReserve, Date.now(), eventRelayTimeToleranceMs)
            ) {
                this.log.system.warn(`event relay target changed or expired. programId: ${programId}`);
                return null;
            }

            newReserve.relayAncestorProgramIds = ancestry;

            // 追加する予約情報が競合するかチェック
            await this.checkSingleReserveConflict(newReserve);

            // 追加
            insertedId = await this.reserveDB.insertOnce(newReserve).catch(err => {
                this.log.system.info(`add reservation error: reserveId: ${parentReserve.id}, programId: ${programId}`);
                this.log.system.error(err);
                throw new Error('ReservationManageModelAddReserveError');
            });
            newReserve.id = insertedId;
            await this.replanConnectedReservations(newReserve);
        } finally {
            // 予約処理の成功・失敗を問わず実行権を解放する
            this.executeManagementModel.unLockExecution(exeId);
        }

        this.log.system.info(
            `successful add event relay. reserveId: ${parentReserve.id}, newReserveId: ${newReserve.id} programId: ${programId}`,
        );

        // イベント発行
        this.reserveEvent.emitUpdated({
            insert: [newReserve],
            isSuppressLog: false,
        });

        return insertedId;
    }

    /**
     * Program Id 指定の手動予約の予約情報を生成する
     * @param option: apid.ManualReserveOption 手動予約オプション
     * @returns: Promise<Reserve> 予約情報
     */
    private async createManualReserveWithProgramId(option: apid.ManualReserveOption): Promise<Reserve> {
        // program id 指定の手動予約じゃない
        if (typeof option.programId === 'undefined') {
            this.log.system.error('failed to create manual reserve. program id is undefined.');
            throw new Error('FailedToCreateManualReserve');
        }

        // すでに予約済みでないかチェック
        try {
            const r = await this.reserveDB.findProgramId(option.programId);
            if (r.length > 0) {
                // すでに予約済み
                this.log.system.error(`program is reserved: ${option.programId}`);
                throw new Error('ReservationManageModelReservedError');
            }
        } catch (err: any) {
            this.log.system.error('check reserved programs error');
            throw new Error('ReservationManageModelCheckReservedProgramError');
        }

        // 予約対象の番組情報を取得する
        let program: Program | null = null;
        try {
            // 番組情報取得
            program = await this.programDB.findId(option.programId);
        } catch (err: any) {
            this.log.system.error(`program is not found: ${option.programId}`);
            throw err;
        }

        if (program === null || program.source === 'gguide') {
            // 外部番組の eid は録画用 eventId として検証されていない。
            // 指定された program id の番組情報が見つからなかった
            this.log.system.info(`program is not found: ${option.programId}`);
            throw new Error('ProgramIsNotFound');
        }

        // 予約情報生成
        const newReserve = new Reserve();
        newReserve.updateTime = new Date().getTime();
        this.setProgramToReserve(newReserve, program);

        this.setManualReserveOption(option, newReserve);

        return newReserve;
    }

    /**
     * 時刻指定の手動予約の予約情報を生成する
     * @param option: apid.ManualReserveOption 手動予約オプション
     * @returns: Promise<Reserve> 予約情報
     */
    private async createManualReserveWithSpecifiedTime(option: apid.ManualReserveOption): Promise<Reserve> {
        // 時刻指定の手動予約ではない
        if (typeof option.programId !== 'undefined' || typeof option.timeSpecifiedOption === 'undefined') {
            this.log.system.error('time specified option error');
            throw new Error('TimeSpecifiedOptionIsUndefined');
        }

        // name チェック
        if (typeof option.timeSpecifiedOption.name === 'undefined') {
            this.log.system.error('name is undefined');
            throw new Error('NameIsUndefinedError');
        }

        // 時刻チェック
        if (option.timeSpecifiedOption.endAt <= new Date().getTime()) {
            this.log.system.error('timeSpecifiedOption error');
            throw new Error('TimeSpecifiedOptionError');
        }

        // すでに同じ条件で予約済みでないかチェック
        const oldReserve = await this.reserveDB.findTimeSpecification(option.timeSpecifiedOption).catch(err => {
            this.log.system.error('get old reservation error');
            throw err;
        });
        if (oldReserve !== null) {
            this.log.system.error('conflict add reservation');
            throw new Error('AddReservationConflictError');
        }

        // channel 情報取得
        const channel = await this.channelDB.findId(option.timeSpecifiedOption.channelId).catch(err => {
            if (typeof option.timeSpecifiedOption !== 'undefined') {
                this.log.system.error(`channelId find error: ${option.timeSpecifiedOption.channelId}`);
            }
            this.log.system.error(err);
            throw new Error('ReservationManageModelFindChannelError');
        });
        if (channel === null) {
            this.log.stream.error(`channelId is not found: ${option.timeSpecifiedOption.channelId}`);
            throw new Error('eservationManageModelFindChannelIsNotFound');
        }

        // 予約情報の作成
        const newReserve = new Reserve();
        newReserve.isEventRelay = false;
        newReserve.updateTime = new Date().getTime();
        newReserve.isTimeSpecified = true;
        newReserve.name = StrUtil.toDBStr(option.timeSpecifiedOption.name);
        newReserve.halfWidthName = StrUtil.toHalf(newReserve.name);
        newReserve.startAt = option.timeSpecifiedOption.startAt;
        newReserve.endAt = option.timeSpecifiedOption.endAt;
        newReserve.channelId = channel.id;
        newReserve.channel = channel.channel;
        newReserve.channelType = channel.channelType;

        this.setManualReserveOption(option, newReserve);

        return newReserve;
    }

    /**
     * 手動予約のオプション情報をセットする
     * @param option: apid.ManualReserveOption 手動予約オプション
     * @param newReserve: Reserve セット対象の予約情報
     */
    private setManualReserveOption(option: apid.ManualReserveOption, newReserve: Reserve): void {
        // option から必要な情報をセットする
        newReserve.recordAllServices = option.recordAllServices === true;
        newReserve.priority = option.priority ?? 3;
        newReserve.startMarginSec = option.startMarginSec ?? null;
        newReserve.endMarginSec = option.endMarginSec ?? null;
        newReserve.finishCommandName = option.finishCommandName ?? null;
        newReserve.conflictPolicy = option.conflictPolicy ?? (option.allowEndLack ? 'ALLOW_END_LACK' : 'STRICT');
        newReserve.allowEndLack = newReserve.conflictPolicy === 'ALLOW_END_LACK';
        if (typeof option.tags !== 'undefined') {
            newReserve.tags = JSON.stringify(option.tags);
        }
        if (typeof option.saveOption !== 'undefined') {
            this.setSaveOptionToReserve(newReserve, option.saveOption);
        }
        if (typeof option.encodeOption !== 'undefined') {
            this.setEncodeOptionToReserve(newReserve, option.encodeOption);
        }
    }

    /**
     * イベントリレー用の予約情報を生成する
     * @param programId: apid.ProgramId リレー先の program id
     * @param parentReserve: Reserve リレー元の予約情報
     * @returns: Promise<Reserve> 作成した予約情報
     */
    private async createEventRelayReserve(programId: apid.ProgramId, parentReserve: Reserve): Promise<Reserve> {
        const newReserve = new Reserve();
        newReserve.isEventRelay = true;
        newReserve.updateTime = new Date().getTime();

        // 番組情報を検索する
        let program: Program | null = null;
        try {
            program = await this.programDB.findId(programId);
        } catch (err: any) {
            // 検索に失敗
            this.log.system.error(`program is not found. ${programId}`);
            throw err;
        }

        if (program === null || program.source === 'gguide') {
            // 外部番組の eid は録画用 eventId として検証されていない。
            // 指定された program id の番組が存在しない
            this.log.system.error(`program is not found. ${programId}`);
            throw new Error('ProgramIsNotFound');
        }

        // 取得した番組情報をセットする
        this.setProgramToReserve(newReserve, program);

        // リレー元の予約情報から必要な情報をセットする
        newReserve.ruleId = parentReserve.ruleId;
        newReserve.finishCommandName = parentReserve.finishCommandName;
        newReserve.allowEndLack = parentReserve.allowEndLack;
        newReserve.priority = parentReserve.priority;
        newReserve.conflictPolicy = parentReserve.conflictPolicy;
        newReserve.startMarginSec = parentReserve.startMarginSec ?? null;
        newReserve.endMarginSec = parentReserve.endMarginSec ?? null;
        newReserve.tags = parentReserve.tags;
        newReserve.parentDirectoryName = parentReserve.parentDirectoryName;
        newReserve.directory = parentReserve.directory;
        newReserve.recordedFormat = parentReserve.recordedFormat;
        newReserve.encodeMode1 = parentReserve.encodeMode1;
        newReserve.encodeMode2 = parentReserve.encodeMode2;
        newReserve.encodeMode3 = parentReserve.encodeMode3;
        newReserve.encodeParentDirectoryName1 = parentReserve.encodeParentDirectoryName1;
        newReserve.encodeParentDirectoryName2 = parentReserve.encodeParentDirectoryName2;
        newReserve.encodeParentDirectoryName3 = parentReserve.encodeParentDirectoryName3;
        newReserve.encodeDirectory1 = parentReserve.encodeDirectory1;
        newReserve.encodeDirectory2 = parentReserve.encodeDirectory2;
        newReserve.encodeDirectory3 = parentReserve.encodeDirectory3;
        newReserve.isDeleteOriginalAfterEncode = parentReserve.isDeleteOriginalAfterEncode;

        return newReserve;
    }

    /**
     * 引数で指定した予約が追加可能かチェックする。エラーが発生した場合は追加が不可能
     * @param newReserve
     */
    private async checkSingleReserveConflict(newReserve: Reserve): Promise<apid.PreemptedReserve[]> {
        // 追加する予約情報と重複する予約情報を取得 (競合, 除外, 重複しているものは除く)
        let reserves: Reserve[] = [];
        try {
            reserves = await this.reserveDB.findTimeRanges({
                times: [
                    {
                        startAt: newReserve.startAt,
                        endAt: newReserve.endAt,
                    },
                ],
                hasSkip: false,
                hasConflict: false,
                hasOverlap: false,
            });
        } catch (err: any) {
            this.log.system.error('reservation get error');
            throw err;
        }

        reserves.push(newReserve);
        const newReserves = await this.createPlannerReserves(reserves);
        const candidate = newReserves.find(reserve => reserve.id === newReserve.id);
        const preempted = newReserves.filter(reserve => reserve.id !== newReserve.id && reserve.isConflict);
        const canPreempt =
            newReserve.conflictPolicy === 'PREEMPT_LOWER_PRIORITY' &&
            preempted.length > 0 &&
            preempted.every(reserve => reserve.priority < newReserve.priority);
        if (candidate?.isConflict === true || (preempted.length > 0 && !canPreempt)) {
            this.log.system.error(`program is conflict. programId: ${newReserve.programId}`);
            throw new Error('ReservationManageModelAddReserveConflict');
        }
        return canPreempt ? preempted.map(reserve => ({ reserveId: reserve.id, reason: 'PRIORITY_PREEMPTED' })) : [];
    }

    /** planner モードで追加・編集した予約と同じ連結窓を再計算して保存する */
    private async replanConnectedReservations(seed: Reserve): Promise<void> {
        if (this.configuration.getConfig().reservation?.scheduler === 'legacy') return;

        const ranges = [{ startAt: seed.startAt, endAt: seed.endAt }];
        const affected = new Map<number, Reserve>();
        for (let pass = 0; pass < 100; pass++) {
            const found = await this.reserveDB.findTimeRanges({
                times: ranges,
                hasSkip: true,
                hasConflict: true,
                hasOverlap: true,
            });
            let expanded = false;
            for (const reserve of found) {
                affected.set(reserve.id, reserve);
                for (const range of ranges) {
                    if (reserve.startAt < range.endAt && reserve.endAt > range.startAt) {
                        const startAt = Math.min(range.startAt, reserve.startAt);
                        const endAt = Math.max(range.endAt, reserve.endAt);
                        if (startAt !== range.startAt || endAt !== range.endAt) {
                            range.startAt = startAt;
                            range.endAt = endAt;
                            expanded = true;
                        }
                    }
                }
            }
            if (!expanded) break;
        }

        const oldReserves = [...affected.values()];
        const newReserves = await this.createPlannerReserves(oldReserves);
        const oldById = new Map(oldReserves.map(reserve => [reserve.id, reserve]));
        const updates = newReserves.filter(reserve => {
            const old = oldById.get(reserve.id);
            return (
                old !== undefined &&
                (old.plannedTunerIndex !== reserve.plannedTunerIndex ||
                    old.isConflict !== reserve.isConflict ||
                    old.conflictInfo !== reserve.conflictInfo)
            );
        });
        if (updates.length === 0) return;
        await this.reserveDB.updateMany({ update: updates, isSuppressLog: false });
        const plannedSeed = updates.find(reserve => reserve.id === seed.id);
        if (plannedSeed !== undefined) {
            seed.plannedTunerIndex = plannedSeed.plannedTunerIndex;
            seed.isConflict = plannedSeed.isConflict;
            seed.conflictInfo = plannedSeed.conflictInfo;
        }
        const existingUpdates = updates.filter(reserve => reserve.id !== seed.id);
        if (existingUpdates.length > 0) {
            this.reserveEvent.emitUpdated({ update: existingUpdates, isSuppressLog: false });
        }
    }

    /**
     * 手動予約のプションが正しくセットされているかチェックする
     * @param option: ManualReserveOption | EditManualReserveOption
     * @return 正しくセットされていれば true を返す
     */
    private checkManualReserveOption(option: apid.ManualReserveOption, isEdit: boolean = false): boolean {
        let isFail = false;
        if (
            option.priority !== undefined &&
            (!Number.isInteger(option.priority) || option.priority < 1 || option.priority > 5)
        )
            return false;
        if (
            option.conflictPolicy !== undefined &&
            !['STRICT', 'ALLOW_END_LACK', 'ALLOW_HEAD_LACK', 'ALLOW_PARTIAL', 'PREEMPT_LOWER_PRIORITY'].includes(
                option.conflictPolicy,
            )
        )
            return false;
        if (
            [option.startMarginSec, option.endMarginSec].some(
                value => value != null && (!Number.isInteger(value) || value < 0 || value > 3600),
            )
        )
            return false;

        // エンコードオプションチェック
        isFail =
            typeof option.encodeOption !== 'undefined' &&
            this.optionChecker.checkEncodeOption(option.encodeOption) === false;

        // 時刻指定予約なのに timeSpecifiedOption が設定されていない
        if (isEdit === false) {
            isFail = typeof option.programId === 'undefined' && typeof option.timeSpecifiedOption === 'undefined';
        }

        return !isFail;
    }

    /**
     * reserve に program の内容をセットする
     * @param reserve: Reserve
     * @param program: Program
     */
    private setProgramToReserve(reserve: Reserve, program: Program | ProgramWithOverlap): void {
        if (reserve.programId !== program.id || reserve.programUpdateTime !== program.updateTime) {
            reserve.plannedEndAt = null;
        }
        reserve.programId = program.id;
        reserve.programUpdateTime = program.updateTime;
        reserve.channelId = program.channelId;
        reserve.channel = program.channel;
        reserve.channelType = program.channelType;
        reserve.startAt = program.startAt;
        reserve.endAt = program.endAt;
        // 放送終了時刻が未定なら endAt は暫定値。画面で注意喚起するために保持する
        reserve.isTimeUndefined = isDurationUndefined(program.duration);
        reserve.name = program.name;
        reserve.shortName = program.shortName;
        reserve.halfWidthName = program.halfWidthName;
        reserve.description = program.description;
        reserve.halfWidthDescription = program.halfWidthDescription;
        reserve.extended = program.extended;
        reserve.halfWidthExtended = program.halfWidthExtended;
        reserve.rawExtended = program.rawExtended;
        reserve.rawHalfWidthExtended = program.rawHalfWidthExtended;
        reserve.genre1 = program.genre1;
        reserve.subGenre1 = program.subGenre1;
        reserve.genre2 = program.genre2;
        reserve.subGenre2 = program.subGenre2;
        reserve.genre3 = program.genre3;
        reserve.subGenre3 = program.subGenre3;
        reserve.videoType = program.videoType;
        reserve.videoResolution = program.videoResolution;
        reserve.videoComponentType = program.videoComponentType;
        reserve.videoStreamContent = program.videoStreamContent;
        reserve.audioSamplingRate = program.audioSamplingRate;
        reserve.audioComponentType = program.audioComponentType;
    }

    /**
     * reserve に saveOption の内容をセットする
     * @param reserve: Reserve
     * @param saveOption: SaveOption
     */
    private setSaveOptionToReserve(reserve: Reserve, saveOption: apid.ReserveSaveOption | undefined): void {
        if (typeof saveOption === 'undefined') {
            reserve.parentDirectoryName = null;
            reserve.directory = null;
            reserve.recordedFormat = null;

            return;
        }

        reserve.parentDirectoryName =
            typeof saveOption.parentDirectoryName === 'undefined' ? null : saveOption.parentDirectoryName;

        reserve.directory = typeof saveOption.directory === 'undefined' ? null : saveOption.directory;

        reserve.recordedFormat = typeof saveOption.recordedFormat === 'undefined' ? null : saveOption.recordedFormat;
    }

    /**
     * reserve に encodeOption の内容をセットする
     * @param reserve: Reserve
     * @param encodeOption: apid.ReserveEncodedOption
     */
    private setEncodeOptionToReserve(reserve: Reserve, encodeOption: apid.ReserveEncodedOption | undefined): void {
        if (typeof encodeOption === 'undefined') {
            reserve.encodeMode1 = null;
            reserve.encodeMode2 = null;
            reserve.encodeMode3 = null;
            reserve.encodeParentDirectoryName1 = null;
            reserve.encodeParentDirectoryName2 = null;
            reserve.encodeParentDirectoryName3 = null;
            reserve.encodeDirectory1 = null;
            reserve.encodeDirectory2 = null;
            reserve.encodeDirectory3 = null;
            reserve.isDeleteOriginalAfterEncode = false;

            return;
        }

        reserve.encodeMode1 = typeof encodeOption.mode1 === 'undefined' ? null : encodeOption.mode1;
        reserve.encodeMode2 = typeof encodeOption.mode2 === 'undefined' ? null : encodeOption.mode2;
        reserve.encodeMode3 = typeof encodeOption.mode3 === 'undefined' ? null : encodeOption.mode3;

        reserve.encodeParentDirectoryName1 =
            typeof encodeOption.encodeParentDirectoryName1 === 'undefined'
                ? null
                : encodeOption.encodeParentDirectoryName1;
        reserve.encodeParentDirectoryName2 =
            typeof encodeOption.encodeParentDirectoryName2 === 'undefined'
                ? null
                : encodeOption.encodeParentDirectoryName2;
        reserve.encodeParentDirectoryName3 =
            typeof encodeOption.encodeParentDirectoryName3 === 'undefined'
                ? null
                : encodeOption.encodeParentDirectoryName3;

        reserve.encodeDirectory1 = typeof encodeOption.directory1 === 'undefined' ? null : encodeOption.directory1;
        reserve.encodeDirectory2 = typeof encodeOption.directory2 === 'undefined' ? null : encodeOption.directory2;
        reserve.encodeDirectory3 = typeof encodeOption.directory3 === 'undefined' ? null : encodeOption.directory3;

        reserve.isDeleteOriginalAfterEncode = encodeOption.isDeleteOriginalAfterEncode;
    }

    /**
     * 手動予約の更新
     */
    public async update(reserveId: apid.ReserveId, isSuppressLog: boolean = false): Promise<void> {
        // 実行権取得
        const exeId = await this.executeManagementModel.getExecution(ReservationManageModel.UPDATE_RESERVE_PRIORITY);
        const finalize = () => {
            this.executeManagementModel.unLockExecution(exeId);
        };

        if (isSuppressLog === false) {
            this.log.system.info(`update reservation: ${reserveId}`);
        }

        // 予約情報を取得する
        const oldReserve = await this.reserveDB.findId(reserveId).catch(err => {
            finalize();
            this.log.system.error(`get reservation error: ${reserveId}`);
            throw err;
        });
        if (oldReserve === null) {
            finalize();
            this.log.system.error(`reservation is not  is not found: ${reserveId}`);
            throw new Error('ReservationIsNotFound');
        }

        // programId 予約か確認する
        if (oldReserve.programId === null) {
            finalize();
            this.log.system.warn(`reservation is not program id reservation: ${reserveId}`);

            return;
        }

        // 番組情報を取得する
        const newProgram = await this.programDB.findId(oldReserve.programId).catch(err => {
            finalize();
            this.log.system.error(`get program error: ${reserveId}`);
            throw err;
        });

        // 番組情報が存在するか確認する
        if (newProgram === null) {
            finalize();
            this.log.system.warn(`program is not found: ${reserveId}`);

            return;
        }

        // 番組情報に更新があったか確認する
        if (oldReserve.programUpdateTime === newProgram.updateTime) {
            finalize();
            if (isSuppressLog === false) {
                this.log.system.info(`no update reservation: ${reserveId}`);
            }

            return;
        }

        // 予約情報生成
        const newReserve = Object.assign({}, oldReserve);
        this.setProgramToReserve(newReserve, newProgram);
        newReserve.updateTime = oldReserve.updateTime;
        newReserve.isConflict = false;
        newReserve.isEventRelay = oldReserve.isEventRelay;

        // EPG 追従による再スケジュールを記録する (変更前後の時刻を併記する)
        if (oldReserve.startAt !== newReserve.startAt || oldReserve.endAt !== newReserve.endAt) {
            const messages = [
                `reschedule reservation: ${reserveId}`,
                `programId: ${oldReserve.programId}`,
                `name: ${newReserve.name}`,
                `start: ${formatTimeChange(oldReserve.startAt, newReserve.startAt)}`,
                `end: ${formatTimeChange(oldReserve.endAt, newReserve.endAt)}`,
                `duration: ${formatLogDuration(newProgram.duration)}`,
            ];
            const durationNote = formatDurationUndefinedChange(null, newProgram.duration);
            if (durationNote !== null) {
                messages.push(durationNote);
            }
            this.log.system.info(messages.join(' '));
        }

        // 新旧の予約での差分を生成
        const diff = await this.createDiff(
            {
                times: [
                    {
                        startAt: oldReserve.startAt,
                        endAt: oldReserve.endAt,
                    },
                    {
                        startAt: newReserve.startAt,
                        endAt: newReserve.endAt,
                    },
                ],
                hasSkip: false,
                hasConflict: true,
                hasOverlap: false,
                excludeReserveId: reserveId,
            },
            [newReserve],
            [oldReserve],
            isSuppressLog,
        ).catch(err => {
            finalize();
            throw err;
        });

        finalize();

        if (isSuppressLog === false) {
            this.log.system.info(`successful update reservation: ${reserveId}`);
        }

        // イベント発行
        this.reserveEvent.emitUpdated(diff);
    }

    /**
     * ルール変更
     * @param ruleId: rule id
     * @param isSuppressLog ログ出力を抑えるか
     * @param isFirstUpdate: boolean 初回更新か?
     */
    public async updateRule(
        ruleId: apid.RuleId,
        isSuppressLog: boolean = false,
        isFirstUpdate: boolean = false,
        isSuppressRelatedRuleUpdate: boolean = false,
        ruleProgramCache: Map<apid.RuleId, Promise<ProgramWithOverlap[]>> = new Map(),
        overlapChanges?: Map<apid.ProgramId, Set<apid.RuleId>>,
    ): Promise<void> {
        // 実行権取得
        const exeId = await this.executeManagementModel.getExecution(
            ReservationManageModel.RULE_UPDATE_RESERVE_PRIORITY,
        );
        const finalize = () => {
            this.executeManagementModel.unLockExecution(exeId);
        };

        try {
            const changedProgramIds = await this.updateRuleWithExecution(
                ruleId,
                isSuppressLog,
                isFirstUpdate,
                ruleProgramCache,
            );
            if (overlapChanges !== undefined) {
                for (const programId of changedProgramIds) {
                    const sourceIds = overlapChanges.get(programId) ?? new Set<apid.RuleId>();
                    sourceIds.add(ruleId);
                    overlapChanges.set(programId, sourceIds);
                }
            }
            if (isSuppressRelatedRuleUpdate === false) {
                await this.updateRelatedRulesWithExecution(ruleId, changedProgramIds, isSuppressLog, ruleProgramCache);
            }
        } finally {
            finalize();
        }
    }

    /** 録画完了番組と同じ局・shortName に一致するルールと指定ルールを再評価する。 */
    public async updateRulesByChannelAndShortName(
        channelId: apid.ChannelId,
        shortName: string,
        alwaysRuleIds: apid.RuleId[] = [],
    ): Promise<void> {
        const candidateRuleIds = await this.ruleDB.findCandidateIdsByChannelId(channelId);
        const alwaysRuleIdSet = new Set(alwaysRuleIds);
        const ruleIds = [...new Set([...candidateRuleIds, ...alwaysRuleIdSet])].sort((a, b) => a - b);
        const cache = new Map<apid.RuleId, Promise<ProgramWithOverlap[]>>();
        for (const ruleId of ruleIds) {
            try {
                if (alwaysRuleIdSet.has(ruleId) === true) {
                    await this.updateRule(ruleId, false, false, false, cache);
                    continue;
                }
                const rule = await this.ruleDB.findId(ruleId, true);
                if (rule === null || rule.reserveOption.enable !== true || rule.isTimeSpecification === true) continue;
                const programs = await this.getRulePrograms(rule, cache);
                if (programs.some(program => program.channelId === channelId && program.shortName === shortName)) {
                    await this.updateRule(ruleId, false, false, false, cache);
                }
            } catch (err) {
                this.log.system.error(`rule re-evaluation after recording failed: ${ruleId}`);
                this.log.system.error(err);
            }
        }
    }

    /** 同じ実行権の下で関連ルールを一度だけ再評価する。 */
    private async updateRelatedRulesWithExecution(
        ruleId: apid.RuleId,
        programIds: apid.ProgramId[],
        isSuppressLog: boolean,
        ruleProgramCache: Map<apid.RuleId, Promise<ProgramWithOverlap[]>>,
    ): Promise<void> {
        if (programIds.length === 0) {
            return;
        }
        const relatedReserves = await this.reserveDB.findProgramIds(programIds);
        const relatedRuleIds = new Set(
            relatedReserves
                .filter(
                    reserve => reserve.ruleId !== null && reserve.ruleId !== ruleId && reserve.isEventRelay === false,
                )
                .map(reserve => reserve.ruleId as apid.RuleId),
        );
        // 内部更新は関連ルール更新を呼ばないため、再波及も実行権の再取得も発生しない。
        for (const relatedRuleId of relatedRuleIds) {
            await this.updateRuleWithExecution(relatedRuleId, isSuppressLog, false, ruleProgramCache);
        }
    }

    private async updateRuleWithExecution(
        ruleId: apid.RuleId,
        isSuppressLog: boolean,
        isFirstUpdate: boolean,
        ruleProgramCache: Map<apid.RuleId, Promise<ProgramWithOverlap[]>>,
    ): Promise<apid.ProgramId[]> {
        if (isSuppressLog === false) {
            this.log.system.info(`update rule reservation: ${ruleId}`);
        }

        // ルールを取得
        const rule = await this.ruleDB.findId(ruleId, true).catch(err => {
            this.log.system.error(`get rule error: ${ruleId}`);
            this.log.system.error(err);
            throw err;
        });

        /**
         * 更新前のルール予約と更新後のルール予約による他の予約の影響を計算する必要があるので、
         * 古いルール予約と新しいルール予約の番組情報を取得し、
         * reserveDB.findTimeRanges で該当する予約を取り出す
         */

        // reserveDB.findTimeRanges で使用するために新旧ルール予約の開始、終了時刻を保存する
        const times: IReserveTimeOption[] = [];

        // 古い予約情報の取り出し
        const oldRuleReserves = await this.reserveDB
            .findRuleId({
                ruleId: ruleId,
                hasSkip: true,
                hasConflict: true,
                hasOverlap: true,
                hasEventRelay: false, // イベントリレーの情報は更新対象とさせないため除外
            })
            .catch(err => {
                this.log.system.error(`find rule reservation error: ${ruleId}`);
                this.log.system.error(err);
                throw err;
            });

        // 新しい予約情報検索
        const newRulePrograms =
            rule !== null && rule.reserveOption.enable === true && rule.isTimeSpecification === false
                ? await this.getRulePrograms(rule, ruleProgramCache)
                : [];

        // 予約情報作成
        const newRuleReserves: Reserve[] = [];
        if (rule !== null && rule.reserveOption.enable === true) {
            // 新しいルール予約情報に skip, overlap の情報をコピーするための索引を作成
            const oldRuleIndex: { [key: string]: Reserve } = {};
            for (const old of oldRuleReserves) {
                oldRuleIndex[this.createReserveKey(old)] = old;
            }

            const updateTime = new Date().getTime();
            if (rule.isTimeSpecification === true) {
                // 時刻指定予約
                if (
                    typeof rule.searchOption.keyword === 'undefined' ||
                    typeof rule.searchOption.channelIds === 'undefined' ||
                    typeof rule.searchOption.times === 'undefined'
                ) {
                    this.log.system.error(`rule search option error: ${ruleId}`);
                    throw new Error('RuleSearchOptionError');
                }

                // times 準備
                const baseTime = getJstMidnight(updateTime);
                for (const time of rule.searchOption.times) {
                    if (typeof time.start === 'undefined' || typeof time.range === 'undefined') {
                        throw new Error('RuleSearchTimesOptionError');
                    }

                    // 曜日情報
                    const weeks: boolean[] = [
                        (time.week & 0x01) !== 0, // 日
                        (time.week & 0x02) !== 0, // 月
                        (time.week & 0x04) !== 0, // 火
                        (time.week & 0x08) !== 0, // 水
                        (time.week & 0x10) !== 0, // 木
                        (time.week & 0x20) !== 0, // 金
                        (time.week & 0x40) !== 0, // 土
                    ];

                    for (let i = 0; i < 8; i++) {
                        // 1 週間分の予約情報を作成する
                        const startAt =
                            baseTime + 1000 * 60 * 60 * 24 * i + (time.start + (time.startMinute ?? 0) * 60) * 1000;
                        const endAt =
                            baseTime +
                            1000 * 60 * 60 * 24 * i +
                            (time.start + (time.startMinute ?? 0) * 60 + time.range + (time.rangeMinute ?? 0) * 60) *
                                1000;

                        if (endAt < updateTime || weeks[getJstDay(startAt)] === false) {
                            // 終了時刻が現在時刻より古い or 有効な曜日ではない
                            continue;
                        }

                        // 予約情報検索のために時刻位置取得
                        times.push({
                            startAt: startAt,
                            endAt: endAt,
                        });
                    }
                }

                for (const channelId of rule.searchOption.channelIds) {
                    // channelId
                    let channel: Channel | null;
                    try {
                        channel = await this.channelDB.findId(channelId);
                    } catch (err: any) {
                        this.log.system.error(`get channel id error: ${channelId}`);
                        continue;
                    }
                    if (channel === null) {
                        this.log.system.error(`channel id is not found: ${channelId}`);
                        continue;
                    }

                    // times の分だけ予約情報を生成する
                    for (const time of times) {
                        // 予約情報セット
                        const newReserve = new Reserve();
                        newReserve.isTimeSpecified = true;
                        newReserve.name = StrUtil.toDBStr(rule.searchOption.keyword);
                        newReserve.halfWidthName = StrUtil.toHalf(newReserve.name);
                        newReserve.updateTime = updateTime;
                        newReserve.startAt = time.startAt;
                        newReserve.endAt = time.endAt;
                        newReserve.channelId = channelId;
                        newReserve.channel = channel.channel;
                        newReserve.channelType = channel.channelType;
                        this.setProgramToRuleReserve(newReserve, null, <RuleWithCnt>rule, updateTime);

                        // skip, overlap コピー
                        const oldReserve = oldRuleIndex[this.createReserveKey(newReserve)];
                        if (typeof oldReserve !== 'undefined') {
                            newReserve.isSkip = oldReserve.isSkip;
                            newReserve.isIgnoreOverlap = oldReserve.isIgnoreOverlap;
                            newReserve.isOverlap = oldReserve.isOverlap;
                        }

                        newRuleReserves.push(newReserve);
                    }
                }
            } else if (newRulePrograms.length !== 0) {
                // 新しいルールに一致する予約情報があった
                for (const program of newRulePrograms) {
                    const newReserve = new Reserve();
                    // 予約情報追加
                    this.setProgramToRuleReserve(newReserve, program, <RuleWithCnt>rule, updateTime);

                    // skip, overlap 情報をコピー
                    const oldReserve = oldRuleIndex[this.createReserveKey(newReserve)];
                    if (typeof oldReserve !== 'undefined') {
                        newReserve.isSkip = oldReserve.isSkip;
                        newReserve.isIgnoreOverlap = oldReserve.isIgnoreOverlap;
                        // isIgnoreOverlap が有効な場合はプログラム検索の重複結果ではなく予約の重複結果をコピーする
                        newReserve.isOverlap =
                            oldReserve.isIgnoreOverlap === true ? oldReserve.isOverlap : program.overlap;
                    }
                    newRuleReserves.push(newReserve);

                    // 予約情報検索のために時刻位置取得
                    times.push({
                        startAt: program.startAt,
                        endAt: program.endAt,
                    });
                }
            }
        }

        // createDiff の base は重複予約を除くため、他ルールの重複は番組 ID で別途取得する。
        const programIds = newRuleReserves.flatMap(reserve => (reserve.programId === null ? [] : [reserve.programId]));
        const otherReserves = programIds.length === 0 ? [] : await this.reserveDB.findProgramIds(programIds);
        const sourceRuleIds = new Set(
            otherReserves
                .filter(reserve => reserve.ruleId !== null && reserve.ruleId !== ruleId && isRuleOverlapSource(reserve))
                .map(reserve => reserve.ruleId as apid.RuleId),
        );
        const currentSourcePrograms = new Map<apid.RuleId, Set<apid.ProgramId>>();
        for (const sourceRuleId of sourceRuleIds) {
            const sourceRule = await this.ruleDB.findId(sourceRuleId, true);
            if (
                sourceRule === null ||
                sourceRule.reserveOption.enable !== true ||
                sourceRule.isTimeSpecification === true
            ) {
                continue;
            }
            // 波及された overlap 自体を根拠にせず、現在の履歴判定を確認する。
            // 期限切れや条件変更後に、波及先同士が重複状態を固定し合うことを防ぐ。
            const sourcePrograms = await this.getRulePrograms(sourceRule, ruleProgramCache);
            currentSourcePrograms.set(
                sourceRuleId,
                new Set(sourcePrograms.filter(program => program.overlap === true).map(program => program.id)),
            );
        }
        for (const reserve of newRuleReserves) {
            if (
                otherReserves.some(
                    source =>
                        shouldPropagateRuleOverlap(reserve, source) &&
                        currentSourcePrograms
                            .get(source.ruleId as apid.RuleId)
                            ?.has(source.programId as apid.ProgramId) === true,
                )
            ) {
                reserve.isOverlap = true;
            }
        }

        const oldOverlaps = getRuleOverlapProgramIds(oldRuleReserves);
        const newOverlaps = getRuleOverlapProgramIds(newRuleReserves);
        const changedProgramIds = [...new Set([...oldOverlaps, ...newOverlaps])].filter(
            programId => oldOverlaps.has(programId) !== newOverlaps.has(programId),
        );

        // 古いルール予約の時刻位置取得
        for (const reserve of oldRuleReserves) {
            times.push({ startAt: reserve.startAt, endAt: reserve.endAt });
        }

        // 初回更新かつ時刻指定予約である場合は
        // createDiff 実行時に差分を出して録画タイマーを生成するように強制する
        if (isFirstUpdate === true && rule?.isTimeSpecification === true) {
            for (const r of oldRuleReserves) {
                r.ruleUpdateCnt = -1; // ruleUpdateCnt は 0 以上しか存在しないので強制的に差分となる
            }
        }

        // 新旧の予約での差分を生成
        const diff = await this.createDiff(
            {
                times: times,
                hasSkip: false,
                hasConflict: true,
                hasOverlap: false,
                excludeRuleId: ruleId, // ruleId 指定で古いルール予約は除外する
            },
            newRuleReserves,
            oldRuleReserves,
            isSuppressLog,
        ).catch(err => {
            throw err;
        });

        if (isSuppressLog === false) {
            this.log.system.info(`successful update rule reservation: ${ruleId}`);
        }

        // イベント発行
        this.reserveEvent.emitUpdated(diff);
        return changedProgramIds;
    }

    private getRulePrograms(
        rule: apid.Rule | RuleWithCnt,
        cache: Map<apid.RuleId, Promise<ProgramWithOverlap[]>>,
    ): Promise<ProgramWithOverlap[]> {
        const ruleId = rule.id;
        let programs = cache.get(ruleId);
        if (programs === undefined) {
            programs = this.programDB
                .findRule({ searchOption: rule.searchOption, reserveOption: rule.reserveOption })
                .then(rows => rows.filter(program => program.source !== 'gguide'))
                .catch(err => {
                    this.log.system.error(`find rule error: ${ruleId}`);
                    this.log.system.error(err);
                    throw err;
                });
            cache.set(ruleId, programs);
        }
        return programs;
    }

    /**
     * reserve に 番組情報とルール情報をセットする
     * @param reserve: Reserve
     * @param program: ProgramWithOverlap | null
     * @param rule: RuleWithCnt
     * @param updateTime: apid.UnixtimeMS
     */
    private setProgramToRuleReserve(
        reserve: Reserve,
        program: ProgramWithOverlap | null,
        rule: RuleWithCnt,
        updateTime: apid.UnixtimeMS,
    ): void {
        reserve.ruleId = rule.id;
        reserve.ruleUpdateCnt = rule.updateCnt;
        reserve.updateTime = updateTime;
        reserve.recordAllServices = rule.reserveOption.recordAllServices === true;
        reserve.priority = rule.reserveOption.priority ?? 3;
        reserve.conflictPolicy =
            rule.reserveOption.conflictPolicy ?? (rule.reserveOption.allowEndLack ? 'ALLOW_END_LACK' : 'STRICT');
        reserve.allowEndLack = reserve.conflictPolicy === 'ALLOW_END_LACK';
        reserve.startMarginSec = rule.reserveOption.startMarginSec ?? null;
        reserve.endMarginSec = rule.reserveOption.endMarginSec ?? null;
        reserve.finishCommandName = rule.reserveOption.finishCommandName ?? null;

        if (typeof rule.reserveOption.tags !== 'undefined') {
            reserve.tags = JSON.stringify(rule.reserveOption.tags);
        }

        if (program !== null) {
            reserve.isOverlap = program.overlap;
            this.setProgramToReserve(reserve, program);
        }

        if (typeof rule.saveOption !== 'undefined') {
            this.setSaveOptionToReserve(reserve, rule.saveOption);
        }

        if (typeof rule.encodeOption !== 'undefined') {
            this.setEncodeOptionToReserve(reserve, rule.encodeOption);
        }
    }

    /**
     * 新旧の予約の差分を生成 & DB へ適応する
     * @param findOption :IFindTimeRangesOption
     * @param addNewReserves: 新規追加する予約
     * @param addOldReserves: 旧のみに含まれる予約
     * @param isSuppressLog: ログ出力を抑えるか
     * @return IReserveUpdateValues
     */
    private async createDiff(
        findOption: IFindTimeRangesOption,
        addNewReserves: Reserve[],
        addOldReserves: Reserve[],
        isSuppressLog: boolean,
    ): Promise<IReserveUpdateValues> {
        // 影響を受ける可能性のある予約を取り出す
        const ranges = findOption.times.map(range => ({ ...range }));
        const affectedReserves = new Map<number, Reserve>();
        for (let pass = 0; pass < 100; pass++) {
            const found = await this.reserveDB.findTimeRanges({ ...findOption, times: ranges }).catch(err => {
                this.log.system.error('reserve get error');
                throw err;
            });
            let expanded = false;
            for (const reserve of found) {
                if (affectedReserves.has(reserve.id) === false) {
                    affectedReserves.set(reserve.id, reserve);
                    expanded = true;
                }
                for (const range of ranges) {
                    if (reserve.startAt < range.endAt && reserve.endAt > range.startAt) {
                        const startAt = Math.min(range.startAt, reserve.startAt);
                        const endAt = Math.max(range.endAt, reserve.endAt);
                        if (startAt !== range.startAt || endAt !== range.endAt) {
                            range.startAt = startAt;
                            range.endAt = endAt;
                            expanded = true;
                        }
                    }
                }
            }
            if (expanded === false) break;
        }
        const baseReserves = [...affectedReserves.values()];
        let newReserves = this.copyReserveArray(addNewReserves);
        // baseReserves を破壊しないように copyReserveArray で deep copy する
        Array.prototype.push.apply(newReserves, this.copyReserveArray(baseReserves));

        // 予約情報を計算
        newReserves = await this.createReserves(newReserves);

        // 古い予約情報と差分を列挙する
        const oldReserves = this.copyReserveArray(addOldReserves);
        // baseReserves を破壊しないように copyReserveArray で deep copy する
        Array.prototype.push.apply(oldReserves, this.copyReserveArray(baseReserves));

        // oldReserves と newReserves の差分を列挙
        const diff = this.createReservesDiff(oldReserves, newReserves, isSuppressLog);

        if (isSuppressLog === false) {
            this.log.system.info({
                insert: typeof diff.insert === 'undefined' ? 0 : diff.insert.length,
                update: typeof diff.update === 'undefined' ? 0 : diff.update.length,
                delete: typeof diff.delete === 'undefined' ? 0 : diff.delete.length,
            });
        }

        // 列挙した予約情報を DB へ反映させる
        await this.reserveDB.updateMany(diff).catch(err => {
            this.log.system.error('reserves update many error');
            throw err;
        });

        return diff;
    }

    /**
     * Reserve[] をコピーする
     * @param src: Reserve[]
     * @return Reserve[]
     */
    private copyReserveArray(src: Reserve[]): Reserve[] {
        const newReserves: Reserve[] = [];

        for (const reserve of src) {
            newReserves.push(Object.assign({}, reserve));
        }

        return newReserves;
    }

    /**
     * 予約情報の差分作成
     * 手動時刻指定予約の差分はチェックしないので注意
     * @param oldReserves: Reserve[]
     * @param newReserves: Reserve[]
     * @param isSuppressLog: boolean ログ出力を抑えるか
     * @return IReserveUpdateValues
     */
    private createReservesDiff(
        oldReserves: Reserve[],
        newReserves: Reserve[],
        isSuppressLog: boolean,
    ): IReserveUpdateValues {
        const diff: IReserveUpdateValues = {
            isSuppressLog: isSuppressLog,
        };

        diff.insert = [];
        diff.update = [];
        diff.delete = [];

        // 検索用のインデックスを作成
        const idIndex: { [key: string]: ReserveDiffData } = {}; // program id
        const timeIndex: { [key: string]: ReserveDiffData } = {}; // 時刻指定予約
        for (const reserve of oldReserves) {
            if (reserve.programId === null) {
                timeIndex[this.createReserveKey(reserve)] = {
                    reserve: reserve,
                    isChecked: false,
                };
            } else {
                idIndex[this.createReserveKey(reserve)] = {
                    reserve: reserve,
                    isChecked: false,
                };
            }
        }

        // 差分チェック
        for (const newReserve of newReserves) {
            const key = this.createReserveKey(newReserve);
            if (typeof idIndex[key] !== 'undefined') {
                idIndex[key].isChecked = true;
                const oldReserve = idIndex[key].reserve;
                // oldReserve と差分をチェック
                if (this.checkProgramIdReserveDiff(oldReserve, newReserve)) {
                    // update のために reserve id をコピーする
                    newReserve.id = oldReserve.id;
                    diff.update.push(newReserve);
                }
            } else if (typeof timeIndex[key] !== 'undefined') {
                timeIndex[key].isChecked = true;
                const oldReserve = timeIndex[key].reserve;
                // oldReserve と差分をチェック
                if (this.checkTimeRuleReserveDiff(oldReserve, newReserve)) {
                    // update のために reserve id をコピーする
                    newReserve.id = oldReserve.id;
                    diff.update.push(newReserve);
                }
            } else {
                // 新規追加予約情報
                diff.insert.push(newReserve);
            }
        }

        // 削除する予約を追加
        for (const key in idIndex) {
            if (idIndex[key].isChecked === false) {
                diff.delete.push(idIndex[key].reserve);
            }
        }
        for (const key in timeIndex) {
            if (timeIndex[key].isChecked === false) {
                diff.delete.push(timeIndex[key].reserve);
            }
        }

        return diff;
    }

    /**
     * 予約情報から固有の key を作成する
     * @param reserve: Reserve
     * @return string
     */
    private createReserveKey(reserve: Reserve): string {
        return (
            (reserve.programId === null
                ? `${reserve.startAt}-${reserve.endAt}-${reserve.channel}`
                : `${reserve.programId}`) + `-${reserve.ruleId}`
        );
    }

    /**
     * program id のある予約に差分があるかチェック
     * @param oldReserves: Reserve
     * @param newReserve: Reserve
     * @return boolean 差分があれば true
     */
    private checkProgramIdReserveDiff(oldReserve: Reserve, newReserve: Reserve): boolean {
        return (
            oldReserve.programId === newReserve.programId &&
            (oldReserve.programUpdateTime !== newReserve.programUpdateTime ||
                oldReserve.ruleUpdateCnt !== newReserve.ruleUpdateCnt ||
                oldReserve.isSkip !== newReserve.isSkip ||
                oldReserve.isConflict !== newReserve.isConflict ||
                oldReserve.conflictInfo !== newReserve.conflictInfo ||
                oldReserve.plannedTunerIndex !== newReserve.plannedTunerIndex ||
                oldReserve.plannedEndAt !== newReserve.plannedEndAt ||
                oldReserve.isOverlap !== newReserve.isOverlap)
        );
    }

    /**
     * 時刻ルール予約の差分をチェク
     * 手動時刻指定予約の差分はチェックしないので注意
     * @param oldReserve: Reserve
     * @param newReserve: Reserve
     * @return boolean 差分があれば true
     */
    private checkTimeRuleReserveDiff(oldReserve: Reserve, newReserve: Reserve): boolean {
        if (
            oldReserve.conflictInfo !== newReserve.conflictInfo ||
            oldReserve.plannedTunerIndex !== newReserve.plannedTunerIndex
        ) {
            return true;
        }

        return (
            oldReserve.ruleId !== null &&
            newReserve.ruleId !== null &&
            (oldReserve.ruleUpdateCnt !== newReserve.ruleUpdateCnt ||
                oldReserve.isSkip !== newReserve.isSkip ||
                oldReserve.isConflict !== newReserve.isConflict ||
                oldReserve.isOverlap !== newReserve.isOverlap)
        );
    }

    /**
     * 全ての予約情報の更新
     * @param isFirstUpdate: boolean 初回更新か
     */
    public async updateAll(isFirstUpdate: boolean = false): Promise<void> {
        this.log.system.info('all reservation update start');

        const isSuppressLog = this.config.isSuppressReservesUpdateAllLog;

        // 手動予約 (program id) の id を取得
        const manualIds = await this.reserveDB.getManualIds({ hasTimeReserve: false }).catch(err => {
            this.log.system.error('get manual reservation ids error');
            throw err;
        });

        // ルール予約によってイベントリレーで予約された予約の id を取得
        const ruleEventRelayIds = await this.reserveDB.getRuleEventRelayIds().catch(err => {
            this.log.system.error('get rule event relay ids error');
            throw err;
        });

        // ルールの id を取得
        const ruleIds = await this.ruleDB.getIds().catch(err => {
            this.log.system.error('get rule ids error');
            throw err;
        });

        // 手動予約更新
        for (const manualId of manualIds) {
            await this.update(manualId, isSuppressLog).catch(err => {
                this.log.system.error(err);
            });
            await Util.sleep(10);
        }

        // ルール予約によってイベントリレーで予約された予約の更新
        for (const manualId of ruleEventRelayIds) {
            await this.update(manualId, isSuppressLog).catch(err => {
                this.log.system.error(err);
            });
            await Util.sleep(10);
        }

        // ルール予約更新。検索結果はこの updateAll の間だけ共有する。
        const ruleProgramCache = new Map<apid.RuleId, Promise<ProgramWithOverlap[]>>();
        const processedRuleIds = new Set<apid.RuleId>();
        const changedSourcesByProgram = new Map<apid.ProgramId, Set<apid.RuleId>>();
        for (const ruleId of ruleIds) {
            await this.updateRule(ruleId, isSuppressLog, isFirstUpdate, true, ruleProgramCache, changedSourcesByProgram)
                .then(() => {
                    processedRuleIds.add(ruleId);
                })
                .catch(err => {
                    this.log.system.error(err);
                });
            await Util.sleep(10);
        }

        const changedProgramIds = [...changedSourcesByProgram.keys()];
        if (changedProgramIds.length !== 0) {
            const reserves = await this.reserveDB.findProgramIds(changedProgramIds);
            const affectedRuleIds = new Set(
                reserves
                    .filter(reserve => reserve.ruleId !== null && processedRuleIds.has(reserve.ruleId))
                    .filter(
                        reserve =>
                            changedSourcesByProgram
                                .get(reserve.programId as apid.ProgramId)
                                ?.has(reserve.ruleId as apid.RuleId) !== true,
                    )
                    .map(reserve => reserve.ruleId as apid.RuleId),
            );
            for (const ruleId of affectedRuleIds) {
                await this.updateRule(ruleId, isSuppressLog, false, true, ruleProgramCache).catch(err => {
                    this.log.system.error(err);
                });
                await Util.sleep(10);
            }
        }

        this.log.system.info('all reservation update finish');
    }

    /**
     * EIT[p/f] (現在放送中 / 直後に始まる番組) の更新を予約へ即時反映する。
     *
     * 予約の再スケジュールは通常 epgUpdateIntervalTime 周期の updateAll でしか行われないため、
     * 前番組の延長・短縮で開始時刻が変わっても最大でその間隔だけ反映が遅れ、録画開始に間に合わないことがある。
     * ここでは対象の放送局の直近の予約だけを更新するので、10 秒周期で呼ばれても負荷は小さい
     * @param channelIds: apid.ChannelId[] EIT[p/f] の更新があった放送局
     */
    public async updateOnAirReserves(channelIds: apid.ChannelId[]): Promise<void> {
        if (channelIds.length === 0) {
            return;
        }

        const targetChannelIds = new Set(channelIds);
        const now = new Date().getTime();

        // 録画中 / 直後に始まる予約を拾う (EIT[p/f] の following 相当より少し広く取る)
        const reserves = await this.reserveDB
            .findTimeRanges({
                times: [
                    {
                        startAt: now,
                        endAt:
                            now + resolveReservationRuntimeConfig(this.configuration.getConfig()).onAirReserveWindowMs,
                    },
                ],
                hasSkip: false,
                hasConflict: true,
                hasOverlap: false,
            })
            .catch(err => {
                this.log.system.error('get on air reserves error');
                this.log.system.error(err);

                return [] as Reserve[];
            });

        for (const reserve of reserves) {
            // 時刻指定予約は番組情報を持たないため追従の対象外
            if (reserve.programId === null || targetChannelIds.has(reserve.channelId) === false) {
                continue;
            }

            // 変更が無ければ update() 内で早期 return されるためログは抑制する
            await this.update(reserve.id, true).catch(err => {
                this.log.system.error(`update on air reservation error: ${reserve.id}`);
                this.log.system.error(err);
            });
        }
    }

    /**
     * EPG 更新で変更のあった番組の予約を追従させる。
     *
     * `updateOnAirReserves()` は「現在時刻〜15 分先」の窓に入る予約しか見ないため、
     * 数時間先の番組が延長・繰り上げ・消滅しても反映は `epgUpdateIntervalTime` 周期の
     * `updateAll()` 待ちになる。ここでは **変更のあった番組 id に一致する予約だけ** を
     * 引いて更新するので、放送時刻に関わらず即座に追従できる。
     * 対象が無ければ DB を 1 回引くだけで終わる
     * @param programIds: apid.ProgramId[] 変更・削除のあった番組 id
     */
    public async updateReservesByProgramIds(programIds: apid.ProgramId[]): Promise<void> {
        if (programIds.length === 0) {
            return;
        }

        const reserves = await this.reserveDB.findProgramIds(programIds).catch(err => {
            this.log.system.error('get reserves by program ids error');
            this.log.system.error(err);

            return [] as Reserve[];
        });

        for (const reserve of reserves) {
            // 除外済みの予約は対象外 (番組が変わっても除外のままでよい)
            if (reserve.isSkip === true) {
                continue;
            }

            // 変更が無ければ update() 内で早期 return されるためログは抑制する
            await this.update(reserve.id, true).catch(err => {
                this.log.system.error(`update reservation by program id error: ${reserve.id}`);
                this.log.system.error(err);
            });
        }
    }

    /** 指定予約と時刻が重なる予約の Planner 割当を再計算する */
    public async recalculatePlanForReserve(reserveId: apid.ReserveId): Promise<void> {
        const exeId = await this.executeManagementModel.getExecution(ReservationManageModel.UPDATE_RESERVE_PRIORITY);
        try {
            const reserve = await this.reserveDB.findId(reserveId);
            if (reserve === null) return;
            const diff = await this.createDiff(
                {
                    times: [{ startAt: reserve.startAt, endAt: reserve.endAt }],
                    hasSkip: false,
                    hasConflict: true,
                    hasOverlap: false,
                    excludeReserveId: reserveId,
                },
                [reserve],
                [reserve],
                true,
            );
            this.reserveEvent.emitUpdated(diff);
        } finally {
            this.executeManagementModel.unLockExecution(exeId);
        }
    }

    /**
     * 予約キャンセル
     * 手動予約の場合は削除
     * ルール予約の場合は除外
     * @param reserveId 予約 ID
     */
    public async cancel(reserveId: apid.ReserveId): Promise<void> {
        // 実行権取得
        const exeId = await this.executeManagementModel.getExecution(ReservationManageModel.CANCEL_RESERVE_PRIORITY);
        const finalize = () => {
            this.executeManagementModel.unLockExecution(exeId);
        };

        this.log.system.info(`cancel reservation: ${reserveId}`);

        // reserveId が存在するかチェック
        const cancelReserve = await this.reserveDB.findId(reserveId).catch(err => {
            finalize();
            this.log.system.error(`get reservation error: ${reserveId}`);
            throw err;
        });

        if (cancelReserve === null) {
            finalize();
            this.log.system.error(`reservation is not found: ${reserveId}`);
            throw new Error('ReservationIsNotFound');
        }

        const oldReserves: Reserve[] = [Object.assign({}, cancelReserve)];

        // 比較のために新しい予約情報を生成
        const newReserves: Reserve[] = [];
        if (cancelReserve.ruleId !== null && cancelReserve.isEventRelay === false) {
            // ルール予約の場合
            if (cancelReserve.isOverlap === true) {
                // overlap
                cancelReserve.isIgnoreOverlap = false;
                cancelReserve.isOverlap = true;
            } else {
                // skip
                cancelReserve.isSkip = true;
            }
            // skip or overlap している場合は競合しない
            cancelReserve.isConflict = false;

            // 新しい予約情報に追加
            newReserves.push(cancelReserve);
        }

        // 新旧の予約での差分を生成
        const diff = await this.createDiff(
            {
                times: [
                    {
                        startAt: cancelReserve.startAt,
                        endAt: cancelReserve.endAt,
                    },
                ],
                hasSkip: false,
                hasConflict: true,
                hasOverlap: false,
                excludeReserveId: reserveId,
            },
            newReserves,
            oldReserves,
            false,
        ).catch(err => {
            finalize();
            throw err;
        });

        finalize();

        this.log.system.info(`successful cancel reservation: ${reserveId}`);

        // イベント発行
        this.reserveEvent.emitUpdated(diff);
    }

    /**
     * skip の解除
     * @param reserveId: reserve id
     */
    public async removeSkip(reserveId: apid.ReserveId): Promise<void> {
        // 実行権取得
        const exeId = await this.executeManagementModel.getExecution(
            ReservationManageModel.REMOVE_SKIP_RESERVE_PRIORITY,
        );
        const finalize = () => {
            this.executeManagementModel.unLockExecution(exeId);
        };

        this.log.system.info(`remove skip reservation: ${reserveId}`);

        // reserveId が存在するかチェック
        const oldReserve = await this.reserveDB.findId(reserveId).catch(err => {
            finalize();
            this.log.system.error(`get reservation error: ${reserveId}`);
            throw err;
        });
        if (oldReserve === null) {
            finalize();
            this.log.system.error(`reservation is not found: ${reserveId}`);
            throw new Error('ReservationIsNotFound');
        }

        // ルール予約かチェック
        if (oldReserve.ruleId === null || oldReserve.isEventRelay === true) {
            finalize();
            this.log.system.warn(`reservation is not rule reservation: ${reserveId}`);

            return;
        }

        // skip が有効化チェック
        if (oldReserve.isSkip !== true) {
            finalize();
            this.log.system.warn(`reservation is not skiped: ${reserveId}`);

            return;
        }

        // skip を解除した予約を作成
        const newReserves: Reserve = Object.assign({}, oldReserve);
        newReserves.isSkip = false;

        const diff = await this.createDiff(
            {
                times: [
                    {
                        startAt: oldReserve.startAt,
                        endAt: oldReserve.endAt,
                    },
                ],
                hasSkip: false,
                hasConflict: true,
                hasOverlap: false,
                excludeReserveId: reserveId,
            },
            [newReserves],
            [oldReserve],
            false,
        ).catch(err => {
            finalize();
            throw err;
        });

        finalize();

        this.log.system.info(`successful remove skip reservation: ${reserveId}`);

        // イベント発行
        this.reserveEvent.emitUpdated(diff);
    }

    /**
     * overlap の解除
     * @param reserveId: reserve id
     * @return Promise<void>
     */
    public async removeOverlap(reserveId: apid.ReserveId): Promise<void> {
        // 実行権取得
        const exeId = await this.executeManagementModel.getExecution(
            ReservationManageModel.REMOVE_OVERLAP_RESERVE_PRIORITY,
        );
        const finalize = () => {
            this.executeManagementModel.unLockExecution(exeId);
        };

        this.log.system.info(`remove overlap reservation: ${reserveId}`);

        // reserveId が存在するかチェック
        const oldReserve = await this.reserveDB.findId(reserveId).catch(err => {
            finalize();
            this.log.system.error(`get reservation error: ${reserveId}`);
            throw err;
        });
        if (oldReserve === null) {
            finalize();
            this.log.system.error(`reservation is not found: ${reserveId}`);
            throw new Error('ReservationIsNotFound');
        }

        // ルール予約かチェック
        if (oldReserve.ruleId === null || oldReserve.isEventRelay === true) {
            finalize();
            this.log.system.warn(`reservation is not rule reservation: ${reserveId}`);

            return;
        }

        // overlap が解除されていないかチェック
        if (oldReserve.isIgnoreOverlap === true && oldReserve.isOverlap === false) {
            finalize();
            this.log.system.warn(`reservation is removed overlap: ${reserveId}`);

            return;
        }

        // overlap を解除した予約を作成
        const newReserves: Reserve = Object.assign({}, oldReserve);
        newReserves.isIgnoreOverlap = true;
        newReserves.isOverlap = false;

        const diff = await this.createDiff(
            {
                times: [
                    {
                        startAt: oldReserve.startAt,
                        endAt: oldReserve.endAt,
                    },
                ],
                hasSkip: false,
                hasConflict: true,
                hasOverlap: false,
                excludeReserveId: reserveId,
            },
            [newReserves],
            [oldReserve],
            false,
        ).catch(err => {
            finalize();
            throw err;
        });

        try {
            // 元予約の変更を先に通知し、関連ルールの最終差分で古いタイマーを上書きしない。
            this.reserveEvent.emitUpdated(diff);
            if (oldReserve.programId !== null) {
                await this.updateRelatedRulesWithExecution(
                    oldReserve.ruleId,
                    [oldReserve.programId],
                    false,
                    new Map(),
                ).catch(err => {
                    this.log.system.error('related rule update after removing overlap failed');
                    this.log.system.error(err);
                });
            }
        } finally {
            finalize();
        }

        this.log.system.info(`successful remove overlap reservation: ${reserveId}`);
    }

    /**
     * 手動予約の編集
     * allowEndLack, saveOption, encodeOption を更新する
     * @param reserveId: reserve id
     * @param option: apid.EditManualReserveOption
     */
    public async edit(reserveId: apid.ReserveId, option: apid.EditManualReserveOption): Promise<void> {
        // 実行権取得
        const exeId = await this.executeManagementModel.getExecution(ReservationManageModel.EDIT_RESERVE_PRIORITY);
        const finalize = () => {
            this.executeManagementModel.unLockExecution(exeId);
        };

        try {
            await this.editWithExecution(reserveId, option);
        } finally {
            finalize();
        }
    }

    private async editWithExecution(reserveId: apid.ReserveId, option: apid.EditManualReserveOption): Promise<void> {
        this.log.system.info(`edit reservation: ${reserveId}`);

        // オプションチェック
        if (this.checkManualReserveOption(option, true) === false) {
            this.log.system.error('edit reservation option error');
            throw new Error('ReservationEditError');
        }

        // reserveId が存在するかチェック
        const newReserve = await this.reserveDB.findId(reserveId).catch(err => {
            this.log.system.error(`get reservation error: ${reserveId}`);
            throw err;
        });
        if (newReserve === null) {
            this.log.system.error(`reservation is not found: ${reserveId}`);
            throw new Error('ReservationIsNotFound');
        }

        // option から必要な情報をセットする
        newReserve.priority = option.priority ?? newReserve.priority;
        newReserve.startMarginSec = option.startMarginSec ?? null;
        newReserve.endMarginSec = option.endMarginSec ?? null;
        newReserve.finishCommandName = option.finishCommandName ?? null;
        newReserve.conflictPolicy = option.conflictPolicy ?? (option.allowEndLack ? 'ALLOW_END_LACK' : 'STRICT');
        newReserve.allowEndLack = newReserve.conflictPolicy === 'ALLOW_END_LACK';
        if (typeof option.tags !== 'undefined') {
            newReserve.tags = JSON.stringify(option.tags);
        }
        this.setSaveOptionToReserve(newReserve, option.saveOption);
        this.setEncodeOptionToReserve(newReserve, option.encodeOption);

        // 更新
        await this.reserveDB.updateOnce(newReserve).catch(err => {
            this.log.system.error(`update reservation error: ${reserveId}`);
            throw err;
        });

        await this.replanConnectedReservations(newReserve);

        this.log.system.info(`successful edit reservation: ${reserveId}`);

        // イベント発行
        this.reserveEvent.emitUpdated({
            update: [newReserve],
            isSuppressLog: false,
        });
    }

    /**
     * 現在時刻より古い予約を削除する
     */
    public async cleanup(): Promise<void> {
        // 実行権取得
        const exeId = await this.executeManagementModel.getExecution(ReservationManageModel.EDIT_RESERVE_PRIORITY);
        const finalize = () => {
            this.executeManagementModel.unLockExecution(exeId);
        };

        this.log.system.info('start reserves cleanup');

        // 古い予約を取得する
        const deleteReserves = await this.reserveDB.findOldTime(new Date().getTime()).catch(err => {
            finalize();
            this.log.system.error('get delete old reservation error');
            throw err;
        });

        // 削除
        await this.reserveDB
            .updateMany({
                delete: deleteReserves,
                isSuppressLog: false,
            })
            .catch(err => {
                finalize();
                this.log.system.error('delete old reservation error');
                throw err;
            });

        // 完了したのでロック解除
        finalize();

        this.log.system.info('finish reserves cleanup');

        // イベント発行
        this.reserveEvent.emitUpdated({
            delete: deleteReserves,
            isSuppressLog: false,
        });
    }

    /**
     * 予約情報を生成する
     * 平面走査法のような事をしている
     * @param matches 予約したい番組情報
     * @return Reserve[] 予約情報
     */
    private async createReserves(matches: Reserve[]): Promise<Reserve[]> {
        // 同じ番組の通常ルール予約は従来どおり一件に統合するが、解除済み予約を優先して残す。
        // 解除済み予約を消すと、次回のルール更新で重複判定が復活してしまう。
        const ignoredOverlapKeys = new Set(
            matches
                .filter(
                    reserve =>
                        reserve.ruleId !== null && reserve.isIgnoreOverlap === true && reserve.isOverlap === false,
                )
                .map(reserve => this.getRuleProgramIdKeyWithoutConflict(reserve))
                .filter(key => key !== null),
        );
        if (ignoredOverlapKeys.size !== 0) {
            matches = matches.filter(reserve => {
                const key = this.getRuleProgramIdKeyWithoutConflict(reserve);
                return reserve.isIgnoreOverlap === true || key === null || ignoredOverlapKeys.has(key) === false;
            });
        }
        if (this.configuration.getConfig().reservation?.scheduler !== 'legacy') {
            const planned = await this.createPlannerReserves(matches);
            return planned;
        }

        const legacy = this.createLegacyReserves(matches);
        const planner = await this.createPlannerReserves(matches);
        const legacyById = new Map(
            legacy.filter(reserve => reserve.id !== undefined).map(reserve => [reserve.id, reserve]),
        );
        const currentReserveIds = new Set(
            planner.filter(reserve => reserve.id !== undefined).map(reserve => reserve.id),
        );
        for (const reserveId of this.plannerDifferenceLogs.keys()) {
            if (currentReserveIds.has(reserveId) === false) this.plannerDifferenceLogs.delete(reserveId);
        }
        for (const reserve of planner) {
            // 並走ログは DB id で追跡する。未保存予約は id 衝突による誤比較を避け、保存後に比較する。
            if (reserve.id === undefined) continue;
            const old = legacyById.get(reserve.id);
            if (old !== undefined) {
                const difference = JSON.stringify({
                    legacy: { isConflict: old.isConflict, conflictInfo: old.conflictInfo ?? null },
                    planner: { isConflict: reserve.isConflict, conflictInfo: reserve.conflictInfo ?? null },
                });
                const normalized = (value: unknown): string => JSON.stringify(value);
                const legacyDifference = normalized({
                    isConflict: old.isConflict,
                    conflictInfo: old.conflictInfo ?? null,
                });
                const plannerDifference = normalized({
                    isConflict: reserve.isConflict,
                    conflictInfo: reserve.conflictInfo ?? null,
                });
                if (legacyDifference === plannerDifference) continue;
                if (this.plannerDifferenceLogs.get(reserve.id) === difference) continue;
                this.plannerDifferenceLogs.set(reserve.id, difference);
                this.log.system.info({
                    message: 'reservation scheduler difference',
                    reserveId: reserve.id,
                    legacy: { isConflict: old.isConflict, plannedTunerIndex: old.plannedTunerIndex ?? null },
                    planner: {
                        isConflict: reserve.isConflict,
                        plannedTunerIndex: reserve.plannedTunerIndex,
                        conflictInfo: reserve.conflictInfo,
                    },
                    reasons: this.plannerReasons.get(reserve.id) ?? [],
                });
            }
        }
        return legacy;
    }

    private async createPlannerReserves(matches: Reserve[]): Promise<Reserve[]> {
        const config = this.configuration.getConfig();
        const timing = resolveRecordingTimingConfig(
            config.recording,
            config.timeSpecifiedStartMargin,
            config.timeSpecifiedEndMargin,
        );
        // legacy と同じ優先順・キーで重複を除外してから計画する。
        const programKeys = new Set<string>();
        const runtimeConfig = resolveReservationRuntimeConfig(config);
        const priorities = [...matches]
            .sort((a, b) => this.sortReserve(a, b, runtimeConfig.samePriorityOrder))
            .filter(reserve => {
                const key = this.getRuleProgramIdKey(reserve);
                if (key === null) return true;
                if (programKeys.has(key)) return false;
                programKeys.add(key);
                return true;
            });
        // 未保存予約の id は DB 差分で insert/update の判定に使うため変更しない。
        // 計画内だけのキーを採番し、既存 id (負数を含む) との衝突も避ける。
        const usedIds = new Set(matches.filter(reserve => reserve.id !== undefined).map(reserve => reserve.id));
        const plannerIds = new Map<Reserve, number>();
        let temporaryId = -1;
        for (const reserve of priorities) {
            while (usedIds.has(temporaryId)) temporaryId--;
            plannerIds.set(reserve, reserve.id ?? temporaryId--);
        }
        const plannerId = (reserve: Reserve): number => plannerIds.get(reserve)!;
        const rank = new Map(priorities.map((reserve, index) => [plannerId(reserve), index]));
        const nextProgramStarts = new Map<number, number | undefined>();
        const undefinedByChannel = new Map<number, Reserve[]>();
        for (const reserve of priorities) {
            if (reserve.isTimeUndefined !== true || reserve.programId === null) continue;
            const group = undefinedByChannel.get(reserve.channelId) ?? [];
            group.push(reserve);
            undefinedByChannel.set(reserve.channelId, group);
        }
        await Promise.all(
            [...undefinedByChannel.entries()].map(async ([channelId, reserves]) => {
                const following = await this.programDB.findSchedule({
                    channelId,
                    startAt: Math.min(...reserves.map(reserve => reserve.startAt + 1)),
                    endAt: Math.max(...reserves.map(reserve => reserve.endAt)),
                    isHalfWidth: false,
                });
                for (const reserve of reserves) {
                    const next = following
                        // 外部番組の時刻は放送波で確認できないため、録画の終了予定に使わない
                        .filter(program => program.source !== 'gguide' && program.startAt > reserve.startAt)
                        .sort((a, b) => a.startAt - b.startAt)[0];
                    nextProgramStarts.set(plannerId(reserve), next?.startAt);
                }
            }),
        );
        const plannerEndAt = new Map<number, number>();
        for (const reserve of priorities) {
            if (reserve.isTimeUndefined !== true) continue;
            const baseEndAt = resolveProgramEndTimes(
                reserve.startAt,
                1,
                nextProgramStarts.get(plannerId(reserve)),
            ).plannedEndAt;
            plannerEndAt.set(
                plannerId(reserve),
                Math.min(Math.max(baseEndAt, reserve.plannedEndAt ?? baseEndAt), reserve.endAt),
            );
        }
        const plannerSpan = telemetry.startPlanner();
        const plans = planSchedule({
            reservations: priorities.map(reserve => ({
                id: plannerId(reserve),
                startAt: reserve.startAt,
                endAt: plannerEndAt.get(plannerId(reserve)) ?? reserve.endAt,
                startMarginSec: reserve.startMarginSec,
                endMarginSec: reserve.endMarginSec,
                channel: reserve.channel,
                channelType: reserve.channelType,
                allowEndLack: reserve.allowEndLack,
                conflictPolicy: reserve.conflictPolicy as import('./planner/SchedulePlanner').ConflictPolicy,
                isSkip: reserve.isSkip,
                isOverlap: reserve.isOverlap,
                priority: (5 - reserve.priority) * 100000 + (rank.get(plannerId(reserve)) ?? plannerId(reserve)),
            })),
            tuners: this.tuners.map(tuner => ({ index: tuner.getIndex(), types: tuner.getTypes() })),
            timing,
            allowedTailLossMs: runtimeConfig.tunerHandoffMaxTailLossMs,
            allowedHeadLossMs: runtimeConfig.allowedHeadLossMs,
            previousPlan: priorities.map(reserve => ({
                reserveId: plannerId(reserve),
                tunerIndex: reserve.plannedTunerIndex,
                conflict: null,
                lossInfo: null,
                lostMs: 0,
                reasons: [],
            })),
            sessions: this.recordingStreamCreator
                ?.getActiveTunerAssignments()
                .map(session => ({ ...session, started: true })),
        });
        plannerSpan.conflicts(plans.filter(plan => plan.conflict !== null).length);
        plannerSpan.end();
        const realIds = new Map(priorities.map(reserve => [plannerId(reserve), reserve.id]));
        this.plannerReasons = new Map(
            plans
                .filter(plan => realIds.get(plan.reserveId) !== undefined)
                .map(plan => [realIds.get(plan.reserveId)!, plan.reasons]),
        );
        const byId = new Map(plans.map(plan => [plan.reserveId, plan]));
        return priorities
            .map(reserve => {
                const plan = byId.get(plannerId(reserve));
                if (plan === undefined) return Object.assign({}, reserve);
                const conflict = plan.conflict ?? plan.lossInfo;
                // conflictInfo は永続化・API 公開されるため、DB id のない相手は参照から除外する。
                // 型と affectedMs は保持し、一時キーを予約 id と誤認させない。
                const conflictInfo =
                    conflict === null
                        ? null
                        : JSON.stringify({
                              ...conflict,
                              conflictingReserveIds: conflict.conflictingReserveIds
                                  .map(id => realIds.get(id))
                                  .filter((id): id is number => id !== undefined),
                          });
                return Object.assign({}, reserve, {
                    isConflict: plan.conflict !== null && plan.conflict.type !== 'MARGIN_OVERLAP',
                    plannedTunerIndex: plan.tunerIndex,
                    conflictInfo,
                });
            })
            .sort((a, b) => a.startAt - b.startAt);
    }

    private createLegacyReserves(matches: Reserve[]): Reserve[] {
        // 重複チェックのために programId でソート
        const order = resolveReservationRuntimeConfig(this.configuration.getConfig()).samePriorityOrder;
        matches.sort((a, b) => this.sortReserve(a, b, order));

        const list: {
            time: apid.UnixtimeMS;
            isStart: boolean;
            idx: number; // matches index
        }[] = [];

        // 重複チェック用 index
        const programIdIndex: { [key: string]: boolean } = {};

        // list を生成
        for (let i = 0; i < matches.length; i++) {
            // programId 予約における重複を検知するためのキーを生成する
            const matchProgramIdKey = this.getRuleProgramIdKey(matches[i]);

            if (matchProgramIdKey !== null) {
                // programId がすでに存在する場合は list に追加しない
                if (typeof programIdIndex[matchProgramIdKey] === 'undefined') {
                    programIdIndex[matchProgramIdKey] = true;
                } else {
                    continue;
                }
            }

            list.push({
                time: matches[i].startAt,
                isStart: true,
                idx: i,
            });
            list.push({
                time: matches[i].endAt,
                isStart: false,
                idx: i,
            });
        }

        // list を ソート
        list.sort((a, b) => {
            const time = a.time - b.time;

            if (time !== 0) {
                return time;
            } else if (a.isStart && !b.isStart) {
                return 1;
            } else if (!a.isStart && b.isStart) {
                return -1;
            } else {
                return a.idx - b.idx;
            }
        });

        // 予約情報が格納可能かチェックする
        const conflictResults: { [key: number]: boolean } = {}; // 重複の評価結果の格納先
        const reserves: { reserve: Reserve; idx: number }[] = []; // 時間帯が重複する番組情報の格納先
        for (const l of list) {
            if (matches[l.idx].isSkip) {
                continue;
            }

            if (l.isStart) {
                // add
                reserves.push({ reserve: matches[l.idx], idx: l.idx });
            } else {
                // remove
                const index = reserves.findIndex(r => {
                    return r.idx === l.idx;
                });
                reserves.splice(index, 1);
            }

            // sort reserves
            reserves.sort((a, b) => {
                return this.sortReserve(a.reserve, b.reserve, order);
            });

            this.log.system.debug('--------------------');
            for (const r of reserves) {
                this.log.system.debug(<any>{
                    name: r.reserve.name,
                    ruleId: r.reserve.ruleId,
                });
            }

            // tuner clear
            for (let i = 0; i < this.tuners.length; i++) {
                this.tuners[i].clear();
            }

            // 重複の評価
            for (const reserve of reserves) {
                if (matches[reserve.idx].isSkip || matches[reserve.idx].isOverlap) {
                    continue;
                }

                let isConflict = true;
                for (let i = 0; i < this.tuners.length; i++) {
                    if (this.tuners[i].add(matches[reserve.idx])) {
                        isConflict = false;
                        break;
                    }
                }

                // 重複したか？
                if (isConflict) {
                    conflictResults[reserve.idx] = true;
                }
            }
        }

        // list から重複を除外した予約情報を生成
        const newReserves: Reserve[] = [];
        for (const l of list) {
            if (l.isStart) {
                // matches の破損防止のために予約情報のコピーする
                const newReserve: Reserve = Object.assign({}, matches[l.idx]);
                // 重複の評価結果の反映
                newReserve.isConflict = conflictResults[l.idx] === true;
                newReserve.conflictInfo = null;
                newReserve.plannedTunerIndex = null;
                // 予約情報 の格納
                newReserves.push(newReserve);
            }
        }

        return newReserves.sort((a, b) => {
            return a.startAt - b.startAt;
        });
    }

    /**
     * Reserve のソート用関数
     * 時刻指定予約 > 手動予約 > ルール予約
     * manualId が小さい > manualId が大きい > ruleId が小さい > ruleId が大きい の順で判定する
     * @param a: Reserve
     * @param b: Reserve
     * @return number
     */
    private sortReserve(a: Reserve, b: Reserve, order: 'earlier' | 'later' = 'earlier'): number {
        const direction = order === 'later' ? -1 : 1;
        if (a.priority !== b.priority) return b.priority - a.priority;
        const aIsManual = a.ruleId === null;
        const bIsManual = b.ruleId === null;

        if (aIsManual && bIsManual) {
            if (a.isTimeSpecified === b.isTimeSpecified) {
                return direction * (a.updateTime - b.updateTime);
            } else {
                return a.isTimeSpecified && !b.isTimeSpecified ? -1 : 1;
            }
        }
        if (aIsManual && !bIsManual) {
            return -1; // // 手動予約を優先
        }
        if (!aIsManual && bIsManual) {
            return 1; // // 手動予約を優先
        }
        if (!aIsManual && !bIsManual && a.ruleId !== null && b.ruleId !== null) {
            return direction * (a.ruleId - b.ruleId);
        }

        return 0;
    }

    /**
     * 予約の ProgramId の重複検知するための key を生成する
     * @param re: reserve
     * @returns string | null programId 予約でない場合は null を返す
     */
    private getRuleProgramIdKey(re: Reserve): string | null {
        // programId 予約ではない
        if (re.programId === null) {
            return null;
        }

        // 非ルール予約であれば ProgramId を返し、そうでなければ ProgramId に競合、重複、スキップ情報を追加して返す
        return re.ruleId === null
            ? re.programId.toString(10)
            : `${re.programId.toString(10)}-${re.isConflict}-${re.isOverlap}-${re.isSkip}`;
    }

    private getRuleProgramIdKeyWithoutConflict(re: Reserve): string | null {
        if (re.programId === null) return null;
        return re.ruleId === null
            ? re.programId.toString(10)
            : `${re.programId.toString(10)}-${re.isOverlap}-${re.isSkip}`;
    }
}

namespace ReservationManageModel {
    export const ADD_RESERVE_PRIORITY = 1;
    export const UPDATE_RESERVE_PRIORITY = 1;
    export const RULE_UPDATE_RESERVE_PRIORITY = 1;
    export const CANCEL_RESERVE_PRIORITY = 2;
    export const REMOVE_SKIP_RESERVE_PRIORITY = 2;
    export const REMOVE_OVERLAP_RESERVE_PRIORITY = 2;
    export const EDIT_RESERVE_PRIORITY = 2;
}

export default ReservationManageModel;
