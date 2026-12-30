import type { QueryRunner } from 'typeorm';
import type { OutboxFinish } from '../service/encode/AutoEncodeHandoff';
import RecordingContinuationIndex from '../../db/entities/RecordingContinuationIndex';
import { RecordingContinuationPlan, ContinuationIdentity } from '../operator/recording/RecordingContinuationPlan';
import StorageRecoveryReceipt from '../../db/entities/StorageRecoveryReceipt';
import StorageRecoveryRepublishReceipt from '../../db/entities/StorageRecoveryRepublishReceipt';
import { RecoveryEvidence } from '../operator/storage/StorageRecoveryEvidence';
import * as apid from '../../../api';
import Recorded from '../../db/entities/Recorded';

export interface RecordedColumnOption {
    isNeedVideoFiles: boolean;
    isNeedThumbnails: boolean;
    isNeedsDropLog: boolean;
    isNeedTags: boolean;
}

export interface FindAllOption extends apid.GetRecordedOption {
    isRecording?: boolean;
}

// シリーズ化バックフィル (S11 §11.1) 用の軽量な録画行
export interface SeriesBackfillCandidateRow {
    id: number;
    name: string;
    channelId: number;
    startAt: number;
}

// 自動メタデータ修復 (SERIES-04) の候補行。話数・放送回が欠落しているか、未確定のまま残っている録画
export interface SeriesRepairCandidateRow {
    id: number;
    name: string;
    channelId: number;
    startAt: number;
}

// 自動メタデータ修復の候補の絞り込み
export interface SeriesRepairFilter {
    // true の場合、再試行待ち (nextAttemptAt の前) の録画も対象にする (手動の部分実行用)。
    // 'excluded' (対象外) だけは常に除く
    ignoreBackoff?: boolean;
    // 指定した場合、これらのシリーズにリンク済みの録画だけを対象にする (空配列は対象なし)
    seriesIds?: number[];
    // 現在時刻 (ms)。再試行待ちの判定に使う
    now: number;
}

// シリーズ化バックフィルの対象絞り込み
export interface SeriesBackfillFilter {
    // true の場合、まだシリーズへリンクされていない録画だけを対象にする
    onlyUnlinked?: boolean;
    // true の場合、再試行待ちキューに登録された録画だけを対象にする
    pendingOnly?: boolean;
    // この id 未満の録画は対象外にする (直近 N 件だけを対象にする際の下限)
    minId?: number;
    // 指定した場合、これらのシリーズにリンク済みの録画だけを対象にする
    // (シリーズ単位の再解析。空配列を渡した場合は対象なし)
    seriesIds?: number[];
    // true の場合、話数・サブタイトル・放送回が欠けた録画と未確定キューの録画だけを対象にする (自動メタデータ修復)。
    // 手動確定・手動紐付けは除く。再試行待ち (修復状態の nextAttemptAt より前) の録画は ignoreBackoff でない限り除く
    repairIncompleteOnly?: boolean;
    // repairIncompleteOnly の再試行待ち判定に使う現在時刻 (ms)
    now?: number;
    // true の場合、再試行待ちの録画も対象にする (repairIncompleteOnly のときだけ使う。'excluded' は常に除く)
    ignoreBackoff?: boolean;
}

/**
 * TS 解析で放送局が特定できたときに書き戻す値
 */
export interface RecordedChannelUpdateValues {
    channelId?: apid.ChannelId;
    channelName?: string;
    halfWidthChannelName?: string;
}

export interface RecordedResultUpdateValues {
    recordingStatus: 'completed' | 'partial' | 'failed' | 'canceled';
    endReason: string | null;
}

/**
 * TS 解析から補完する番組情報 (未設定の項目だけを埋める用途)
 */
