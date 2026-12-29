import { onBeforeKillChildren } from '../../util/ChildProcessRegistry';
import IDlnaSyncModel from '../dlna/sync/IDlnaSyncModel';
import IDlnaDtcpPlaybackModel, { DlnaDtcpPlaybackStartOption } from '../dlna/playback/IDlnaDtcpPlaybackModel';
import ITransferJobManageModel from '../transfer/ITransferJobManageModel';
import { TransferProgressEvent } from '../transfer/TransferTypes';
import { ChildProcess } from 'child_process';
import { recordingFileReferences } from '../operator/storage/RecordingFileReferences';
import IVideoFileDB from '../db/IVideoFileDB';
import ILoggerModel from '../ILoggerModel';
import { inject, injectable } from 'inversify';
import * as apid from '../../../api';
import IAppSettingChangeEvent from '../event/IAppSettingChangeEvent';
import IOperatorEncodeEvent, { OperatorFinishEncodeInfo } from '../event/IOperatorEncodeEvent';
import IImportJobManageModel, { ImportJobId } from '../operator/recorded/IImportJobManageModel';
import IImportWatchManageModel from '../operator/recorded/IImportWatchManageModel';
import IRecordedManageModel, {
    AddVideoFileOption,
    ImportedExternalRecordedFileOption,
    UploadedVideoFileOption,
} from '../operator/recorded/IRecordedManageModel';
import IRecordedTagManadeModel from '../operator/recordedTag/IRecordedTagManadeModel';
import IRecordingManageModel from '../operator/recording/IRecordingManageModel';
import IReservationManageModel from '../operator/reservation/IReservationManageModel';
import IRuleManageModel from '../operator/rule/IRuleManageModel';
import ISeriesBackfillManageModel, { SeriesBackfillOption } from '../operator/series/ISeriesBackfillManageModel';
import ISeriesCommentRepairModel from '../series/ISeriesCommentRepairModel';
import ISeriesRepairManageModel, { SeriesRepairOption } from '../operator/series/ISeriesRepairManageModel';
import ISeriesQualityInspectionManageModel, {
    SeriesQualityInspectionOption,
} from '../operator/series/ISeriesQualityInspectionManageModel';
import IThumbnailManageModel from '../operator/thumbnail/IThumbnailManageModel';
import ICmDetectionManageModel from '../operator/cmDetection/ICmDetectionManageModel';
import IUpdateManageModel from '../update/IUpdateManageModel';
import container from '../ModelContainer';
import IProgramReminderManageModel from '../operator/reminder/IProgramReminderManageModel';
import IIPCServer from './IIPCServer';
import {
    AppSettingFunctions,
    OperatorEncodeEventFunctions,
    ModelName,
    NotifyClientMessage,
    NotifyOnAirProgramMessage,
    NotifyProgramUpdatedMessage,
    RecordedFunctions,
    RecordedTagFunctions,
    RecordingFunctions,
    PowerActivityMessage,
    ReplayMessage,
    ReserveationFunctions,
    RuleFuntions,
    SendMessage,
    SeriesFunctions,
    ThumbnailFunctions,
    CmDetectionFunctions,
    UpdateFunctions,
    HeavyAnalysisFunctions,
} from './IPCMessageDefine';
import { EitOnAirRecord } from '../api/schedule/EitOnAirResolver';
import IEitPresentStore from '../service/stream/util/IEitPresentStore';
import IBackendHealthMonitor from '../backend/IBackendHealthMonitor';
import HeavyAnalysisManageModel from '../recorded/analysis/HeavyAnalysisManageModel';

interface IFunctionIndex {
    [functionName: string]: (msg: SendMessage) => Promise<any>;
}

const releaseServiceReferences = (): void => recordingFileReferences.releaseServiceOwners();

@injectable()
export default class IPCServer implements IIPCServer {
    private powerActivity: PowerActivityMessage['value'] = {
        encodeRunningCount: 0,
        encodeWaitingCount: 0,
        liveStreamCount: 0,
        recordedStreamCount: 0,
        updatedAt: 0,
    };
    private reservationManage: IReservationManageModel;
    private recordedManage: IRecordedManageModel;
    private importJobManage: IImportJobManageModel;
    private importWatchManage: IImportWatchManageModel;
    private recordedTagManage: IRecordedTagManadeModel;
    private recordingManage: IRecordingManageModel;
    private ruleManage: IRuleManageModel;
    private thumbnailManage: IThumbnailManageModel;
    private cmDetectionManage: ICmDetectionManageModel;
    private encodeEvent: IOperatorEncodeEvent;
    private seriesBackfillManage: ISeriesBackfillManageModel;
    private seriesCommentRepair: ISeriesCommentRepairModel;
    private seriesRepairManage: ISeriesRepairManageModel;
    private seriesQualityInspectionManage: ISeriesQualityInspectionManageModel;
    private heavyAnalysisManage: HeavyAnalysisManageModel;
    private appSettingChangeEvent: IAppSettingChangeEvent;
    private updateManage: IUpdateManageModel;
    private eitPresentStore: IEitPresentStore;
    private child: ChildProcess | null = null;
    private encodeAdmission: 'starting' | 'ready' | 'held' = 'starting';
    private functions: {
        [modelName: string]: IFunctionIndex;
    } = {};

