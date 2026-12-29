import * as events from 'events';
import { randomUUID } from 'node:crypto';
import { inject, injectable } from 'inversify';
import * as apid from '../../../api';
import { OperatorFinishEncodeInfo } from '../event/IOperatorEncodeEvent';
import ILogger from '../ILogger';
import ILoggerModel from '../ILoggerModel';
import { ImportJobId } from '../operator/recorded/IImportJobManageModel';
import { ImportWatchStatus } from '../operator/recorded/IImportWatchManageModel';
import {
    AddVideoFileOption,
    ImportedExternalRecordedFileOption,
    UploadedVideoFileOption,
} from '../operator/recorded/IRecordedManageModel';
import { SeriesBackfillOption } from '../operator/series/ISeriesBackfillManageModel';
import { SeriesRepairOption } from '../operator/series/ISeriesRepairManageModel';
import { SeriesQualityInspectionOption } from '../operator/series/ISeriesQualityInspectionManageModel';
import IEncodeManageModel from '../service/encode/IEncodeManageModel';
import ISocketIOManageModel from '../service/socketio/ISocketIOManageModel';
import IEitPresentStore from '../service/stream/util/IEitPresentStore';
import IIPCClient, {
    IPCAppSettingManageModel,
    IPCOperatorEncodeEvent,
    IPCRecordedManageModel,
    IPCRecordedTagManageModel,
    IPCRecordingManageModel,
    IPCReservationManageModel,
    IPCRuleManageModel,
    IPCSeriesManageModel,
    IPCUpdateManageModel,
    IPCThumbnailManageModel,
    IPCHeavyAnalysisManageModel,
} from './IIPCClient';
import {
    AppSettingFunctions,
    UpdateFunctions,
    ReminderFunctions,
    ClientMessageOption,
    OperatorEncodeEventFunctions,
    ModelName,
    ParentMessage,
    RecordedFunctions,
    RecordedTagFunctions,
    RecordingFunctions,
    ReplayMessage,
    ReserveationFunctions,
    RuleFuntions,
    SendMessage,
    SeriesFunctions,
    HeavyAnalysisFunctions,
    ThumbnailFunctions,
    CmDetectionFunctions,
} from './IPCMessageDefine';
import container from '../ModelContainer';

@injectable()
export default class IPCClient implements IIPCClient {
    private socketIO: ISocketIOManageModel;
    private encodeManage: IEncodeManageModel;
    public reserveation!: IPCReservationManageModel;
    public recorded!: IPCRecordedManageModel;
    public recordedTag!: IPCRecordedTagManageModel;
    public recording!: IPCRecordingManageModel;
    public rule!: IPCRuleManageModel;
    public thumbnail!: IPCThumbnailManageModel;
    public cmDetection!: import('./IIPCClient').IPCCmDetectionManageModel;
    public encodeEvent!: IPCOperatorEncodeEvent;
    public series!: IPCSeriesManageModel;
    public heavyAnalysis!: IPCHeavyAnalysisManageModel;
    public appSetting!: IPCAppSettingManageModel;
    public update!: IPCUpdateManageModel;
    public reminder!: import('./IIPCClient').IPCProgramReminderManageModel;
    public dlna!: import('./IIPCClient').IPCDlnaModel;
    public transfer!: import('./IIPCClient').IPCTransferModel;
    public power!: import('./IIPCClient').IPowerManageModel;