export interface RecordedProgramUpdateValues {
    name?: string;
    halfWidthName?: string;
    description?: string;
    halfWidthDescription?: string;
    extended?: string;
    halfWidthExtended?: string;
    // ジャンルは上書き更新で「TS 側の組数が減った分を消す」ために null を許す
    genre1?: number | null;
    subGenre1?: number | null;
    genre2?: number | null;
    subGenre2?: number | null;
    genre3?: number | null;
    subGenre3?: number | null;
    videoType?: string;
    videoResolution?: string;
    videoStreamContent?: number;
    videoComponentType?: number;
    audioSamplingRate?: number;
    audioComponentType?: number;
}

/**
 * DLNA MediaServer が公開する録画ファイル 1 件 (VideoFile 単位)
 */
export interface DlnaVideoFileRow {
    videoFileId: number;
    parentDirectoryName: string;
    filePath: string;
    size: number;
    videoCodec: string | null;
    width: number | null;
    height: number | null;
    recordedId: number;
    name: string;
    startAt: number;
    // 録画時間 (ミリ秒)
    durationMs: number;
    channelId: number;
    channelName: string | null;
    // 番組情報 (テレビの詳細表示用)
    description: string | null;
    extended: string | null;
    genre1: number | null;
    // 録画に紐付くポスター系サムネイルの id (無ければ null)
    thumbnailId: number | null;
}

export interface DlnaVideoFileFilter {
    // 指定したシリーズにリンクされた録画だけ
    seriesId?: number;
    // 指定した放送局の録画だけ
    channelId?: number;
}

export interface DlnaSeriesFolderRow {
    seriesId: number;
    title: string;
    count: number;
}

export interface DlnaChannelFolderRow {
    channelId: number;
    name: string | null;
    count: number;
}

export interface DlnaThumbnailRow {
    filePath: string;
    format: string;
}

