import {
    DlnaStatus,
    DlnaDiscoverResult,
    DlnaSyncResult,
    DlnaRegisterDeviceResult,
    DlnaPlaybackResource,
    DlnaPlaybackAvailability,
} from '../dlna/sync/IDlnaSyncModel';
import { DlnaDtcpPlaybackStartOption } from '../dlna/playback/IDlnaDtcpPlaybackModel';
import * as apid from '../../../api';
import { OperatorFinishEncodeInfo } from '../event/IOperatorEncodeEvent';
import { ImportJobId, ImportJobStatus } from '../operator/recorded/IImportJobManageModel';
import { ImportWatchStatus } from '../operator/recorded/IImportWatchManageModel';
import type { HeavyAnalysisBenchmarkStatus } from '../recorded/analysis/HeavyAnalysisManageModel';
import type { HeavyAnalysisKind } from '../recorded/analysis/HeavyAnalysisGate';
import {
    AddVideoFileOption,
    ImportedExternalRecordedFileOption,
    UploadedVideoFileOption,
} from '../operator/recorded/IRecordedManageModel';
import {
    SeriesAnalyzeResult,
    SeriesBackfillOption,
    SeriesBackfillResult,
} from '../operator/series/ISeriesBackfillManageModel';
import { SeriesRepairOption, SeriesRepairStatus } from '../operator/series/ISeriesRepairManageModel';
import {
    SeriesQualityInspectionOption,
    SeriesQualityInspectionStatus,
} from '../operator/series/ISeriesQualityInspectionManageModel';

export interface IPCReservationManageModel {
    getBroadcastStatus(): Promise<apid.BroadcastStatus>;
    add(option: apid.ManualReserveOption): Promise<apid.AddedReserve>;
    update(reserveId: apid.ReserveId): Promise<void>;
    updateRule(ruleId: apid.RuleId): Promise<void>;
    updateAll(isUntilComplete: boolean): Promise<void>;
    cancel(reserveId: apid.ReserveId): Promise<void>;
    removeSkip(reserveId: apid.ReserveId): Promise<void>;
    removeOverlap(reserveId: apid.ReserveId): Promise<void>;
    edit(reserveId: apid.ReserveId, option: apid.EditManualReserveOption): Promise<void>;
    clean(): Promise<void>;
}

export interface IPCRecordedManageModel {
    delete(recordedId: apid.RecordedId): Promise<void>;
    updateVideoFileSize(videoFileId: apid.VideoFileId): Promise<void>;
    addVideoFile(option: AddVideoFileOption): Promise<apid.VideoFileId>;
    splitRecordedService(recordedId: apid.RecordedId, serviceId: number): Promise<apid.RecordedId>;
    selectRecordedService(recordedId: apid.RecordedId, serviceId: number): Promise<void>;
    startContinuationMerge(recordedId: number, sessionId: number): Promise<apid.ContinuationMergeStatus>;
    getContinuationMergeStatus(recordedId: number, sessionId: number): Promise<apid.ContinuationMergeStatus | null>;
    addUploadedVideoFile(option: UploadedVideoFileOption): Promise<apid.RecordedId>;
    createNewRecorded(option: apid.CreateNewRecordedOption): Promise<apid.RecordedId>;
    deleteVideoFile(videoFileId: apid.VideoFileId, isIgnoreProtection?: boolean): Promise<void>;
    deleteEncodedOriginal(sourceVideoFileId: apid.VideoFileId, outputVideoFileId: apid.VideoFileId): Promise<void>;
    changeProtect(recordedId: apid.RecordedId, isProtect: boolean): Promise<void>;
    getCleanupInfo(): Promise<apid.RecordedCleanupInfo>;
    videoFileCleanup(): Promise<void>;
    dropLogFileCleanup(): Promise<void>;
    startImportJob(items: ImportedExternalRecordedFileOption[]): Promise<ImportJobId>;
    getImportJobStatus(jobId: ImportJobId): Promise<ImportJobStatus | null>;
    retryImportJob(jobId: ImportJobId): Promise<ImportJobId | null>;
    getImportWatchStatus(): Promise<ImportWatchStatus>;
    scanImportWatch(): Promise<boolean>;
}

export interface IPCRecordedTagManageModel {
    create(name: string, color: string, parentId?: number | null): Promise<apid.RecordedTagId>;
    update(tagId: apid.RecordedTagId, name: string, color: string, parentId?: number | null): Promise<void>;
    setRelation(tagId: apid.RecordedTagId, recordedId: apid.RecordedId): Promise<void>;
    delete(tagId: apid.RecordedTagId): Promise<void>;
    deleteRelation(tagId: apid.RecordedTagId, recordedId: apid.RecordedId): Promise<void>;
}

export interface IPCRecordingManageModel {
    resetTimer(): void;
}

export interface IPCRuleManageModel {
    add(rule: apid.AddRuleOption): Promise<apid.RuleId>;
    update(rule: apid.Rule): Promise<void>;
    enable(ruleId: apid.RuleId): Promise<void>;
    disable(ruleId: apid.RuleId): Promise<void>;
    delete(ruleId: apid.RuleId): Promise<void>;
    deletes(ruleIds: apid.RuleId[]): Promise<apid.RuleId[]>;
}