    private log: ILogger;
    private listener: events.EventEmitter = new events.EventEmitter();
    private messageId = Date.now();

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('ISocketIOManageModel') socketIO: ISocketIOManageModel,
        @inject('IEncodeManageModel') encodeManage: IEncodeManageModel,
    ) {
        this.log = logger.getLogger();
        this.socketIO = socketIO;
        this.encodeManage = encodeManage;

        if (typeof process.send === 'undefined') {
            this.log.system.fatal('bit child process');
        }

        this.ipcInit();
        this.setReserveation();
        this.setRecorded();
        this.setRecordedTag();
        this.setRecording();
        this.setRule();
        this.setThumbnail();
        this.setCmDetection();
        this.setEncodeEvent();
        this.setSeries();
        this.setHeavyAnalysis();
        this.setAppSetting();
        this.setUpdate();
        this.setReminder();
        this.dlna = {
            getPlaybackResource: (deviceId, itemId, resourceIndex) =>
                this.send({
                    model: ModelName.dlna,
                    func: 'getPlaybackResource',
                    args: { deviceId, itemId, resourceIndex },
                }),
            getPlaybackAvailability: (deviceId, itemId) =>
                this.send({ model: ModelName.dlna, func: 'getPlaybackAvailability', args: { deviceId, itemId } }),
            startDtcpPlayback: option =>
                this.send({ model: ModelName.dlna, func: 'startDtcpPlayback', args: { option } }, 30000),
            stopDtcpPlayback: playbackId =>
                this.send({ model: ModelName.dlna, func: 'stopDtcpPlayback', args: { playbackId } }),
            getStatus: () => this.send({ model: ModelName.dlna, func: 'getStatus' }),
            discoverNow: () => this.send({ model: ModelName.dlna, func: 'discoverNow' }, 0),
            syncDevice: deviceId => this.send({ model: ModelName.dlna, func: 'syncDevice', args: { deviceId } }, 0),
            registerDevice: location =>
                this.send({ model: ModelName.dlna, func: 'registerDevice', args: { location } }, 30000),
        };
        this.power = { cancel: () => this.send({ model: ModelName.power, func: 'cancel' }) };
        // 転送は sidecar の応答を待つ操作があるため、既定より長い応答時間を与える
        const transferSend = <T>(func: string, args?: unknown, timeout: number = 30000): Promise<T> =>
            this.send<T>({ model: ModelName.transfer, func, args }, timeout);
        this.transfer = {
            preview: option => transferSend('preview', { option }),
            create: option => transferSend('create', { option }),
            cancel: jobId => transferSend('cancel', { jobId }, 10000),
            retry: jobId => transferSend('retry', { jobId }, 10000),
            resume: jobId => transferSend('resume', { jobId }, 10000),
            resolve: (jobId, action) => transferSend('resolve', { jobId, action }, 10000),
            startReceive: interfaceAddress => transferSend('startReceive', { interfaceAddress }),
            stopReceive: () => transferSend('stopReceive'),
            getReceiveStatus: () => transferSend('getReceiveStatus', undefined, 5000),
        };
    }

    /**
     * IPC 通信初期設定
     */
    private ipcInit(): void {
        process.on('disconnect', () => {
            this.listener.emit('ipcDisconnect');
        });
        process.on('message', async (msg: ReplayMessage | ParentMessage) => {
            // 健全性通知は ServiceExecutor が処理する。応答 ID を含んでも IPC 応答にしない。
            if ((<ParentMessage>msg).type === 'notifyBackendHealth') return;
            if (typeof (<ReplayMessage>msg).id !== 'undefined') {
                // 送信したメッセージの応答
                this.listener.emit((<ReplayMessage>msg).id.toString(10), msg);
            } else if ((<ParentMessage>msg).type === 'notifyClient') {
                // socket.io によるクライアントへの状態更新通知
                this.socketIO.notifyClient();
            } else if ((<ParentMessage>msg).type === 'notifyOnAirProgram') {
                // EIT[p/f] 相当の更新通知 (視聴画面・番組表の即時更新用)
                const channelIds = (<any>msg).value?.channelIds;
                if (Array.isArray(channelIds) === true) this.socketIO.notifyOnAirProgramUpdated(channelIds);
            } else if ((<ParentMessage>msg).type === 'notifyProgramUpdated') {
                // 番組情報の更新通知 (番組表が表示中の時間帯と重なるときだけ取り直す)
                const value = (<any>msg).value;
                if (typeof value === 'object' && value !== null && Array.isArray(value.channelIds) === true) {
                    this.socketIO.notifyProgramUpdated({
                        channelIds: value.channelIds,
                        startAt: typeof value.startAt === 'number' ? value.startAt : null,
                        endAt: typeof value.endAt === 'number' ? value.endAt : null,
                    });
                }
            } else if ((<ParentMessage>msg).type === 'notifyProgramStarting') {
                const value = (<any>msg).value;
                if (typeof value?.programId === 'number' && typeof value?.name === 'string') {
                    this.socketIO.notifyProgramStarting(
                        value,
                        typeof value.userId === 'number' ? value.userId : null,
                        typeof value.notificationTargetCount === 'number' ? value.notificationTargetCount : 0,
                    );
                }
            } else if ((<ParentMessage>msg).type === 'notifyTransferProgress') {
                // 転送の進捗 (Socket.IO transferProgress)
                const value = (<any>msg).value;
                if (typeof value?.id === 'number' && typeof value?.state === 'string') {
                    this.socketIO.notifyTransferProgress(value);
                }
            } else if ((<ParentMessage>msg).type === 'notifyPowerSuspending') {
                const value = (<any>msg).value;
                if (typeof value?.executeAt === 'number') this.socketIO.notifyPowerSuspending(value);
            } else if ((<ParentMessage>msg).type === 'notifyEitPresent') {
                const value = (<any>msg).value;
                if (typeof value?.channelId === 'number' && typeof value?.event === 'object') {
                    // 録画側の EIT も Service 側の singleton store へ集約する
                    const store = container.get<IEitPresentStore>('IEitPresentStore');
                    store.update(value.channelId, value.event);
                }
            } else if ((<any>msg).type === 'pushEncodeDirect') {
                void this.encodeManage
                    .push((<any>msg).value)
                    .catch(err => this.log.system.error(`auto encode request failed: ${String(err)}`));
            } else if ((<ParentMessage>msg).type === 'pushEncode') {
                // Never execute an unkeyed request from an older Operator.
                this.log.system.error('legacy auto-encode IPC refused: install matching Operator and Service');
            }
        });
    }

    /**
     * IPC 送信
     * @param option: ClientMessageOption
     * @return MessageId
     */
    public getRetiredRecordingReferences(): Promise<{
        all: boolean;
        recordedIds: number[];
        journalUnavailable?: boolean;
    }> {
        return this.send({ model: ModelName.recordingFileReference, func: 'retiredStatus', args: {} });
    }

    public async acquireRecordingFileReference(videoFileId?: number): Promise<() => Promise<void>> {
        const token = randomUUID();
        const release = async (): Promise<void> => {
            await this.send<void>({ model: ModelName.recordingFileReference, func: 'release', args: { token } });
        };
        try {
            if (
                !(await this.send<boolean>({
                    model: ModelName.recordingFileReference,
                    func: 'acquire',
                    args: { token, videoFileId },
                }))
            )
                throw new Error('RecordingFileReferenceBusy');
        } catch (err) {
            // タイムアウトしても親側で取得済みかもしれない。元の要求と同一IPCの順序で解放。
            await release().catch(() => undefined);
            throw err;
        }
        let released = false;
        return async () => {
            if (released) return;
            await release();
            released = true;
        };
    }

    private send<T>(option: ClientMessageOption, timeout: number = 5000): Promise<T> {
        const msg: SendMessage = {
            // 同一ミリ秒に複数のIPCを送るとIDが衝突するため、単調増加させる。
            id: ++this.messageId,
            model: option.model,
            func: option.func,
            args: option.args,
        };

        return new Promise<T>((resolve: (value: T) => void, reject: (err: Error) => void) => {
            let settled = false;
            let timer: NodeJS.Timeout | undefined;
            const onDisconnect = (): void => {
                settle(() => reject(new Error('IPCDisconnected')));
            };
            const settle = (callback: () => void): void => {
                if (settled === true) return;
                settled = true;
                if (timer !== undefined) clearTimeout(timer);
                this.listener.removeListener(msg.id.toString(10), onReplay);
                this.listener.removeListener('ipcDisconnect', onDisconnect);
                callback();
            };
            const onReplay = (replay: ReplayMessage): void => {
                if (typeof replay.error === 'undefined') {
                    settle(() => resolve(<T>replay.result));
                } else {
                    settle(() => reject(new Error(replay.error)));
                }
            };
            this.listener.once(msg.id.toString(10), onReplay);
            this.listener.once('ipcDisconnect', onDisconnect);

            if (timeout > 0) {
                timer = setTimeout(() => {
                    settle(() => reject(new Error('IPCTimeout')));
                }, timeout);
            }

            process.nextTick(() => {
                if (typeof process.send === 'undefined' || process.connected !== true) {
                    settle(() => reject(new Error('IPCDisconnected')));
                    return;
                }

                try {
                    process.send(msg, err => {
                        if (err !== null) settle(() => reject(new Error(`IPCSendError: ${err.message}`)));
                    });
                } catch (err: any) {
                    settle(() => reject(new Error(`IPCSendError: ${err.message}`)));
                }
            });
        });
    }

    /**
     * set reserveation
     */
    private setReserveation(): void {
        this.reserveation = {
            getBroadcastStatus: () => {
                return this.send<apid.BroadcastStatus>({
                    model: ModelName.reserveation,
                    func: ReserveationFunctions.getBroadcastStatus,
                });
            },
            add: (option: apid.ManualReserveOption) => {
                return this.send<apid.AddedReserve>({
                    model: ModelName.reserveation,
                    func: ReserveationFunctions.add,
                    args: {
                        option: option,
                    },
                });
            },
            update: (reserveId: apid.ReserveId) => {
                return this.send({
                    model: ModelName.reserveation,
                    func: ReserveationFunctions.update,
                    args: {
                        reserveId: reserveId,
                    },
                });
            },
            updateRule: (ruleId: apid.RuleId) => {
                return this.send({
                    model: ModelName.reserveation,
                    func: ReserveationFunctions.updateRule,
                    args: {
                        ruleId: ruleId,
                    },
                });
            },
            updateAll: (isUntilComplete: boolean) => {
                return this.send({
                    model: ModelName.reserveation,
                    func: ReserveationFunctions.updateAll,
                    args: {
                        isUntilComplete: isUntilComplete,
                    },
                });
            },
            cancel: (reserveId: apid.ReserveId) => {
                return this.send({
                    model: ModelName.reserveation,
                    func: ReserveationFunctions.cancel,
                    args: {
                        reserveId: reserveId,
                    },
                });
            },
            removeSkip: (reserveId: apid.ReserveId) => {
                return this.send({
                    model: ModelName.reserveation,
                    func: ReserveationFunctions.removeSkip,
                    args: {
                        reserveId: reserveId,
                    },
                });
            },
            removeOverlap: (reserveId: apid.ReserveId) => {
                return this.send({
                    model: ModelName.reserveation,
                    func: ReserveationFunctions.removeOverlap,
                    args: {
                        reserveId: reserveId,
                    },
                });
            },
            edit: (reserveId: apid.ReserveId, option: apid.EditManualReserveOption) => {
                return this.send({
                    model: ModelName.reserveation,
                    func: ReserveationFunctions.edit,
                    args: {
                        reserveId: reserveId,
                        option: option,
                    },
                });
            },
            clean: () => {
                return this.send({
                    model: ModelName.reserveation,
                    func: ReserveationFunctions.clean,
                });
            },
        };
    }

    /**
     * set recorded
     */
    private setRecorded(): void {
        this.recorded = {
            delete: (recordedId: apid.RecordedId) => {
                this.log.system.info(`delete recorded by ipc: ${recordedId}`);

                return this.send({
                    model: ModelName.recorded,
                    func: RecordedFunctions.delete,
                    args: {
                        recordedId: recordedId,
                    },
                });
            },
            updateVideoFileSize: (videoFileId: apid.VideoFileId) => {
                return this.send({
                    model: ModelName.recorded,
                    func: RecordedFunctions.updateVideoFileSize,
                    args: {
                        videoFileId: videoFileId,
                    },
                });
            },
            addVideoFile: (option: AddVideoFileOption) => {
                return this.send<apid.VideoFileId>({
                    model: ModelName.recorded,
                    func: RecordedFunctions.addVideoFile,
                    args: {
                        option: option,
                    },
                });
            },
            splitRecordedService: (recordedId: apid.RecordedId, serviceId: number) =>
                this.send<apid.RecordedId>(
                    {
                        model: ModelName.recorded,
                        func: RecordedFunctions.splitRecordedService,
                        args: { recordedId, serviceId },
                    },
                    10 * 60 * 1000,
                ),
            selectRecordedService: (recordedId: apid.RecordedId, serviceId: number) =>
                this.send<void>({
                    model: ModelName.recorded,
                    func: RecordedFunctions.selectRecordedService,
                    args: { recordedId, serviceId },
                }),
            startContinuationMerge: (recordedId, sessionId) =>
                this.send<apid.ContinuationMergeStatus>({
                    model: ModelName.recorded,
                    func: RecordedFunctions.startContinuationMerge,
                    args: { recordedId, sessionId },
                }),
            getContinuationMergeStatus: (recordedId, sessionId) =>
                this.send<apid.ContinuationMergeStatus | null>({
                    model: ModelName.recorded,
                    func: RecordedFunctions.getContinuationMergeStatus,
                    args: { recordedId, sessionId },
                }),
            addUploadedVideoFile: (option: UploadedVideoFileOption) => {
                return this.send(
                    {
                        model: ModelName.recorded,
                        func: RecordedFunctions.addUploadedVideoFile,
                        args: {
                            option: option,
                        },
                    },
                    10 * 60 * 1000, // タイムアウトを 10 分に延長
                );
            },
            createNewRecorded: (option: apid.CreateNewRecordedOption, isIgnoreProtection?: boolean) => {
                return this.send<apid.RecordedId>({
                    model: ModelName.recorded,
                    func: RecordedFunctions.createNewRecorded,
                    args: {
                        option: option,
                        isIgnoreProtection: isIgnoreProtection,
                    },
                });
            },
            deleteVideoFile: (videoFileId: apid.VideoFileId) => {
                return this.send({
                    model: ModelName.recorded,
                    func: RecordedFunctions.deleteVideoFile,
                    args: {
                        videoFileId: videoFileId,
                    },
                });
            },
            deleteEncodedOriginal: (sourceVideoFileId: apid.VideoFileId, outputVideoFileId: apid.VideoFileId) => {
                return this.send<void>({
                    model: ModelName.recorded,
                    func: RecordedFunctions.deleteEncodedOriginal,
                    args: { sourceVideoFileId, outputVideoFileId },
                });
            },
            changeProtect: (recordedId: apid.RecordedId, isProtect: boolean) => {
                return this.send({
                    model: ModelName.recorded,
                    func: RecordedFunctions.changeProtect,
                    args: {
                        recordedId: recordedId,
                        isProtect: isProtect,
                    },
                });
            },
            getCleanupInfo: () => {
                return this.send<apid.RecordedCleanupInfo>(
                    {
                        model: ModelName.recorded,
                        func: RecordedFunctions.getCleanupInfo,
                    },
                    0, // タイムアウトなし (ディレクトリ探索に時間がかかる場合がある)
                );
            },
            videoFileCleanup: () => {
                return this.send(
                    {
                        model: ModelName.recorded,
                        func: RecordedFunctions.videoFileCleanup,
                    },
                    0, // タイムアウトなし
                );
            },
            dropLogFileCleanup: () => {
                return this.send(
                    {
                        model: ModelName.recorded,
                        func: RecordedFunctions.dropLogFileCleanup,
                    },
                    0, // タイムアウトなし
                );
            },
            startImportJob: (items: ImportedExternalRecordedFileOption[]) => {
                return this.send<ImportJobId>({
                    model: ModelName.recorded,
                    func: RecordedFunctions.startImportJob,
                    args: {
                        items: items,
                    },
                });
            },
            getImportJobStatus: (jobId: ImportJobId) => {
                return this.send({
                    model: ModelName.recorded,
                    func: RecordedFunctions.getImportJobStatus,
                    args: {
                        jobId: jobId,
                    },
                });
            },
            retryImportJob: (jobId: ImportJobId) => {
                return this.send<ImportJobId | null>({
                    model: ModelName.recorded,
                    func: RecordedFunctions.retryImportJob,
                    args: {
                        jobId: jobId,
                    },
                });
            },
            getImportWatchStatus: () => {
                return this.send<ImportWatchStatus>({
                    model: ModelName.recorded,
                    func: RecordedFunctions.getImportWatchStatus,
                });
            },
            scanImportWatch: () => {
                return this.send<boolean>({
                    model: ModelName.recorded,
                    func: RecordedFunctions.scanImportWatch,
                });
            },
        };
    }

    /**
     * set recordedTag
     */
    private setRecordedTag(): void {
        this.recordedTag = {
            create: (name: string, color: string, parentId?: number | null) => {
                return this.send({
                    model: ModelName.recordedTag,
                    func: RecordedTagFunctions.create,
                    args: {
                        name: name,
                        color: color,
                        parentId: parentId,
                    },
                });
            },
            update: (tagId: apid.RecordedTagId, name: string, color: string, parentId?: number | null) => {
                return this.send({
                    model: ModelName.recordedTag,
                    func: RecordedTagFunctions.update,
                    args: {
                        tagId: tagId,
                        name: name,
                        color: color,
                        parentId: parentId,
                    },
                });
            },
            setRelation: (tagId: apid.RecordedTagId, recordedId: apid.RecordedId) => {
                return this.send({
                    model: ModelName.recordedTag,
                    func: RecordedTagFunctions.setRelation,
                    args: {
                        tagId: tagId,
                        recordedId: recordedId,
                    },
                });
            },
            delete: (tagId: apid.RecordedTagId) => {
                return this.send({
                    model: ModelName.recordedTag,
                    func: RecordedTagFunctions.delete,
                    args: {
                        tagId: tagId,
                    },
                });
            },
            deleteRelation: (tagId: apid.RecordedTagId, recordedId: apid.RecordedId) => {
                return this.send({
                    model: ModelName.recordedTag,
                    func: RecordedTagFunctions.deleteRelation,
                    args: {
                        tagId: tagId,
                        recordedId: recordedId,
                    },
                });
            },
        };
    }

    /**
     * set recording
     */
    private setRecording(): void {
        this.recording = {
            resetTimer: () => {
                return this.send({
                    model: ModelName.recording,
                    func: RecordingFunctions.resetTimer,
                });
            },
        };
    }

    /**
     * set rule
     */
    private setRule(): void {
        this.rule = {
            add: (rule: apid.AddRuleOption) => {
                return this.send({
                    model: ModelName.rule,
                    func: RuleFuntions.add,
                    args: {
                        rule: rule,
                    },
                });
            },
            update: (rule: apid.Rule) => {
                return this.send({
                    model: ModelName.rule,
                    func: RuleFuntions.update,
                    args: {
                        rule: rule,
                    },
                });
            },
            enable: (ruleId: apid.RuleId) => {
                return this.send({
                    model: ModelName.rule,
                    func: RuleFuntions.enable,
                    args: {
                        ruleId: ruleId,
                    },
                });
            },
            disable: (ruleId: apid.RuleId) => {
                return this.send({
                    model: ModelName.rule,
                    func: RuleFuntions.disable,
                    args: {
                        ruleId: ruleId,
                    },
                });
            },
            delete: (ruleId: apid.RuleId) => {
                return this.send({
                    model: ModelName.rule,
                    func: RuleFuntions.delete,
                    args: {
                        ruleId: ruleId,
                    },
                });
            },
            deletes: (ruleIds: apid.RuleId[]) => {
                return this.send({
                    model: ModelName.rule,
                    func: RuleFuntions.deletes,
                    args: {
                        ruleIds: ruleIds,
                    },
                });
            },
        };
    }

    /**
     * set thumbnail
     */
    private setThumbnail(): void {
        this.thumbnail = {
            regenerate: () => {
                return this.send({
                    model: ModelName.thumbnail,
                    func: ThumbnailFunctions.regenerate,
                });
            },
            regenerateRecorded: (recordedId, profile) => {
                return this.send({
                    model: ModelName.thumbnail,
                    func: ThumbnailFunctions.regenerateRecorded,
                    args: { recordedId, profile },
                });
            },
            replaceRecorded: (recordedId, videoFileId) => {
                return this.send({
                    model: ModelName.thumbnail,
                    func: ThumbnailFunctions.replaceRecorded,
                    args: { recordedId, videoFileId },
                });
            },
            fileCleanup: () => {
                return this.send({
                    model: ModelName.thumbnail,
                    func: ThumbnailFunctions.fileCleanup,
                });
            },
            add: recordedId => {
                return this.send({
                    model: ModelName.thumbnail,
                    func: ThumbnailFunctions.add,
                    args: {
                        recordedId: recordedId,
                    },
                });
            },
            delete: thumbnailId => {
                return this.send({
                    model: ModelName.thumbnail,
                    func: ThumbnailFunctions.delete,
                    args: {
                        thumbnailId: thumbnailId,
                    },
                });
            },
        };
    }

    private setCmDetection(): void {
        this.cmDetection = {
            add: videoFileId =>
                this.send({
                    model: ModelName.cmDetection,
                    func: CmDetectionFunctions.add,
                    args: { videoFileId },
                }),
        };
    }

    /**
     * set encode event
     */
    private setEncodeEvent(): void {
        this.encodeEvent = {
            emitFinishEncode: (info: OperatorFinishEncodeInfo) => {
                return this.send({
                    model: ModelName.encodeEvent,
                    func: OperatorEncodeEventFunctions.emitFinishEncode,
                    args: {
                        info: info,
                    },
                });
            },
        };
    }

    /**
     * set series (backfill)
     */
    private setSeries(): void {
        this.series = {
            startBackfill: (option: SeriesBackfillOption) => {
                return this.send(
                    {
                        model: ModelName.series,
                        func: SeriesFunctions.startBackfill,
                        args: {
                            option: option,
                        },
                    },
                    0, // タイムアウトなし (バックグラウンドで開始するだけなので即座に返るが念のため)
                );
            },
            getBackfillStatus: () => {
                return this.send({
                    model: ModelName.series,
                    func: SeriesFunctions.getBackfillStatus,
                });
            },
            cancelBackfill: () => {
                return this.send({
                    model: ModelName.series,
                    func: SeriesFunctions.cancelBackfill,
                });
            },
            analyze: (recordedId: apid.RecordedId) => {
                return this.send({
                    model: ModelName.series,
                    func: SeriesFunctions.analyze,
                    args: {
                        recordedId: recordedId,
                    },
                });
            },
            startCommentRepair: (option: apid.SeriesCommentRepairOption) => {
                return this.send(
                    {
                        model: ModelName.series,
                        func: SeriesFunctions.startCommentRepair,
                        args: {
                            option: option,
                        },
                    },
                    0, // タイムアウトなし (バックグラウンドで開始するだけなので即座に返る)
                );
            },
            getCommentRepairStatus: () => {
                return this.send({
                    model: ModelName.series,
                    func: SeriesFunctions.getCommentRepairStatus,
                });
            },
            cancelCommentRepair: () => {
                return this.send({
                    model: ModelName.series,
                    func: SeriesFunctions.cancelCommentRepair,
                });
            },
            startRepair: (option: SeriesRepairOption) => {
                return this.send(
                    {
                        model: ModelName.series,
                        func: SeriesFunctions.startRepair,
                        args: {
                            option: option,
                        },
                    },
                    0, // タイムアウトなし (バックグラウンドで開始するだけなので即座に返る)
                );
            },
            getRepairStatus: () => {
                return this.send({
                    model: ModelName.series,
                    func: SeriesFunctions.getRepairStatus,
                });
            },
            cancelRepair: () => {
                return this.send({
                    model: ModelName.series,
                    func: SeriesFunctions.cancelRepair,
                });
            },
            startQualityInspection: (option: SeriesQualityInspectionOption) => {
                return this.send(
                    {
                        model: ModelName.series,
                        func: SeriesFunctions.startQualityInspection,
                        args: {
                            option: option,
                        },
                    },
                    0, // タイムアウトなし (バックグラウンドで開始するだけなので即座に返る)
                );
            },
            getQualityInspectionStatus: () => {
                return this.send({
                    model: ModelName.series,
                    func: SeriesFunctions.getQualityInspectionStatus,
                });
            },
            cancelQualityInspection: () => {
                return this.send({
                    model: ModelName.series,
                    func: SeriesFunctions.cancelQualityInspection,
                });
            },
            rollbackCommentRepair: (runId: string) => {
                return this.send(
                    {
                        model: ModelName.series,
                        func: SeriesFunctions.rollbackCommentRepair,
                        args: {
                            runId: runId,
                        },
                    },
                    0, // タイムアウトなし (変更件数が多いと数十秒かかるため)
                );
            },
        };
    }

    private setHeavyAnalysis(): void {
        this.heavyAnalysis = {
            startBenchmark: (kind, recordedId) =>
                this.send(
                    {
                        model: ModelName.heavyAnalysis,
                        func: HeavyAnalysisFunctions.startBenchmark,
                        args: { kind, recordedId },
                    },
                    0,
                ),
            getBenchmarkStatus: jobId =>
                this.send({
                    model: ModelName.heavyAnalysis,
                    func: HeavyAnalysisFunctions.getBenchmarkStatus,
                    args: { jobId },
                }),
        };
    }

    /**
     * set app setting (hot reload) functions
     */
    private setAppSetting(): void {
        this.appSetting = {
            notifyChanged: (keys: string[]) => {
                // fire-and-forget: 応答を待たず、失敗してもログに残すだけで呼び出し元には影響させない
                this.send(
                    {
                        model: ModelName.appSetting,
                        func: AppSettingFunctions.notifyChanged,
                        args: { keys },
                    },
                    0,
                ).catch(err => {
                    this.log.system.error('failed to notify app setting change to operator process');
                    this.log.system.error(err);
                });
            },
        };
    }

    /**
     * set update functions
     * 更新は git 操作・ビルド・プロセス再起動を伴うため Operator 側で実行する
     */
    private setUpdate(): void {
        this.update = {
            getStatus: () => {
                return this.send({ model: ModelName.update, func: UpdateFunctions.getStatus });
            },
            check: () => {
                // GitHub への問い合わせを伴うため既定より長めに待つ
                return this.send({ model: ModelName.update, func: UpdateFunctions.check }, 60 * 1000);
            },
            run: (option: apid.RunUpdateOption) => {
                return this.send({ model: ModelName.update, func: UpdateFunctions.run, args: { option } });
            },
            getJob: () => {
                return this.send({ model: ModelName.update, func: UpdateFunctions.getJob });
            },
            restart: () => {
                return this.send({ model: ModelName.update, func: UpdateFunctions.restart });
            },
        };
    }

    private setReminder(): void {
        this.reminder = {
            refresh: () => this.send({ model: ModelName.reminder, func: ReminderFunctions.refresh }),
        };
    }
}