export default interface IRecordedDB {
    findPendingStoragePublications(afterId: number, limit: number): Promise<Recorded[]>;
    countPendingStoragePublications(): Promise<number>;
    commitStoragePublication(
        recordedId: number,
        videoFileId: number,
        oldPath: string,
        destinationName: string,
        destinationPath: string,
        size: number,
        evidence: RecoveryEvidence,
    ): Promise<void>;
    commitStorageRepublish(receipt: StorageRecoveryReceipt, evidence: RecoveryEvidence): Promise<void>;
    findStorageRecoveryRepublishReceipts(): Promise<StorageRecoveryRepublishReceipt[]>;
    findStorageRecoveryRepublishReceipt(receiptId: number): Promise<StorageRecoveryRepublishReceipt | null>;
    countStorageRecoveryReceipts(): Promise<number>;
    planRecordingContinuation(plan: RecordingContinuationPlan): Promise<void>;
    openRecordingContinuation(plan: RecordingContinuationPlan, identity: ContinuationIdentity): Promise<void>;
    closeRecordingContinuation(
        plan: RecordingContinuationPlan,
        identity: ContinuationIdentity,
        size: number,
    ): Promise<void>;
    findRecordingContinuation(recordedId: number, sessionId?: number): Promise<RecordingContinuationIndex | null>;
    findContinuationReserveIds(): Promise<number[]>;
    findRecordingContinuations(recordedId: number, sessionId: number): Promise<RecordingContinuationIndex[]>;
    findStorageRecoveryReceipts(): Promise<StorageRecoveryReceipt[]>;
    findStorageRecoveryReceipt(id: number): Promise<StorageRecoveryReceipt | null>;
    findStorageRecoveryReviewReceipt(): Promise<StorageRecoveryReceipt | null>;
    beginStorageRecoveryReclaim(receipt: StorageRecoveryReceipt, startedAt: number): Promise<void>;
    reviewStorageRecoveryReclaim(
        receipt: StorageRecoveryReceipt,
        mode: 'retained' | 'missing',
        reviewedAt: number,
    ): Promise<void>;
    finishStorageRecoveryReclaim(receipt: StorageRecoveryReceipt, startedAt: number, finishedAt: number): Promise<void>;
    /**
     * DLNA 公開対象の VideoFile を startAt 降順で一定件数ずつ取得する。
     * 対象: 録画完了 (completed / partial / 旧データの null) の録画に紐付く VideoFile。録画中・失敗は含めない
     * @param filter: DlnaVideoFileFilter
     * @param offset: number
     * @param limit: number
     * @return Promise<DlnaVideoFileRow[]>
     */
    findDlnaVideoFilePage(filter: DlnaVideoFileFilter, offset: number, limit: number): Promise<DlnaVideoFileRow[]>;
    /**
     * findDlnaVideoFilePage と同じ対象の件数
     * @param filter: DlnaVideoFileFilter
     * @return Promise<number>
     */
    countDlnaVideoFiles(filter: DlnaVideoFileFilter): Promise<number>;
    /**
     * 公開対象の VideoFile を 1 件引く。対象外・存在しない場合は null
     * @param videoFileId: number
     * @return Promise<DlnaVideoFileRow | null>
     */
    findDlnaVideoFile(videoFileId: number): Promise<DlnaVideoFileRow | null>;
    /**
     * シリーズ別フォルダ (公開対象の録画が 1 件以上あるシリーズ) をタイトル昇順で取得する
     * @param offset: number
     * @param limit: number
     * @return Promise<DlnaSeriesFolderRow[]>
     */
    findDlnaSeriesFolderPage(offset: number, limit: number): Promise<DlnaSeriesFolderRow[]>;
    countDlnaSeriesFolders(): Promise<number>;
    /**
     * 公開対象の録画が 1 件以上あるシリーズのタイトル。無ければ null
     * @param seriesId: number
     * @return Promise<string | null>
     */
    findDlnaSeriesFolderTitle(seriesId: number): Promise<string | null>;
    /**
     * 局別フォルダ (公開対象の録画が 1 件以上ある放送局) を放送局 ID 昇順で取得する
     * @param offset: number
     * @param limit: number
     * @return Promise<DlnaChannelFolderRow[]>
     */
    findDlnaChannelFolderPage(offset: number, limit: number): Promise<DlnaChannelFolderRow[]>;
    countDlnaChannelFolders(): Promise<number>;
    /**
     * 公開対象の録画が 1 件以上ある放送局の名前。無ければ undefined
     * @param channelId: number
     * @return Promise<string | null | undefined> 名前が無い局は null、対象外は undefined
     */
    findDlnaChannelFolderName(channelId: number): Promise<string | null | undefined>;
    /**
     * 公開対象の録画に紐付くサムネイルを 1 件引く (対象外・存在しない場合は null)
     * @param thumbnailId: number
     * @return Promise<DlnaThumbnailRow | null>
     */
    findDlnaThumbnail(thumbnailId: number): Promise<DlnaThumbnailRow | null>;
    restore(items: Recorded[], queryRunner?: QueryRunner): Promise<void>;
    insertOnce(recorded: Recorded): Promise<apid.RecordedId>;
    updateOnce(recorded: Recorded): Promise<void>;
    updateChannel(recordedId: apid.RecordedId, values: RecordedChannelUpdateValues): Promise<void>;
    updateRecordingResult(recordedId: apid.RecordedId, values: RecordedResultUpdateValues): Promise<void>;
    updateProgramInfo(recordedId: apid.RecordedId, values: RecordedProgramUpdateValues): Promise<void>;
    updateRecordedServiceId(recordedId: apid.RecordedId, serviceId: number): Promise<void>;
    finishWithAutoEncode(input: OutboxFinish): Promise<void>;
    holdAutoEncodeForReview(input: OutboxFinish): Promise<void>;
    autoEncodeHoldsFile(recordedId: number, videoFileId: number): Promise<boolean>;
    discardAutoEncodeForFile(recordedId: number, videoFileId: number): Promise<void>;
    autoEncodeStatus(): Promise<apid.AutoEncodeStatus>;
    autoEncodeBusy(): Promise<boolean>;
    autoEncodeHold(recordedId?: number): Promise<boolean>;
    releaseAutoEncodeSource(recordedId: number, sourceId: number): Promise<void>;
    discardAutoEncode(recordedId: number): Promise<void>;
    removeRecording(recordedId: apid.RecordedId): Promise<void>;
    removeDropLogFileId(dropLogFileId: apid.DropLogFileId): Promise<void>;
    updateDropLogFileId(recordedId: apid.RecordedId, dropLogFileId: apid.DropLogFileId): Promise<void>;
    removeRuleId(ruleId: apid.RuleId): Promise<void>;
    changeProtect(recordedId: apid.RecordedId, isProtect: boolean): Promise<void>;
    deleteOnce(recordedId: apid.RecordedId): Promise<void>;
    deleteRecordedWithRelatedData(recordedId: apid.RecordedId, dropLogFileId: apid.DropLogFileId | null): Promise<void>;
    findId(recordedId: apid.RecordedId): Promise<Recorded | null>;
    findIds(
        recordedIds: apid.RecordedId[],
        columnOption?: RecordedColumnOption,
        isReverse?: boolean,
    ): Promise<Recorded[]>;
    findProgramIds(programIds: apid.ProgramId[]): Promise<Recorded[]>;
    findAll(option: FindAllOption, columnOption: RecordedColumnOption): Promise<[Recorded[], number]>;
    findDuplicateCandidates(channelId: apid.ChannelId, startAt: number, toleranceMs: number): Promise<Recorded[]>;
    findChannelList(): Promise<apid.RecordedChannelListItem[]>;
    findGenreList(): Promise<apid.RecordedGenreListItem[]>;
    findOld(excludeIds?: number[]): Promise<Recorded | null>;
    findReserveId(reserveId: apid.ReserveId): Promise<Recorded[]>;