    constructor(
        @inject('IReservationManageModel')
        reservationManage: IReservationManageModel,
        @inject('IRecordedManageModel') recordedManage: IRecordedManageModel,
        @inject('IImportJobManageModel') importJobManage: IImportJobManageModel,
        @inject('IRecordedTagManadeModel') recordedTagManage: IRecordedTagManadeModel,
        @inject('IRecordingManageModel') recordingManage: IRecordingManageModel,
        @inject('IRuleManageModel') ruleManage: IRuleManageModel,
        @inject('IThumbnailManageModel') thumbnailManage: IThumbnailManageModel,
        @inject('IOperatorEncodeEvent') encodeEvent: IOperatorEncodeEvent,
        @inject('ISeriesBackfillManageModel') seriesBackfillManage: ISeriesBackfillManageModel,
        @inject('IAppSettingChangeEvent') appSettingChangeEvent: IAppSettingChangeEvent,
        @inject('IUpdateManageModel') updateManage: IUpdateManageModel,
        @inject('IEitPresentStore') eitPresentStore: IEitPresentStore,
        @inject('ICmDetectionManageModel') cmDetectionManage: ICmDetectionManageModel,
        @inject('ISeriesCommentRepairModel') seriesCommentRepair: ISeriesCommentRepairModel,
        @inject('ISeriesRepairManageModel') seriesRepairManage: ISeriesRepairManageModel,
        @inject('ISeriesQualityInspectionManageModel')
        seriesQualityInspectionManage: ISeriesQualityInspectionManageModel,
        @inject('IImportWatchManageModel') importWatchManage: IImportWatchManageModel,
        @inject('HeavyAnalysisManageModel') heavyAnalysisManage: HeavyAnalysisManageModel,
    ) {
        this.reservationManage = reservationManage;
        this.recordedManage = recordedManage;
        this.importJobManage = importJobManage;
        this.importWatchManage = importWatchManage;
        this.recordedTagManage = recordedTagManage;
        this.recordingManage = recordingManage;
        this.ruleManage = ruleManage;
        this.thumbnailManage = thumbnailManage;
        this.cmDetectionManage = cmDetectionManage;
        this.encodeEvent = encodeEvent;
        this.seriesBackfillManage = seriesBackfillManage;
        this.seriesCommentRepair = seriesCommentRepair;
        this.seriesRepairManage = seriesRepairManage;
        this.seriesQualityInspectionManage = seriesQualityInspectionManage;
        this.heavyAnalysisManage = heavyAnalysisManage;
        this.appSettingChangeEvent = appSettingChangeEvent;
        this.updateManage = updateManage;
        this.eitPresentStore = eitPresentStore;

        this.init();
    }

    /** outbox を使えないときのエンコード依頼。 */
    public setDirectEncode(addOption: apid.AddEncodeProgramOption): void {
        if (this.child === null) {
            throw new Error('ChildIsNull');
        }
        this.child.send(<any>{ type: 'pushEncodeDirect', value: addOption });
    }

