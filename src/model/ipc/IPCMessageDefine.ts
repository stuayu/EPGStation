import * as apid from '../../../api';
import { EitOnAirRecord } from '../api/schedule/EitOnAirResolver';
import { TransferProgressEvent } from '../transfer/TransferTypes';
import { BackendHealthMessage } from '../backend/IBackendHealthMonitor';

export type MessageId = number;

/**
 * 親プロセスから子プロセスへのメッセージ
 */
export interface ParentMessage {
    type:
        | 'pushEncode'
        | 'notifyClient'
        | 'notifyOnAirProgram'
        | 'notifyProgramUpdated'
        | 'notifyProgramStarting'
        | 'notifyEitPresent'
        | 'notifyEitPresentToOperator'
        | 'notifyBackendHealth'
        | 'powerActivity'
        | 'notifyPowerSuspending'
        | 'notifyTransferProgress';
    value?: any;
}

/** Operator / Service 間のバックエンド状態通知 */
export interface NotifyBackendHealthMessage extends ParentMessage {
    type: 'notifyBackendHealth';
    value: BackendHealthMessage;
}

export interface NotifyEitPresentMessage extends ParentMessage {
    type: 'notifyEitPresent';
    value: { channelId: number; event: EitOnAirRecord };
}

export interface PowerActivityMessage extends ParentMessage {
    type: 'powerActivity';
    value: {
        encodeRecordedIds?: number[];
        encodeRunningCount: number;
        encodeWaitingCount: number;
        liveStreamCount: number;
        recordedStreamCount: number;
        updatedAt: number;
    };
}
export interface NotifyPowerSuspendingMessage extends ParentMessage {
    type: 'notifyPowerSuspending';
    value: { action: string; executeAt: number };
}

/**
 * 転送ジョブの進捗通知 (Operator → Service → Socket.IO transferProgress)
 */
export interface NotifyTransferProgressMessage extends ParentMessage {
    type: 'notifyTransferProgress';
    value: TransferProgressEvent;
}

export interface NotifyEitPresentToOperatorMessage extends ParentMessage {
    type: 'notifyEitPresentToOperator';
    value: { channelId: number; event: EitOnAirRecord };
}

/**
 * 番組情報の更新通知。番組表が「表示中の時間帯と重なるときだけ」
 * 取り直せるよう、放送局 id に加えて変更のあった時間帯を添える
 */
export interface NotifyProgramUpdatedMessage extends ParentMessage {
    type: 'notifyProgramUpdated';
    value: { channelIds: number[]; startAt: number | null; endAt: number | null };
}

/**
 * EIT[p/f] 相当の更新通知。視聴画面・番組表を即時更新させるため、
 * 対象の放送局 id を添えて socket.io で配る
 */
export interface NotifyOnAirProgramMessage extends ParentMessage {
    type: 'notifyOnAirProgram';
    value: { channelIds: number[] };
}

/**
 * クライアントへのステータス更新通知メッセージ
 */
export interface NotifyClientMessage extends ParentMessage {
    type: 'notifyClient';
}

export interface PushEncodeMessage extends ParentMessage {
    type: 'pushEncode';
    value: apid.AddEncodeProgramOption;
}

/**
 * 子プロセスからメッセージ送信時に使用するオプション
 */
export interface ClientMessageOption {
    model: ModelName;
    func: string;
    args?: any;
}

/**
 * 子プロセスから送信されるメッセージ
 */
export interface SendMessage extends ClientMessageOption {
    id: MessageId;
}

/**
 * 子プロセスから送信されたメッセージに対する応答メッセージ
 */
export interface ReplayMessage {
    id: MessageId;
    result?: any;
    error?: string;
}

/**
 * モデル名
 */
export enum ModelName {
    recorded = 'recorded',
    recordingFileReference = 'recordingFileReference',
    recording = 'recording',
    recordedTag = 'recordedTag',
    reserveation = 'reserveation',
    rule = 'rule',
    thumbnail = 'thumbnail',
    cmDetection = 'cmDetection',
    encodeEvent = 'encodeEvent',
    series = 'series',
    appSetting = 'appSetting',
    update = 'update',
    reminder = 'reminder',
    power = 'power',
    dlna = 'dlna',
    transfer = 'transfer',
    heavyAnalysis = 'heavyAnalysis',
}

export enum PowerFunctions {
    cancel = 'cancel',
}

export enum ReminderFunctions {
    refresh = 'refresh',
}

/**
 * reserveation の関数定義
 */