    /**
     * シリーズ化バックフィル用に録画を id 昇順でチャンク取得する (録画中のものは除く)
     * @param afterId: number この id より大きいものを対象とする
     * @param limit: number
     * @param filter: SeriesBackfillFilter 対象の絞り込み条件
     * @return Promise<SeriesBackfillCandidateRow[]>
     */
    findForSeriesBackfill(
        afterId: number,
        limit: number,
        filter?: SeriesBackfillFilter,
    ): Promise<SeriesBackfillCandidateRow[]>;

    /**
     * シリーズ化バックフィルの残件数を取得する
     * @param afterId: number この id より大きいものを対象とする
     * @param filter: SeriesBackfillFilter 対象の絞り込み条件
     * @return Promise<number>
     */
    countForSeriesBackfill(afterId: number, filter?: SeriesBackfillFilter): Promise<number>;

    /**
     * 自動メタデータ修復の候補を id 昇順でチャンク取得する。
     * 話数・サブタイトル・放送回が欠落したリンク済み録画、未確定キューの録画 (リンク無し) だけを返す。
     * 手動確定・手動紐付けの録画は除く。再試行待ち (修復状態の nextAttemptAt より前) の録画は filter.ignoreBackoff 以外で除く
     * @param afterId: number この id より大きいものを対象とする
     * @param limit: number
     * @param filter: SeriesRepairFilter
     * @return Promise<SeriesRepairCandidateRow[]>
     */
    findForSeriesRepair(
        afterId: number,
        limit: number,
        filter: SeriesRepairFilter,
    ): Promise<SeriesRepairCandidateRow[]>;

    /**
     * 自動メタデータ修復の候補の件数を数える (findForSeriesRepair と同じ条件)
     * @param afterId: number
     * @param filter: SeriesRepairFilter
     * @return Promise<number>
     */
    countForSeriesRepair(afterId: number, filter: SeriesRepairFilter): Promise<number>;

    /**
     * 直近 (id 降順) の録画 count 件のうち、最も小さい id を返す (バックフィルの対象下限)
     * @param count: number
     * @return Promise<number> 対象が無い場合は 0
     */
    findSeriesBackfillFloorId(count: number): Promise<number>;
}