    public register(child: ChildProcess): void {
        recordingFileReferences.registerServiceOwner(child);
        // Operator が自分で Service を止める場合は異常終了ではないので、止める前に参照を解放する
        onBeforeKillChildren(releaseServiceReferences);
        this.child = child;
        this.encodeAdmission = 'starting';
        this.powerActivity.updatedAt = 0;
        const healthMonitor = container.isBound('IBackendHealthMonitor')
            ? container.get<IBackendHealthMonitor>('IBackendHealthMonitor')
            : undefined;
        healthMonitor?.configureSharing('operator', value => {
            if (this.child === child && child.connected === true)
                child.send({ type: 'notifyBackendHealth', value }, () => {});
        });
        child.once('exit', (code: number | null) => {
            // 正常終了した Service の参照は残さない。異常終了は子プロセスの生死が分からないので保留する。
            if (code === 0) recordingFileReferences.releaseServiceOwner(child);
            else recordingFileReferences.retireServiceOwner(child);
            const retired = recordingFileReferences.retiredStatus();
            if ((retired.all || retired.recordedIds.length > 0) && container.isBound('ILoggerModel')) {
                container
                    .get<ILoggerModel>('ILoggerModel')
                    .getLogger()
                    .system.error(
                        'Service exited with unconfirmed recording references; destructive operations held: ' +
                            JSON.stringify(retired),
                    );
            }
            if (this.child !== child) return;
            this.child = null;
            this.powerActivity.updatedAt = 0;
            healthMonitor?.clearRemoteHealth();
        });

        this.child.on('message', async (msg: SendMessage) => {
            if (this.child !== child) return;
            if ((<any>msg).type === 'encodeAdmission') {
                if (!child.connected || this.encodeAdmission === 'held') return;
                const state = (<any>msg).state;
                if ((state !== 'held' && state !== 'ready') || state === this.encodeAdmission) return;
                this.encodeAdmission = state;
                return;
            }
            if (msg.model === ModelName.recordingFileReference) {
                const token: unknown = msg.args?.token;
                let reply: ReplayMessage;
                if (msg.func === 'retiredStatus')
                    reply = { id: msg.id, result: recordingFileReferences.retiredStatus() };
                else if (typeof token !== 'string') reply = { id: msg.id, error: 'InvalidRecordingFileReference' };
                else if (msg.func === 'acquire') {
                    const videoFileId: unknown = msg.args?.videoFileId;
                    try {
                        if (videoFileId === undefined) {
                            reply = { id: msg.id, result: recordingFileReferences.acquire(child, token) };
                        } else if (
                            typeof videoFileId !== 'number' ||
                            !Number.isSafeInteger(videoFileId) ||
                            videoFileId <= 0
                        ) {
                            reply = { id: msg.id, error: 'InvalidRecordingFileReference' };
                        } else {
                            const resolveScope = async (): Promise<number | null> => {
                                const video = await container.get<IVideoFileDB>('IVideoFileDB').findId(videoFileId);
                                // 存在しない動画は従来のAPI側404処理へ。未知の所属は全体参照で保護する。
                                return video?.isExternalFile === true ? null : (video?.recordedId ?? null);
                            };
                            const result = await recordingFileReferences.acquireResolved(child, token, resolveScope);
                            reply = { id: msg.id, result };
                        }
                    } catch {
                        reply = { id: msg.id, error: 'RecordingFileReferenceLookupFailed' };
                    }
                } else if (msg.func === 'release') {
                    try {
                        recordingFileReferences.release(child, token);
                        reply = { id: msg.id };
                    } catch {
                        reply = { id: msg.id, error: 'RecordingReferenceJournalUnavailable' };
                    }
                } else reply = { id: msg.id, error: 'IPCFunctionError' };
                this.replay(child, reply);
                return;
            }
            if ((<any>msg).type === 'notifyBackendHealth') {
                healthMonitor?.receiveSharedHealth((<any>msg).value);
                return;
            }
            if ((<any>msg).type === 'powerActivity') {
                const value = (<any>msg).value;
                if (typeof value?.updatedAt === 'number') this.powerActivity = value;
                return;
            }
            if ((<any>msg).type === 'notifyEitPresentToOperator') {
                const value = (<any>msg).value;
                if (typeof value?.channelId === 'number' && typeof value?.event === 'object') {
                    this.eitPresentStore.update(value.channelId, value.event);
                }
                return;
            }
            if (
                typeof this.functions[msg.model] !== 'undefined' &&
                typeof this.functions[msg.model][msg.func] !== 'undefined'
            ) {
                // 指定された関数が存在するなら実行
                try {
                    const result = await this.functions[msg.model][msg.func](msg);
                    this.replay(child, {
                        id: msg.id,
                        result: result,
                    });
                } catch (err: any) {
                    this.replay(child, {
                        id: msg.id,
                        error: err.message,
                    });
                }
            } else {
                this.replay(child, {
                    id: msg.id,
                    error: 'IPCFunctionError',
                });
            }
        });
    }

    /** Service から受け取ったエンコード・配信状況を返す */
    public getPowerActivity(): typeof this.powerActivity {
        return this.powerActivity;
    }

    private notify(message: Parameters<ChildProcess['send']>[0]): void {
        const child = this.child;
        if (!child?.connected) return;
        try {
            child.send(message, () => {});
        } catch {
            /* notifications are not replayed to a successor */
        }
    }

    /** 休止予定を Service の Socket.IO へ転送する */
    public notifyPowerSuspending(value: { action: string; executeAt: number }): void {
        this.notify(<any>{ type: 'notifyPowerSuspending', value });
    }

    /**
     * 子プロセスに socket.io による状態更新通知を依頼する
     */
    public notifyClient(): void {
        if (this.child === null) {
            return;
        }

        this.notify(<any>(<NotifyClientMessage>{
            type: 'notifyClient',
        }));
    }

    /**
     * EIT[p/f] 相当の更新をクライアントへ通知する
     * @param channelIds: number[] 対象の放送局
     */
    public notifyOnAirProgramClient(channelIds: number[]): void {
        if (this.child === null) {
            return;
        }

        this.notify(<any>(<NotifyOnAirProgramMessage>{
            type: 'notifyOnAirProgram',
            value: { channelIds },
        }));
    }