export enum ReserveationFunctions {
    getBroadcastStatus = 'getBroadcastStatus',
    add = 'add',
    update = 'update',
    updateRule = 'updateRule',
    updateAll = 'updateAll',
    cancel = 'cancel',
    removeSkip = 'removeSkip',
    removeOverlap = 'removeOverlap',
    edit = 'edit',
    clean = 'clean',
}

/**
 * recorded の関数定義
 */
export enum RecordedFunctions {
    delete = 'delete',
    updateVideoFileSize = 'updateVideoFileSize',
    addVideoFile = 'addVideoFile',
    splitRecordedService = 'splitRecordedService',
    selectRecordedService = 'selectRecordedService',
    startContinuationMerge = 'startContinuationMerge',
    getContinuationMergeStatus = 'getContinuationMergeStatus',
    addUploadedVideoFile = 'addUploadedVideoFile',
    createNewRecorded = 'createNewRecorded',
    deleteVideoFile = 'deleteVideoFile',
    deleteEncodedOriginal = 'deleteEncodedOriginal',
    changeProtect = 'changeProtect',
    getCleanupInfo = 'getCleanupInfo',
    videoFileCleanup = 'videoFileCleanup',
    dropLogFileCleanup = 'dropLogFileCleanup',
    startImportJob = 'startImportJob',
    getImportJobStatus = 'getImportJobStatus',
    retryImportJob = 'retryImportJob',
    getImportWatchStatus = 'getImportWatchStatus',
    scanImportWatch = 'scanImportWatch',
}

/**
 * recordedTag の関数定義
 */
export enum RecordedTagFunctions {
    create = 'create',
    update = 'update',
    setRelation = 'setRelation',
    delete = 'delete',
    deleteRelation = 'deleteRelation',
}

/**
 * Recording の関数定義
 */
export enum RecordingFunctions {
    resetTimer = 'resetTimer',
}

/**
 * Rule の関数定義
 */
export enum RuleFuntions {
    add = 'add',
    update = 'update',
    enable = 'enable',
    disable = 'disable',
    delete = 'delete',
    deletes = 'deletes',
}

/**
 * Thumbnail の関数定義
 */
export enum ThumbnailFunctions {
    regenerate = 'regenerate',
    fileCleanup = 'fileCleanup',
    add = 'add',
    delete = 'delete',
    regenerateRecorded = 'regenerateRecorded',
    replaceRecorded = 'replaceRecorded',
}

export enum CmDetectionFunctions {
    add = 'add',
}

/**
 * encode event の関数定義
 */
export enum OperatorEncodeEventFunctions {
    emitFinishEncode = 'emitFinishEncode',
}

/**
 * series (バックフィル・放送回コメントの修復) の関数定義
 */
export enum SeriesFunctions {
    startBackfill = 'startBackfill',
    getBackfillStatus = 'getBackfillStatus',
    cancelBackfill = 'cancelBackfill',
    analyze = 'analyze',
    startCommentRepair = 'startCommentRepair',
    getCommentRepairStatus = 'getCommentRepairStatus',
    cancelCommentRepair = 'cancelCommentRepair',
    rollbackCommentRepair = 'rollbackCommentRepair',
    // 自動メタデータ修復 (SERIES-04)
    startRepair = 'startRepair',
    getRepairStatus = 'getRepairStatus',
    cancelRepair = 'cancelRepair',
    // 録画品質の自動検査 (SERIES-05)
    startQualityInspection = 'startQualityInspection',
    getQualityInspectionStatus = 'getQualityInspectionStatus',
    cancelQualityInspection = 'cancelQualityInspection',
}

export enum HeavyAnalysisFunctions {
    startBenchmark = 'startBenchmark',
    getBenchmarkStatus = 'getBenchmarkStatus',
}

/**
 * システム設定 (app_setting) のホットリロード通知関数定義 (§6.3)。
 * Service プロセス (Web API) で設定が更新された際、Operator プロセス側の
 * 対象モジュール (メタデータプロバイダー・通知) だけを再初期化するために使う。
 * 録画中の処理には一切影響しないよう、単なる「変更があった」という通知に留める
 */
export enum AppSettingFunctions {
    notifyChanged = 'notifyChanged',
}

/**
 * バージョン更新の関数定義。
 * 更新は git 操作・ビルド・プロセス再起動を伴うため、Service (子) ではなく
 * Operator (親) 側で実行する必要がある
 */
export enum UpdateFunctions {
    getStatus = 'getStatus',
    check = 'check',
    run = 'run',
    getJob = 'getJob',
    restart = 'restart',
}