export interface IPCThumbnailManageModel {
    regenerate(): Promise<void>;
    regenerateRecorded(recordedId: apid.RecordedId, profile?: 'fast' | 'balanced' | 'quality'): Promise<void>;
    replaceRecorded(recordedId: apid.RecordedId, videoFileId: apid.VideoFileId): Promise<void>;
    fileCleanup(): Promise<void>;
    add(recordedId: apid.RecordedId): Promise<void>;
    delete(thumbnailId: apid.ThumbnailId): Promise<void>;
}

export interface IPCCmDetectionManageModel {
    add(videoFileId: apid.VideoFileId): Promise<void>;
}

export interface IPCOperatorEncodeEvent {
    emitFinishEncode(info: OperatorFinishEncodeInfo): Promise<void>;
}

export interface IPCSeriesManageModel {
    startBackfill(option: SeriesBackfillOption): Promise<SeriesBackfillResult>;
    getBackfillStatus(): Promise<SeriesBackfillResult>;
    cancelBackfill(): Promise<void>;
    analyze(recordedId: apid.RecordedId): Promise<SeriesAnalyzeResult>;
    // 放送回コメントの修復 (旧データの移し替え)
    startCommentRepair(option: apid.SeriesCommentRepairOption): Promise<apid.SeriesCommentRepairStatus>;
    getCommentRepairStatus(): Promise<apid.SeriesCommentRepairStatus>;
    cancelCommentRepair(): Promise<void>;
    rollbackCommentRepair(runId: string): Promise<apid.SeriesCommentRepairRun>;
    // 自動メタデータ修復 (SERIES-04)
    startRepair(option: SeriesRepairOption): Promise<SeriesRepairStatus>;
    getRepairStatus(): Promise<SeriesRepairStatus>;
    cancelRepair(): Promise<void>;
    // 録画品質の自動検査 (SERIES-05)
    startQualityInspection(option: SeriesQualityInspectionOption): Promise<SeriesQualityInspectionStatus>;
    getQualityInspectionStatus(): Promise<SeriesQualityInspectionStatus>;
    cancelQualityInspection(): Promise<void>;
}

export interface IPCHeavyAnalysisManageModel {
    startBenchmark(kind: HeavyAnalysisKind, recordedId: apid.RecordedId): Promise<HeavyAnalysisBenchmarkStatus>;
    getBenchmarkStatus(jobId: string): Promise<HeavyAnalysisBenchmarkStatus | null>;
}

export interface IPCAppSettingManageModel {
    /**
     * システム設定が更新されたことを Operator プロセスへ通知する (§6.3, fire-and-forget)。
     * 録画中の処理には影響を与えない
     * @param keys: 変更されたトップレベルキーの一覧
     */
    notifyChanged(keys: string[]): void;
}

export interface IPCUpdateManageModel {
    getStatus(): Promise<apid.UpdateStatus>;
    check(): Promise<apid.UpdateStatus>;
    run(option: apid.RunUpdateOption): Promise<apid.UpdateJob>;
    getJob(): Promise<apid.UpdateJob>;
    restart(): Promise<apid.UpdateRestartResult>;
}

export interface IPCProgramReminderManageModel {
    refresh(): Promise<void>;
}
export interface IPowerManageModel {
    cancel(): Promise<void>;
}

export interface IPCTransferModel {
    preview(option: unknown): Promise<unknown>;
    create(option: unknown): Promise<number[]>;
    cancel(jobId: number): Promise<void>;
    retry(jobId: number): Promise<void>;
    resume(jobId: number): Promise<void>;
    resolve(jobId: number, action: 'complete' | 'fail'): Promise<void>;
    startReceive(interfaceAddress: string): Promise<unknown>;
    stopReceive(): Promise<{ stopped: boolean }>;
    getReceiveStatus(): Promise<unknown>;
}

export interface IPCDlnaModel {
    getPlaybackResource(deviceId: number, itemId: number, resourceIndex: number): Promise<DlnaPlaybackResource>;
    getPlaybackAvailability(deviceId: number, itemId: number): Promise<DlnaPlaybackAvailability | null>;
    startDtcpPlayback(option: DlnaDtcpPlaybackStartOption): Promise<void>;
    stopDtcpPlayback(playbackId: string): Promise<boolean>;
    getStatus(): Promise<DlnaStatus>;
    discoverNow(): Promise<DlnaDiscoverResult>;
    syncDevice(deviceId: number): Promise<DlnaSyncResult>;
    registerDevice(location: string): Promise<DlnaRegisterDeviceResult>;
}

export default interface IIPCClient {
    acquireRecordingFileReference(videoFileId?: number): Promise<() => Promise<void>>;
    getRetiredRecordingReferences(): Promise<{ all: boolean; recordedIds: number[]; journalUnavailable?: boolean }>;
    reserveation: IPCReservationManageModel;
    recorded: IPCRecordedManageModel;
    recordedTag: IPCRecordedTagManageModel;
    recording: IPCRecordingManageModel;
    rule: IPCRuleManageModel;
    thumbnail: IPCThumbnailManageModel;
    cmDetection: IPCCmDetectionManageModel;
    encodeEvent: IPCOperatorEncodeEvent;
    series: IPCSeriesManageModel;
    heavyAnalysis: IPCHeavyAnalysisManageModel;
    appSetting: IPCAppSettingManageModel;
    update: IPCUpdateManageModel;
    reminder: IPCProgramReminderManageModel;
    power: IPowerManageModel;
    dlna: IPCDlnaModel;
    transfer: IPCTransferModel;
}