    /**
     * 番組情報の更新をクライアントへ通知する
     * @param option: { channelIds: number[]; startAt: number | null; endAt: number | null }
     */
    public notifyProgramUpdatedClient(option: {
        channelIds: number[];
        startAt: number | null;
        endAt: number | null;
    }): void {
        if (this.child === null) {
            return;
        }

        this.notify(<any>(<NotifyProgramUpdatedMessage>{
            type: 'notifyProgramUpdated',
            value: option,
        }));
    }

    /**
     * 転送ジョブの進捗を子プロセスへ送る (Service が Socket.IO へ中継する)
     * @param event: TransferProgressEvent
     */
    public notifyTransferProgressClient(event: TransferProgressEvent): void {
        if (this.child === null) return;

        this.notify(<any>{ type: 'notifyTransferProgress', value: event });
    }

    public notifyProgramStartingClient(
        payload: {
            programId: number;
            channelId: number;
            name: string;
            startAt: number;
            minutesBefore: number;
        },
        userId: number | null,
        notificationTargetCount: number,
    ): void {
        if (this.child === null) return;
        this.notify(<any>{ type: 'notifyProgramStarting', value: { ...payload, userId, notificationTargetCount } });
    }

    /** Service 側へ録画中 EIT[p/f] を転送する */
    public notifyEitPresent(channelId: number, event: EitOnAirRecord): void {
        if (this.child === null) return;
        this.notify(<any>{ type: 'notifyEitPresent', value: { channelId, event } });
    }

    /**
     * クライアントへエンコードを依頼する
     * @param addOption: apid.AddEncodeProgramOption
     */
    /**
     * 応答メッセージ送信
     * @param msg: ReplayMessage
     */
    private replay(child: ChildProcess, msg: ReplayMessage): void {
        // 古いServiceからの非同期操作結果を新しいServiceへ配送しない。
        if (this.child !== child || !child.connected) return;
        try {
            child.send(msg, () => {});
        } catch {
            /* disconnect直後は応答不能。操作自体を再実行しない。 */
        }
    }

    /**
     * 関数登録処理
     */
    private init(): void {
        this.functions[ModelName.reserveation] = this.getReserveationFunctions();
        this.functions[ModelName.recorded] = this.getRecordedFunctions();
        this.functions[ModelName.recordedTag] = this.getRecordedTagFunctions();
        this.functions[ModelName.recording] = this.getRecordingFunctions();
        this.functions[ModelName.rule] = this.getRuleFunctions();
        this.functions[ModelName.thumbnail] = this.getThumbnailFunctions();
        this.functions[ModelName.cmDetection] = this.getCmDetectionFunctions();
        this.functions[ModelName.encodeEvent] = this.getOperatorEncodeEventFunctions();
        this.functions[ModelName.series] = this.getSeriesFunctions();
        this.functions[ModelName.heavyAnalysis] = this.getHeavyAnalysisFunctions();
        this.functions[ModelName.appSetting] = this.getAppSettingFunctions();
        this.functions[ModelName.update] = this.getUpdateFunctions();
        this.functions[ModelName.reminder] = this.getReminderFunctions();
        this.functions[ModelName.dlna] = {
            getPlaybackResource: async msg =>
                container
                    .get<IDlnaSyncModel>('IDlnaSyncModel')
                    .getPlaybackResource(
                        this.getArgsValue<number>(msg, 'deviceId'),
                        this.getArgsValue<number>(msg, 'itemId'),
                        this.getArgsValue<number>(msg, 'resourceIndex'),
                    ),
            getPlaybackAvailability: async msg =>
                container
                    .get<IDlnaSyncModel>('IDlnaSyncModel')
                    .getPlaybackAvailability(
                        this.getArgsValue<number>(msg, 'deviceId'),
                        this.getArgsValue<number>(msg, 'itemId'),
                    ),
            startDtcpPlayback: async msg =>
                container
                    .get<IDlnaDtcpPlaybackModel>('IDlnaDtcpPlaybackModel')
                    .start(this.getArgsValue<DlnaDtcpPlaybackStartOption>(msg, 'option')),
            stopDtcpPlayback: async msg =>
                container
                    .get<IDlnaDtcpPlaybackModel>('IDlnaDtcpPlaybackModel')
                    .stop(this.getArgsValue<string>(msg, 'playbackId')),
            getStatus: async () => container.get<IDlnaSyncModel>('IDlnaSyncModel').getStatus(),
            discoverNow: async () => container.get<IDlnaSyncModel>('IDlnaSyncModel').discoverNow(),
            syncDevice: async msg =>
                container.get<IDlnaSyncModel>('IDlnaSyncModel').syncDevice(this.getArgsValue<number>(msg, 'deviceId')),
            registerDevice: async msg =>
                container
                    .get<IDlnaSyncModel>('IDlnaSyncModel')
                    .registerDevice(this.getArgsValue<string>(msg, 'location')),
        };
        this.functions[ModelName.power] = { cancel: async () => container.get<any>('IPowerManageModel').cancel() };
        this.functions[ModelName.transfer] = this.getTransferFunctions();
    }

    /**
     * 転送ジョブの関数。引数は args で渡す (Service の API が検証済み)
     */
    private getTransferFunctions(): IFunctionIndex {
        const manage = (): ITransferJobManageModel => container.get<ITransferJobManageModel>('ITransferJobManageModel');

        return {
            preview: async msg => await manage().preview(this.getArgsValue<any>(msg, 'option')),
            create: async msg => await manage().create(this.getArgsValue<any>(msg, 'option')),
            cancel: async msg => await manage().cancel(this.getArgsValue<number>(msg, 'jobId')),
            retry: async msg => await manage().retry(this.getArgsValue<number>(msg, 'jobId')),
            resume: async msg => await manage().resume(this.getArgsValue<number>(msg, 'jobId')),
            resolve: async msg =>
                await manage().resolve(
                    this.getArgsValue<number>(msg, 'jobId'),
                    this.getArgsValue<'complete' | 'fail'>(msg, 'action'),
                ),
            startReceive: async msg => await manage().startReceive(this.getArgsValue<string>(msg, 'interfaceAddress')),
            stopReceive: async () => await manage().stopReceive(),
            getReceiveStatus: async () => manage().getReceiveStatus(),
        };
    }

    private getReminderFunctions(): IFunctionIndex {
        return {
            refresh: async () =>
                await container.get<IProgramReminderManageModel>('IProgramReminderManageModel').refresh(),
        };
    }

    /**
     * set update functions
     * 更新は git 操作・ビルド・プロセス再起動を伴うため Operator (親) 側で実行する
     */
    private getUpdateFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};

        index[UpdateFunctions.getStatus] = async () => {
            return await this.updateManage.getStatus();
        };
        index[UpdateFunctions.check] = async () => {
            return await this.updateManage.check();
        };
        index[UpdateFunctions.run] = async msg => {
            const option = this.getArgsValue<any>(msg, 'option');
            return await this.updateManage.run(option ?? {});
        };
        index[UpdateFunctions.getJob] = async () => {
            return this.updateManage.getJob();
        };
        index[UpdateFunctions.restart] = async () => {
            return this.updateManage.restartApplication();
        };

        return index;
    }

    /**
     * set app setting (hot reload) functions
     */
    private getAppSettingFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};

        // notifyChanged: システム設定が更新されたことを Operator 側へ伝える。
        // 対象モジュールは DB を都度読み直す実装のため、ここでは録画中の処理に影響しない
        // イベント発行のみを行う (fire-and-forget)
        index[AppSettingFunctions.notifyChanged] = async msg => {
            const keys = this.getArgsValue<string[]>(msg, 'keys');
            this.appSettingChangeEvent.emitChanged(keys);
        };

        return index;
    }

    /**
     * set reserveation functions
     */
    private getReserveationFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};

        // getBroadcastStatus
        index[ReserveationFunctions.getBroadcastStatus] = async () => {
            return this.reservationManage.getBroadcastStatus();
        };

        // add
        index[ReserveationFunctions.add] = async msg => {
            const option = this.getArgsValue<apid.ManualReserveOption>(msg, 'option');

            return await this.reservationManage.add(option);
        };

        // update
        index[ReserveationFunctions.update] = async msg => {
            const reserveId = this.getArgsValue<apid.ReserveId>(msg, 'reserveId');
            await this.reservationManage.update(reserveId);
        };

        // updateRule
        index[ReserveationFunctions.updateRule] = async msg => {
            const ruleId = this.getArgsValue<apid.RuleId>(msg, 'ruleId');
            await this.reservationManage.updateRule(ruleId);
        };

        // updateAll
        index[ReserveationFunctions.updateAll] = async msg => {
            const isUntilComplete = this.getArgsValue<boolean>(msg, 'isUntilComplete');

            if (isUntilComplete === true) {
                await this.reservationManage.updateAll();
            } else {
                this.reservationManage.updateAll();
            }
        };

        // cancel
        index[ReserveationFunctions.cancel] = async msg => {
            const reserveId = this.getArgsValue<apid.ReserveId>(msg, 'reserveId');
            await this.reservationManage.cancel(reserveId);
        };

        // removeSkip
        index[ReserveationFunctions.removeSkip] = async msg => {
            const reserveId = this.getArgsValue<apid.ReserveId>(msg, 'reserveId');
            await this.reservationManage.removeSkip(reserveId);
        };

        // removeOverlap
        index[ReserveationFunctions.removeOverlap] = async msg => {
            const reserveId = this.getArgsValue<apid.ReserveId>(msg, 'reserveId');
            await this.reservationManage.removeOverlap(reserveId);
        };

        // edit
        index[ReserveationFunctions.edit] = async msg => {
            const reserveId = this.getArgsValue<apid.ReserveId>(msg, 'reserveId');
            const option = this.getArgsValue<apid.EditManualReserveOption>(msg, 'option');
            await this.reservationManage.edit(reserveId, option);
        };

        return index;
    }

    /**
     * set recorded functions
     */
    private getRecordedFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};

        // delete
        index[RecordedFunctions.delete] = async msg => {
            const recordedId = this.getArgsValue<apid.RecordedId>(msg, 'recordedId');

            await this.recordedManage.delete(recordedId);
        };

        // updateVideoFileSize
        index[RecordedFunctions.updateVideoFileSize] = async msg => {
            const videoFileId = this.getArgsValue<apid.VideoFileId>(msg, 'videoFileId');

            await this.recordedManage.updateVideoFileSize(videoFileId);
        };

        // addVideoFile
        index[RecordedFunctions.addVideoFile] = async msg => {
            const option = this.getArgsValue<AddVideoFileOption>(msg, 'option');

            return await this.recordedManage.addVideoFile(option);
        };

        index[RecordedFunctions.splitRecordedService] = async msg =>
            this.recordedManage.splitRecordedService(
                this.getArgsValue<apid.RecordedId>(msg, 'recordedId'),
                this.getArgsValue<number>(msg, 'serviceId'),
            );
        index[RecordedFunctions.selectRecordedService] = async msg =>
            this.recordedManage.selectRecordedService(
                this.getArgsValue<apid.RecordedId>(msg, 'recordedId'),
                this.getArgsValue<number>(msg, 'serviceId'),
            );

        index[RecordedFunctions.startContinuationMerge] = async msg =>
            this.recordedManage.startContinuationMerge(
                this.getArgsValue<number>(msg, 'recordedId'),
                this.getArgsValue<number>(msg, 'sessionId'),
            );
        index[RecordedFunctions.getContinuationMergeStatus] = async msg =>
            this.recordedManage.getContinuationMergeStatus(
                this.getArgsValue<number>(msg, 'recordedId'),
                this.getArgsValue<number>(msg, 'sessionId'),
            );

        // addUploadedVideoFile
        index[RecordedFunctions.addUploadedVideoFile] = async msg => {
            const option = this.getArgsValue<UploadedVideoFileOption>(msg, 'option');

            return await this.recordedManage.addUploadedVideoFile(option);
        };

        // createNewRecorded
        index[RecordedFunctions.createNewRecorded] = async msg => {
            const option = this.getArgsValue<apid.CreateNewRecordedOption>(msg, 'option');

            return await this.recordedManage.createNewRecorded(option);
        };

        // deleteVideoFile
        index[RecordedFunctions.deleteVideoFile] = async msg => {
            const videoFileId = this.getArgsValue<apid.VideoFileId>(msg, 'videoFileId');

            await this.recordedManage.deleteVideoFile(videoFileId);
        };

        index[RecordedFunctions.deleteEncodedOriginal] = async msg => {
            await this.recordedManage.deleteEncodedOriginal(
                this.getArgsValue<number>(msg, 'sourceVideoFileId'),
                this.getArgsValue<number>(msg, 'outputVideoFileId'),
            );
        };

        // changeProtect
        index[RecordedFunctions.changeProtect] = async msg => {
            const recordedId = this.getArgsValue<apid.RecordedId>(msg, 'recordedId');
            const isProtect = this.getArgsValue<boolean>(msg, 'isProtect');

            await this.recordedManage.changeProtect(recordedId, isProtect);
        };

        // getCleanupInfo
        index[RecordedFunctions.getCleanupInfo] = async () => {
            return await this.recordedManage.getCleanupInfo();
        };

        // videoFileCleanup
        index[RecordedFunctions.videoFileCleanup] = async () => {
            await this.recordedManage.videoFileCleanup();
        };

        // dropLogFileCleanup
        index[RecordedFunctions.dropLogFileCleanup] = async () => {
            await this.recordedManage.dropLogFileCleanup();
        };

        // startImportJob
        index[RecordedFunctions.startImportJob] = async msg => {
            const items = this.getArgsValue<ImportedExternalRecordedFileOption[]>(msg, 'items');

            return this.importJobManage.start(items);
        };

        // getImportJobStatus
        index[RecordedFunctions.getImportJobStatus] = async msg => {
            const jobId = this.getArgsValue<ImportJobId>(msg, 'jobId');

            return this.importJobManage.getStatus(jobId);
        };

        // retryImportJob
        index[RecordedFunctions.retryImportJob] = async msg => {
            const jobId = this.getArgsValue<ImportJobId>(msg, 'jobId');

            return this.importJobManage.retryFailed(jobId);
        };

        // getImportWatchStatus
        index[RecordedFunctions.getImportWatchStatus] = async () => {
            return this.importWatchManage.getStatus();
        };

        // scanImportWatch
        index[RecordedFunctions.scanImportWatch] = async () => {
            return this.importWatchManage.scanNow();
        };

        return index;
    }

    /**
     * set recordedTag functions
     */
    private getRecordedTagFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};

        index[RecordedTagFunctions.create] = async msg => {
            const name = this.getArgsValue<string>(msg, 'name');
            const color = this.getArgsValue<string>(msg, 'color');
            const parentId = msg.args?.parentId as number | null | undefined;

            return await this.recordedTagManage.create(name, color, parentId);
        };

        index[RecordedTagFunctions.update] = async msg => {
            const tagId = this.getArgsValue<apid.RecordedTagId>(msg, 'tagId');
            const name = this.getArgsValue<string>(msg, 'name');
            const color = this.getArgsValue<string>(msg, 'color');
            const parentId = msg.args?.parentId as number | null | undefined;

            await this.recordedTagManage.update(tagId, name, color, parentId);
        };

        index[RecordedTagFunctions.setRelation] = async msg => {
            const tagId = this.getArgsValue<apid.RecordedTagId>(msg, 'tagId');
            const recordedId = this.getArgsValue<apid.RecordedId>(msg, 'recordedId');

            await this.recordedTagManage.setRelation(tagId, recordedId);
        };

        index[RecordedTagFunctions.delete] = async msg => {
            const tagId = this.getArgsValue<apid.RecordedTagId>(msg, 'tagId');

            await this.recordedTagManage.delete(tagId);
        };

        index[RecordedTagFunctions.deleteRelation] = async msg => {
            const tagId = this.getArgsValue<apid.RecordedTagId>(msg, 'tagId');
            const recordedId = this.getArgsValue<apid.RecordedId>(msg, 'recordedId');

            await this.recordedTagManage.deleteRelation(tagId, recordedId);
        };

        return index;
    }

    /**
     * set recording functions
     */
    private getRecordingFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};

        // resetTimer
        index[RecordingFunctions.resetTimer] = async () => {
            this.recordingManage.resetTimer();
        };

        return index;
    }

    /**
     * set rule functions
     */
    private getRuleFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};

        // add
        index[RuleFuntions.add] = async msg => {
            const rule = this.getArgsValue<apid.AddRuleOption>(msg, 'rule');

            return await this.ruleManage.add(rule);
        };

        // update
        index[RuleFuntions.update] = async msg => {
            const rule = this.getArgsValue<apid.Rule>(msg, 'rule');

            await this.ruleManage.update(rule);
        };

        // enable
        index[RuleFuntions.enable] = async msg => {
            const ruleId = this.getArgsValue<apid.RuleId>(msg, 'ruleId');

            await this.ruleManage.enable(ruleId);
        };

        // disable
        index[RuleFuntions.disable] = async msg => {
            const ruleId = this.getArgsValue<apid.RuleId>(msg, 'ruleId');

            await this.ruleManage.disable(ruleId);
        };

        // delete
        index[RuleFuntions.delete] = async msg => {
            const ruleId = this.getArgsValue<apid.RuleId>(msg, 'ruleId');

            await this.ruleManage.delete(ruleId);
        };

        // deletes
        index[RuleFuntions.deletes] = async msg => {
            const ruleIds = this.getArgsValue<apid.RuleId[]>(msg, 'ruleIds');

            await this.ruleManage.deletes(ruleIds);
        };

        return index;
    }

    /**
     * set thumbnail functions
     */
    private getThumbnailFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};

        // regenerate
        index[ThumbnailFunctions.regenerate] = async () => {
            await this.thumbnailManage.regenerate();
        };

        index[ThumbnailFunctions.regenerateRecorded] = async msg => {
            const recordedId = this.getArgsValue<apid.RecordedId>(msg, 'recordedId');
            const profile = this.getArgsValue<'fast' | 'balanced' | 'quality' | undefined>(msg, 'profile');
            await this.thumbnailManage.regenerateRecorded(recordedId, profile);
        };

        index[ThumbnailFunctions.replaceRecorded] = async msg => {
            const recordedId = this.getArgsValue<apid.RecordedId>(msg, 'recordedId');
            const videoFileId = this.getArgsValue<apid.VideoFileId>(msg, 'videoFileId');
            await this.thumbnailManage.replaceRecorded(recordedId, videoFileId);
        };

        // fileCleanup
        index[ThumbnailFunctions.fileCleanup] = async () => {
            await this.thumbnailManage.fileCleanup();
        };

        // add
        index[ThumbnailFunctions.add] = async msg => {
            const recordedId = this.getArgsValue<apid.RecordedId>(msg, 'recordedId');

            this.thumbnailManage.add(recordedId);
        };

        // delete
        index[ThumbnailFunctions.delete] = async msg => {
            const thumbnailId = this.getArgsValue<apid.ThumbnailId>(msg, 'thumbnailId');

            await this.thumbnailManage.delete(thumbnailId);
        };

        return index;
    }

    private getCmDetectionFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};
        index[CmDetectionFunctions.add] = async msg => {
            const videoFileId = this.getArgsValue<apid.VideoFileId>(msg, 'videoFileId');
            this.cmDetectionManage.add(videoFileId);
        };
        return index;
    }

    /**
     * set operator encode event functions
     */
    private getOperatorEncodeEventFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};

        // emitFinishEncode
        index[OperatorEncodeEventFunctions.emitFinishEncode] = async msg => {
            const info = this.getArgsValue<OperatorFinishEncodeInfo>(msg, 'info');

            this.encodeEvent.emitFinishEncode(info);
        };

        return index;
    }

    /**
     * set series (backfill) functions
     */
    private getSeriesFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};

        // startBackfill
        index[SeriesFunctions.startBackfill] = async msg => {
            const option = this.getArgsValue<SeriesBackfillOption>(msg, 'option');

            return await this.seriesBackfillManage.start(option);
        };

        // getBackfillStatus
        index[SeriesFunctions.getBackfillStatus] = async () => {
            return await this.seriesBackfillManage.getStatus();
        };

        // cancelBackfill
        index[SeriesFunctions.cancelBackfill] = async () => {
            await this.seriesBackfillManage.cancel();
        };

        // analyze (録画 1 件のシリーズ判定 + トレース)
        index[SeriesFunctions.analyze] = async msg => {
            const recordedId = this.getArgsValue<apid.RecordedId>(msg, 'recordedId');

            return await this.seriesBackfillManage.analyze(recordedId);
        };

        // startCommentRepair (放送回コメントの修復の開始・再開・ドライラン)
        index[SeriesFunctions.startCommentRepair] = async msg => {
            const option = this.getArgsValue<apid.SeriesCommentRepairOption>(msg, 'option');

            return await this.seriesCommentRepair.start(option);
        };

        // getCommentRepairStatus
        index[SeriesFunctions.getCommentRepairStatus] = async () => {
            return await this.seriesCommentRepair.getStatus();
        };

        // cancelCommentRepair
        index[SeriesFunctions.cancelCommentRepair] = async () => {
            await this.seriesCommentRepair.cancel();
        };

        // rollbackCommentRepair
        index[SeriesFunctions.rollbackCommentRepair] = async msg => {
            const runId = this.getArgsValue<string>(msg, 'runId');

            return await this.seriesCommentRepair.rollback(runId);
        };

        // startRepair (自動メタデータ修復の開始。実行はバックグラウンドで続く)
        index[SeriesFunctions.startRepair] = async msg => {
            const option = this.getArgsValue<SeriesRepairOption>(msg, 'option');

            return await this.seriesRepairManage.start(option);
        };

        // getRepairStatus
        index[SeriesFunctions.getRepairStatus] = async () => {
            return await this.seriesRepairManage.getStatus();
        };

        // cancelRepair
        index[SeriesFunctions.cancelRepair] = async () => {
            await this.seriesRepairManage.cancel();
        };

        // startQualityInspection (録画品質の自動検査の開始。実行はバックグラウンドで続く)
        index[SeriesFunctions.startQualityInspection] = async msg => {
            const option = this.getArgsValue<SeriesQualityInspectionOption>(msg, 'option');

            return await this.seriesQualityInspectionManage.start(option);
        };

        // getQualityInspectionStatus
        index[SeriesFunctions.getQualityInspectionStatus] = async () => {
            return await this.seriesQualityInspectionManage.getStatus();
        };

        // cancelQualityInspection
        index[SeriesFunctions.cancelQualityInspection] = async () => {
            await this.seriesQualityInspectionManage.cancel();
        };

        return index;
    }

    private getHeavyAnalysisFunctions(): IFunctionIndex {
        const index: IFunctionIndex = {};
        index[HeavyAnalysisFunctions.startBenchmark] = async msg => {
            const kind = this.getArgsValue<'d1' | 'd2'>(msg, 'kind');
            const recordedId = this.getArgsValue<apid.RecordedId>(msg, 'recordedId');
            if ((kind !== 'd1' && kind !== 'd2') || !Number.isSafeInteger(recordedId) || recordedId < 1) {
                throw new Error('HeavyAnalysisBenchmarkRequestIsInvalid');
            }
            return await this.heavyAnalysisManage.startBenchmark(kind, recordedId);
        };
        index[HeavyAnalysisFunctions.getBenchmarkStatus] = async msg => {
            const jobId = this.getArgsValue<string>(msg, 'jobId');
            if (typeof jobId !== 'string' || jobId.length < 16 || jobId.length > 64) {
                throw new Error('HeavyAnalysisBenchmarkJobIdIsInvalid');
            }
            return this.heavyAnalysisManage.getBenchmarkStatus(jobId);
        };
        return index;
    }

    /**
     * SendMessage.args から指定した引数を取り出す
     * @param msg: SendMessage
     * @param argsName: 引数名
     * @return T
     */
    private getArgsValue<T>(msg: SendMessage, argsName: string): T {
        if (typeof msg.args === 'undefined' || typeof msg.args[argsName] === 'undefined') {
            throw new Error('IPCArgsError');
        }

        return <T>msg.args[argsName];
    }
}
