import { inject, injectable } from 'inversify';
import * as fs from 'fs';
import { mkdirp } from 'mkdirp';
import * as path from 'path';
import { pipeline } from 'node:stream/promises';
import * as apid from '../../../../api';
import DropLogFile from '../../../db/entities/DropLogFile';
import Recorded from '../../../db/entities/Recorded';
import Thumbnail from '../../../db/entities/Thumbnail';
import VideoFile from '../../../db/entities/VideoFile';
import FileUtil from '../../../util/FileUtil';
import CmDetectionFileUtil from '../../../util/CmDetectionFileUtil';
import ChapterFileUtil from '../../../util/ChapterFileUtil';
import StrUtil from '../../../util/StrUtil';
import IVideoUtil from '../../api/video/IVideoUtil';
import IChannelDB from '../../db/IChannelDB';
import IDropLogFileDB from '../../db/IDropLogFileDB';
import IRecordedDB from '../../db/IRecordedDB';
import IRecordedHistoryDB from '../../db/IRecordedHistoryDB';
import IThumbnailDB from '../../db/IThumbnailDB';
import IVideoFileDB from '../../db/IVideoFileDB';
import IWatchHistoryDB from '../../db/IWatchHistoryDB';
import IRecordedEvent from '../../event/IRecordedEvent';
import IConfigFile from '../../IConfigFile';
import IConfiguration from '../../IConfiguration';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IRecordingManageModel from '../recording/IRecordingManageModel';
import { isStorageDeletionCandidate } from '../storage/StorageDeletionPolicy';
import { stageDeletion, restoreDeletion, hasStagedSibling, parseStagedFile } from './StagedFileDeletion';
import { recordingFileReferences } from '../storage/RecordingFileReferences';
import { withLocalRecordingReference } from '../storage/LocalRecordingReference';
import { canRemoveOriginalAfterEncode } from '../../video/EncodeOriginalRemovalPolicy';
import { assertUnsharedManagedPath, assertUnsharedPhysicalPath } from '../storage/ManagedVideoPathGuard';
import { transferRecordingFile } from '../recording/RecordingFileTransfer';
import { mergeRecordingContinuations, mergeSourceIdentity, MergeSource } from '../recording/RecordingContinuationMerge';
import {
    continuationFileName,
    continuationOrdinal,
    parseContinuationIdentity,
    parseContinuationPlan,
} from '../recording/RecordingContinuationPlan';
import { inspectRecordingContinuation } from '../recording/RecordingContinuationInspection';
import { parseRecoveryEvidence, recoveryPath, parseRepublishHistories } from '../storage/StorageRecoveryEvidence';
import { assertStorageMount, resolveStorageDirectory } from '../storage/StorageMountGuard';
import ImportPathValidator from '../../recorded/import/ImportPathValidator';
import IRecordedManageModel, {
    AddVideoFileOption,
    ImportedExternalRecordedFileOption,
    ImportedExternalRecordedFileContext,
    ImportedExternalRecordedFileResult,
    UploadedVideoFileOption,
} from './IRecordedManageModel';
import IRecordingUtilModel from '../recording/IRecordingUtilModel';
import ITsInfoAnalyzer, { TsInfo } from '../../recorded/ts/ITsInfoAnalyzer';
import IVideoFileAnalyzeModel from '../../video/IVideoFileAnalyzeModel';
import {
    buildImportedVideoFilePathIndex,
    getImportProgramId,
    ImportedVideoFilePath,
    matchImportDuplicate,
    normalizeImportFilePath,
} from '../../../util/ImportDuplicateMatcher';
import { isImportTsFile } from '../../../util/ImportTsFileExtension';
import TsServiceFilter from '../../../util/TsServiceFilter';

@injectable()
class RecordedManageModel implements IRecordedManageModel {
    private static readonly DUPLICATE_TOLERANCE_MS = 5 * 60 * 1000;

    private mutationInProgress = false;
    private continuationMerge: apid.ContinuationMergeStatus | null = null;
    private log: ILogger;
    private config: IConfigFile;
    private configuration: IConfiguration;
    private recordedDB: IRecordedDB;
    private channelDB: IChannelDB;
    private videoFileDB: IVideoFileDB;
    private dropLogFileDB: IDropLogFileDB;
    private recordedHistoryDB: IRecordedHistoryDB;
    private watchHistoryDB: IWatchHistoryDB;
    private recordingManageModel: IRecordingManageModel;
    private recordedEvent: IRecordedEvent;
    private videoUtil: IVideoUtil;
    private recordingUtilModel: IRecordingUtilModel;
    private tsInfoAnalyzer: ITsInfoAnalyzer;
    private videoFileAnalyzeModel: IVideoFileAnalyzeModel;

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('IRecordedDB') recordedDB: IRecordedDB,
        @inject('IChannelDB') channelDB: IChannelDB,
        @inject('IVideoFileDB') videoFileDB: IVideoFileDB,
        // サムネイルの DB 削除は recordedDB のトランザクションに含めるが、DI の引数順は互換のため維持する
        @inject('IThumbnailDB') _thumbnailDB: IThumbnailDB,
        @inject('IDropLogFileDB') dropLogFileDB: IDropLogFileDB,
        @inject('IRecordedHistoryDB') recordedHistoryDB: IRecordedHistoryDB,
        @inject('IWatchHistoryDB') watchHistoryDB: IWatchHistoryDB,
        @inject('IRecordingManageModel')
        recordingManageModel: IRecordingManageModel,
        @inject('IRecordedEvent') recordedEvent: IRecordedEvent,
        @inject('IVideoUtil') videoUtil: IVideoUtil,
        @inject('IRecordingUtilModel') recordingUtilModel: IRecordingUtilModel,
        @inject('ITsInfoAnalyzer') tsInfoAnalyzer: ITsInfoAnalyzer,
        @inject('IVideoFileAnalyzeModel') videoFileAnalyzeModel: IVideoFileAnalyzeModel,
    ) {
        this.log = logger.getLogger();
        this.config = configuration.getConfig();
        this.configuration = configuration;
        this.recordedDB = recordedDB;
        this.channelDB = channelDB;
        this.videoFileDB = videoFileDB;
        this.dropLogFileDB = dropLogFileDB;
        this.recordedHistoryDB = recordedHistoryDB;
        this.watchHistoryDB = watchHistoryDB;
        this.recordingManageModel = recordingManageModel;
        this.recordedEvent = recordedEvent;
        this.videoUtil = videoUtil;
        this.recordingUtilModel = recordingUtilModel;
        this.tsInfoAnalyzer = tsInfoAnalyzer;
        this.videoFileAnalyzeModel = videoFileAnalyzeModel;
    }

    /**
     * 指定した録画情報と各種ファイルを削除する
     * @param recordedId: RecordedId
     * @param isIgnoreProtection: boolean
     * @return Promise<void>
     */
    public async deleteForStorage(recordedId: apid.RecordedId, canDelete: () => Promise<boolean>): Promise<void> {
        await this.delete(recordedId, false, { canDelete });
    }

    private async assertVideoStorage(video: VideoFile): Promise<void> {
        const config = this.configuration.getConfig();
        const dir = resolveStorageDirectory(config, video.parentDirectoryName);
        if (dir !== undefined) await assertStorageMount(dir, config.recording?.storageProbeTimeoutMs);
    }

    private async mutateFiles<T>(operation: () => Promise<T>): Promise<T> {
        if (this.mutationInProgress) throw new Error('RecordedFileMutationBusy');
        this.mutationInProgress = true;
        try {
            return await operation();
        } finally {
            this.mutationInProgress = false;
        }
    }

    public async delete(
        recordedId: apid.RecordedId,
        isIgnoreProtection: boolean = false,
        storageGuard?: { canDelete: () => Promise<boolean> },
    ): Promise<void> {
        await this.mutateFiles(() =>
            recordingFileReferences.exclusively(
                recordedId,
                () => this.deleteInner(recordedId, isIgnoreProtection, storageGuard),
                { userRequest: storageGuard === undefined },
            ),
        );
    }

    private async deleteInner(
        recordedId: apid.RecordedId,
        isIgnoreProtection: boolean = false,
        storageGuard?: { canDelete: () => Promise<boolean> },
    ): Promise<void> {
        this.log.system.info(`delete recorded: ${recordedId}`);
        const recorded = await this.recordedDB.findId(recordedId);
        if (recorded === null) {
            this.log.system.warn(`${recordedId} is null`);
            throw new Error('RecordedIdIsNotFound');
        }

        // 自動整理は依頼が残る録画を消さない。利用者の削除は従来どおり通し、依頼を破棄する。
        if (storageGuard && (await this.recordedDB.autoEncodeHold?.(recordedId)))
            throw new Error('AutoEncodeSourceHeld');
        if (recorded.endReason === 'storage-segmented') throw new Error('RecordingContinuationRequiresReview');
        if (storageGuard && (!isStorageDeletionCandidate(recorded) || !(await storageGuard.canDelete()))) {
            throw new Error('StorageDeletionNotSafe');
        }

        // プロテクトチェック
        if (!storageGuard && (recorded.isProtected !== true || isIgnoreProtection === true)) {
            await this.recordedDB.discardAutoEncode?.(recordedId);
        }
        if (recorded.isProtected === true) {
            this.log.system.warn(`${recordedId} is protected`);
            throw new Error('RecordedIsProtected');
        }

        // 録画中なら停止
        if (
            isIgnoreProtection === false &&
            recorded.isRecording === true &&
            recorded.reserveId !== null &&
            this.recordingManageModel.hasReserve(recorded.reserveId) === true
        ) {
            this.log.system.info(
                `cancel recording by recorded manager reserveId: ${recorded.reserveId} recordedId: ${recorded.id}`,
            );
            await this.recordingManageModel.cancel(recorded.reserveId, true);
        }

        const hasThumbnails = typeof recorded.thumbnails !== 'undefined' && recorded.thumbnails.length > 0;
        const hasVideoFiles = typeof recorded.videoFiles !== 'undefined' && recorded.videoFiles.length > 0;

        const stagedFiles: Array<{ originalPath: string; stagedPath: string }> = [];
        let stageIndex = 0;
        const stageFile = async (filePath: string): Promise<void> => {
            const stagedPath = RecordedManageModel.createStagedFilePath(filePath, recordedId, stageIndex++);
            if (await stageDeletion(filePath, stagedPath)) {
                stagedFiles.push({ originalPath: filePath, stagedPath });
            } else if (await hasStagedSibling(filePath)) {
                throw new Error('RecordedDeletionStagePending');
            }
        };
        const rollbackStagedFiles = async (): Promise<void> => {
            for (const stagedFile of stagedFiles.reverse()) {
                try {
                    await restoreDeletion(stagedFile.stagedPath, stagedFile.originalPath);
                } catch (rollbackErr) {
                    this.log.system.error(`failed to rollback staged file: ${stagedFile.originalPath}`);
                    this.log.system.error(rollbackErr);
                }
            }
        };

        // DB 失敗時に実ファイルを失わないよう、同一 filesystem 内へ退避
        try {
            if (hasThumbnails === true && typeof recorded.thumbnails !== 'undefined') {
                for (const t of recorded.thumbnails) {
                    const filePath = this.getThumbnailPath(t);
                    this.log.system.info(`delete: ${filePath}`);
                    await stageFile(filePath);
                }
            }

            // C2 scene tiles are recording-owned sidecars and follow the same staged-delete rollback path.
            const thumbnailRoot = this.config.thumbnailStorageRoot || this.config.thumbnail;
            for (const fileName of [`${recordedId}.tile.webp`, `${recordedId}.tile.json`]) {
                const filePath = path.join(thumbnailRoot, fileName);
                // タイルは無いのが普通 (未生成・生成失敗) なので、あるものだけ退避する
                const exists = await fs.promises.access(filePath).then(
                    () => true,
                    () => false,
                );
                if (exists === false) continue;
                this.log.system.info(`delete scene tile sidecar: ${filePath}`);
                await stageFile(filePath);
            }

            // 録画ファイル実ファイル削除 (register モードで取り込んだ外部ファイルは実ファイルを削除せず登録解除のみ行う)
            if (hasVideoFiles === true && typeof recorded.videoFiles !== 'undefined') {
                const paths = recorded.videoFiles.some(v => v.isExternalFile !== true)
                    ? await this.videoFileDB.findAll()
                    : [];
                for (const v of recorded.videoFiles) {
                    if (v.isExternalFile === true) {
                        this.log.system.info(`skip deleting external file (register mode): video file id ${v.id}`);
                        continue;
                    }

                    let filePath: string | null;
                    try {
                        filePath = await this.videoUtil.getFullFilePathFromId(v.id);
                        if (filePath === null) {
                            throw new Error('GetVideoFilePathError');
                        }
                    } catch (err: any) {
                        // パスが解決できない録画は実ファイルを退避できないが、ここで中断すると
                        // 壊れたレコードを二度と消せなくなる。DB 側の削除は続け、実ファイルは残す
                        this.log.system.error(`get video file path error: ${v.id}`);
                        this.log.system.error(err);
                        this.log.system.error(v);
                        continue;
                    }

                    await this.assertVideoStorage(v);
                    await assertUnsharedPhysicalPath(
                        paths,
                        this.videoUtil,
                        filePath,
                        v.id,
                        this.config.recording?.storageProbeTimeoutMs,
                    );
                    this.log.system.info(`delete: ${filePath}`);
                    await stageFile(filePath);
                    for (const sidecarPath of CmDetectionFileUtil.getOwnedSidecarPaths(filePath)) {
                        await stageFile(sidecarPath);
                    }
                }
            }

            // ドロップログファイル削除処理
            if (typeof recorded.dropLogFile !== 'undefined' && recorded.dropLogFile !== null) {
                const filePath = this.getDropLogFilePath(recorded.dropLogFile);
                this.log.system.info(`delete: ${filePath}`);
                await stageFile(filePath);
            }
        } catch (err) {
            await rollbackStagedFiles();
            throw err;
        }

        try {
            if (
                storageGuard &&
                (!(await storageGuard.canDelete()) ||
                    !isStorageDeletionCandidate(await this.recordedDB.findId(recordedId)))
            ) {
                throw new Error('StorageDeletionNotSafe');
            }
            await this.recordedDB.deleteRecordedWithRelatedData(recordedId, recorded.dropLogFile?.id ?? null);
        } catch (err) {
            await rollbackStagedFiles();
            throw err;
        }

        // ここまで来れば DB 上の録画は消えている。退避ファイルの後始末に失敗しても
        // 削除自体は成立しているので、イベントを発行してから要清掃として知らせる
        let cleanupFailed = false;
        for (const stagedFile of stagedFiles) {
            try {
                await FileUtil.unlink(stagedFile.stagedPath);
            } catch (cleanupErr) {
                this.log.system.error(`recorded delete cleanup required: ${stagedFile.stagedPath}`);
                this.log.system.error(cleanupErr);
                cleanupFailed = true;
            }
        }

        this.log.system.info(`successful delete recorded: ${recordedId}`);

        // イベント発行
        this.recordedEvent.emitDeleteRecorded(recorded);

        if (cleanupFailed === true) {
            throw new Error('RecordedDeleteCleanupRequired');
        }
    }

    /**
     * サムネイルファイルパス取得
     * @param thumbnail: Thumbnail
     * @return string
     */
    private getThumbnailPath(thumbnail: Thumbnail): string {
        return path.join(this.config.thumbnailStorageRoot || this.config.thumbnail, thumbnail.filePath);
    }

    /**
     * ドロップログファイルパス取得
     * @param dropLogFile: DropLogFile
     * @return string
     */
    private getDropLogFilePath(dropLogFile: DropLogFile): string {
        return path.join(this.config.dropLog, dropLogFile.filePath);
    }

    /**
     * 指定されて video file id のファイルサイズを更新する
     * @param videoFileId: apid.VideoFileId
     * @return Promise<void>;
     */
    public async updateVideoFileSize(videoFileId: apid.VideoFileId): Promise<void> {
        this.log.system.info(`update video file size: ${videoFileId}`);

        const filePath = await this.videoUtil.getFullFilePathFromId(videoFileId);
        if (filePath === null) {
            this.log.system.error(`video file is not found: ${videoFileId}`);
            throw new Error('VideoFileIsNotFound');
        }

        const fileSize = await FileUtil.getFileSize(filePath);

        await this.videoFileDB.updateSize(videoFileId, fileSize);

        this.recordedEvent.emitUpdateVideoFileSize(videoFileId);
    }

    /**
     * option で指定されたビデオファイルを追加する
     * @param option: AddVideoFileOption
     * @return Promise<apid.VideoFileId>
     */
    public async startContinuationMerge(recordedId: number, sessionId: number): Promise<apid.ContinuationMergeStatus> {
        const config = this.configuration.getConfig();
        if (
            config.recording?.storageContinuationMergeEnabled !== true ||
            process.platform === 'win32' ||
            !recordingFileReferences.isAvailable()
        )
            throw new Error('ContinuationMergeDisabled');
        if (![recordedId, sessionId].every(id => Number.isSafeInteger(id) && id > 0))
            throw new Error('InvalidContinuationMergeId');
        if (this.continuationMerge?.state === 'running') throw new Error('ContinuationMergeBusy');
        const release = recordingFileReferences.tryExclusive(recordedId);
        if (release === null) throw new Error('RecordingFileReferenceBusy');
        const status: apid.ContinuationMergeStatus = { recordedId, sessionId, state: 'running', startedAt: Date.now() };
        this.continuationMerge = status;
        // Operator内の明示ジョブ。実終了まで排他と電源/cleanup抑止を維持する。
        void (async () => {
            try {
                const result = await this.mergeContinuationInner(config, recordedId, sessionId);
                Object.assign(status, { state: 'completed', videoFileId: result, endedAt: Date.now() });
            } catch (err) {
                this.log.system.error(`continuation merge failed: ${recordedId}: ${String(err)}`);
                Object.assign(status, { state: 'failed', error: 'ContinuationMergeFailed', endedAt: Date.now() });
            } finally {
                release();
            }
        })();
        return { ...status };
    }

    public async getContinuationMergeStatus(
        recordedId: number,
        sessionId: number,
    ): Promise<apid.ContinuationMergeStatus | null> {
        const status = this.continuationMerge;
        return status?.recordedId === recordedId && status.sessionId === sessionId ? { ...status } : null;
    }

    private async mergeContinuationInner(config: IConfigFile, recordedId: number, sessionId: number): Promise<number> {
        const recorded = await this.recordedDB.findId(recordedId);
        if (
            !recorded ||
            recorded.isRecording !== false ||
            recorded.endReason !== 'storage-segmented' ||
            recorded.videoFiles?.length !== 1 ||
            recorded.videoFiles[0].type !== 'ts' ||
            recorded.videoFiles[0].isExternalFile !== false
        )
            throw new Error('ContinuationMergeRecordedUnavailable');
        const primary = recorded.videoFiles[0];
        const rows = await this.recordedDB.findRecordingContinuations(recordedId, sessionId);
        if (rows.length === 0 || rows.length > 7 || rows.some(r => r.state !== 'closed'))
            throw new Error('ContinuationMergeUnconfirmedSegments');
        const plans = rows.map(row => parseContinuationPlan(row.planJson));
        const first = plans[0];
        const primaryDir = resolveStorageDirectory(config, primary.parentDirectoryName);
        const destination = resolveStorageDirectory(config, first.destinationName);
        if (
            !primaryDir?.mountMarker ||
            !destination?.mountMarker ||
            first.primaryDevice === undefined ||
            first.primaryInode === undefined
        )
            throw new Error('ContinuationMergePrimaryUnconfirmed');
        await assertStorageMount(primaryDir, config.recording?.storageProbeTimeoutMs);
        const primaryPath = await this.videoUtil.getFullFilePathFromId(primary.id);
        if (primaryPath === null) throw new Error('ContinuationMergePrimaryUnconfirmed');
        const primaryReal = await fs.promises.realpath(primaryPath);
        const identity = mergeSourceIdentity(await fs.promises.lstat(primaryPath));
        if (identity.device !== first.primaryDevice || identity.inode !== first.primaryInode)
            throw new Error('ContinuationMergePrimaryChanged');
        const sources: MergeSource[] = [{ filePath: primaryReal, identity, dir: primaryDir }];
        for (const [i, row] of rows.entries()) {
            const plan = plans[i];
            if (
                row.segmentNo !== i + 2 ||
                continuationOrdinal(plan) !== i + 2 ||
                row.recordedId !== recordedId ||
                row.sessionId !== sessionId ||
                plan.recordedId !== recordedId ||
                plan.sessionId !== sessionId ||
                plan.videoFileId !== primary.id ||
                plan.primaryDevice !== first.primaryDevice ||
                plan.primaryInode !== first.primaryInode ||
                plan.reserveId !== first.reserveId ||
                plan.destinationName !== first.destinationName ||
                plan.root !== first.root ||
                plan.rootDevice !== first.rootDevice ||
                plan.rootInode !== first.rootInode ||
                plan.marker !== first.marker
            )
                throw new Error('ContinuationMergeIndexChanged');
            if (
                (await inspectRecordingContinuation(row, config, config.recording?.storageProbeTimeoutMs)) !== 'present'
            )
                throw new Error('ContinuationMergeUnconfirmedSegments');
            const filePath = path.join(plan.root, plan.folder, continuationFileName(plan));
            const stat = mergeSourceIdentity(await fs.promises.lstat(filePath));
            const expected = parseContinuationIdentity(row.identityJson ?? '');
            if (
                stat.device !== expected.device ||
                stat.inode !== expected.inode ||
                stat.size !== Number(row.observedSize)
            )
                throw new Error('ContinuationMergeSourceChanged');
            sources.push({ dir: destination, filePath, identity: stat });
        }
        const fingerprint = (c: IConfigFile): string =>
            JSON.stringify([
                c.recorded,
                c.recordedTmp,
                c.recording?.storageTmpMountMarker,
                c.recording?.storageContinuationMergeEnabled,
                c.ffmpeg,
                c.ffprobe,
            ]);
        const initial = fingerprint(config);
        const result = await mergeRecordingContinuations(config, recordedId, sources, destination);
        return this.mutateFiles(async () => {
            if (fingerprint(this.configuration.getConfig()) !== initial)
                throw new Error('ContinuationMergeConfigurationChanged');
            const current = await this.recordedDB.findId(recordedId);
            const latest = await this.recordedDB.findRecordingContinuations(recordedId, sessionId);
            if (
                !current ||
                current.isRecording !== false ||
                current.endReason !== 'storage-segmented' ||
                current.videoFiles?.length !== 1 ||
                current.videoFiles[0].id !== primary.id ||
                JSON.stringify(latest) !== JSON.stringify(rows)
            )
                throw new Error('ContinuationMergeOwnerChanged');
            await assertStorageMount(destination, config.recording?.storageProbeTimeoutMs);
            const output = path.join(destination.path, result.relativePath);
            if (
                (await fs.promises.realpath(output)) !== result.filePath ||
                JSON.stringify(mergeSourceIdentity(await fs.promises.lstat(output))) !== JSON.stringify(result.identity)
            )
                throw new Error('ContinuationMergeOutputChanged');
            // 元TS・断片・partial markerは変更しない。派生MKVを別画質として登録する。
            return this.addVideoFileInner({
                recordedId,
                parentDirectoryName: destination.name,
                filePath: result.relativePath,
                type: 'encoded',
                name: '分割保全統合（映像・音声のみ／欠落あり）',
            });
        });
    }

    public async addVideoFile(option: AddVideoFileOption): Promise<apid.VideoFileId> {
        return this.mutateFiles(() => this.addVideoFileShared(option));
    }

    /**
     * 全サービス TS からサービス ID の PSI/ES だけを切り出し、独立した録画として登録する。
     * 利用者からファイルパスを受け取らず、元ファイルは recordedId に紐づく VideoFile から解決する。
     */
    public async splitRecordedService(recordedId: apid.RecordedId, serviceId: number): Promise<apid.RecordedId> {
        if (!Number.isSafeInteger(serviceId) || serviceId < 1 || serviceId > 0xffff) {
            throw new Error('RecordedServiceIdIsInvalid');
        }

        // 数 GB のコピー中に削除 (空き容量の自動整理を含む) を止めないよう、ファイル操作の排他は登録の間だけ取る。
        // 元ファイルは share で保持し、出力は O_EXCL で作るので二重実行でも上書きしない
        return (async () => {
            const release = recordingFileReferences.share(recordedId);
            let outputPath: string | null = null;
            let outputCreated = false;
            let preserveOutputForRecovery = false;
            let childRecordedId: apid.RecordedId | null = null;
            try {
                const recorded = await this.recordedDB.findId(recordedId);
                if (recorded === null) throw new Error('RecordedIdIsNotFound');
                if (
                    recorded.recordAllServices !== true ||
                    recorded.isRecording === true ||
                    recorded.endReason === 'storage-segmented'
                ) {
                    throw new Error('RecordedServiceSplitIsNotAllowed');
                }

                const sourceVideo = (await this.videoFileDB.findRecordedId(recordedId)).find(
                    video => video.type === 'ts',
                );
                if (sourceVideo === undefined) throw new Error('RecordedTsIsNotFound');
                await this.assertVideoStorage(sourceVideo);
                const sourcePath = this.videoUtil.getFullFilePathFromVideoFile(sourceVideo);
                if (sourcePath === null) throw new Error('VideoFileIsNotFound');

                const parentPath = this.videoUtil.getParentDirPath(sourceVideo.parentDirectoryName);
                if (parentPath === null) throw new Error('ParentDirectoryIsNull');
                const sourceDirectory = path.dirname(sourcePath);
                const relativeDirectory = path.relative(path.resolve(parentPath), sourceDirectory);
                if (
                    relativeDirectory === '..' ||
                    relativeDirectory.startsWith('..' + path.sep) ||
                    path.isAbsolute(relativeDirectory)
                ) {
                    throw new Error('RecordingDestinationOutsideRoot');
                }

                const sourceBase = path.parse(sourceVideo.filePath).name;
                const suffix = `.service-${serviceId}-${sourceVideo.id}`;
                const extension = path.extname(sourceVideo.filePath) || '.ts';
                const relativeOutputPath = path.join(
                    path.dirname(sourceVideo.filePath),
                    `${sourceBase}${suffix}${extension}`,
                );
                outputPath = path.resolve(parentPath, relativeOutputPath);
                const relativeOutput = path.relative(path.resolve(parentPath), outputPath);
                if (
                    relativeOutput === '..' ||
                    relativeOutput.startsWith('..' + path.sep) ||
                    path.isAbsolute(relativeOutput)
                ) {
                    throw new Error('RecordingDestinationOutsideRoot');
                }

                // 録画先を満杯にして実行中の録画を失敗させないよう、元ファイル分と余裕を残せるときだけ始める
                const [sourceStat, volume] = await Promise.all([
                    fs.promises.stat(sourcePath),
                    fs.promises.statfs(sourceDirectory),
                ]);
                if (volume.bavail * volume.bsize < sourceStat.size + 1024 * 1024 * 1024) {
                    throw new Error('RecordedServiceSplitDiskSpaceIsNotEnough');
                }

                // O_EXCL で作り、既存ファイルを決して上書きしない
                const outputHandle = await fs.promises.open(outputPath, 'wx');
                outputCreated = true;
                await pipeline(
                    fs.createReadStream(sourcePath),
                    // 切り出し後も局・番組・時刻の解析ができるよう SI を残す。
                    // 配信とドロップ検査のフィルターには既定の除外動作を保つ。
                    new TsServiceFilter(serviceId, true, true),
                    fs.createWriteStream(outputPath, { fd: outputHandle.fd, autoClose: true }),
                );

                const tsInfo = await this.tsInfoAnalyzer.analyze(outputPath, { expectedServiceId: serviceId });
                if (tsInfo.serviceId !== serviceId || tsInfo.networkId === null) throw new Error('TsInfoAnalyzeError');
                const channel = await this.channelDB.findNetworkIdAndServiceId(tsInfo.networkId, serviceId);
                // 臨時サービスは EPG 更新で Channel 行が作られていないことがある。
                // channelId は networkId * 100000 + serviceId の既存規則で復元する。
                const channelId = channel?.id ?? tsInfo.networkId * 100000 + serviceId;
                if (!Number.isSafeInteger(channelId) || channelId < 1) throw new Error('TsInfoAnalyzeError');

                const startAt = tsInfo.eventStartAt ?? recorded.startAt;
                const endAt =
                    tsInfo.eventStartAt !== null && tsInfo.eventDuration !== null
                        ? tsInfo.eventStartAt + tsInfo.eventDuration * 1000
                        : recorded.endAt;
                if (!Number.isSafeInteger(startAt) || !Number.isSafeInteger(endAt) || endAt <= startAt) {
                    throw new Error('TsInfoAnalyzeError');
                }
                const createOption: apid.CreateNewRecordedOption = {
                    channelId,
                    startAt,
                    endAt,
                    name: tsInfo.eventName?.trim() || recorded.name,
                    programId: getImportProgramId(tsInfo) ?? undefined,
                    ruleId: recorded.ruleId ?? undefined,
                    description: tsInfo.eventDescription ?? undefined,
                    extended: tsInfo.eventExtended ?? undefined,
                };
                RecordedManageModel.applyTsInfoToCreateOption(createOption, tsInfo);

                const registeredPath = relativeOutputPath;
                await this.mutateFiles(async () => {
                    childRecordedId = await this.createNewRecorded(createOption);
                    await this.addVideoFileShared({
                        recordedId: childRecordedId,
                        parentDirectoryName: sourceVideo.parentDirectoryName,
                        filePath: registeredPath,
                        type: 'ts',
                        name: `サービス ${serviceId} 切り出し`,
                    });
                });
                return childRecordedId as unknown as apid.RecordedId;
            } catch (err) {
                if (childRecordedId !== null) {
                    await this.recordedDB
                        .deleteRecordedWithRelatedData(childRecordedId, null)
                        .then(() => {
                            const deletedRecorded = new Recorded();
                            deletedRecorded.id = childRecordedId as apid.RecordedId;
                            this.recordedEvent.emitDeleteRecorded(deletedRecorded);
                        })
                        .catch(cleanupErr => {
                            preserveOutputForRecovery = true;
                            this.log.system.error(
                                `failed to remove incomplete service recording ${childRecordedId}: ${String(cleanupErr)}`,
                            );
                        });
                }
                if (outputCreated === true && outputPath !== null && preserveOutputForRecovery === false) {
                    await fs.promises.unlink(outputPath).catch(cleanupErr => {
                        this.log.system.error(
                            `failed to remove incomplete service TS ${outputPath}: ${String(cleanupErr)}`,
                        );
                    });
                }
                throw err;
            } finally {
                release();
            }
        })();
    }

    /** 次回の再生・エンコードで使う全サービス録画の既定サービスを更新する。 */
    public async selectRecordedService(recordedId: apid.RecordedId, serviceId: number): Promise<void> {
        if (!Number.isSafeInteger(serviceId) || serviceId < 1 || serviceId > 0xffff)
            throw new Error('RecordedServiceIdIsInvalid');
        const recorded = await this.recordedDB.findId(recordedId);
        if (recorded === null) throw new Error('RecordedIdIsNotFound');
        if (recorded.recordAllServices !== true || recorded.isRecording === true)
            throw new Error('RecordedServiceSelectionIsNotAllowed');
        await this.recordedDB.updateRecordedServiceId(recordedId, serviceId);
    }

    private async addVideoFileInner(option: AddVideoFileOption): Promise<apid.VideoFileId> {
        this.log.system.info(`add video file: ${option.recordedId} ${option.filePath}`);

        const parentDirPath = this.videoUtil.getParentDirPath(option.parentDirectoryName);
        if (parentDirPath === null) {
            this.log.system.error(`parent directory is null: ${option.parentDirectoryName}`);
            throw new Error('ParentDirectoryIsNull');
        }

        const file = path.resolve(parentDirPath, option.filePath);
        const relative = path.relative(path.resolve(parentDirPath), file);
        if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
            throw new Error('RecordingDestinationOutsideRoot');
        const fileSize = await FileUtil.getFileSize(file);

        const videoFile = new VideoFile();
        videoFile.parentDirectoryName = option.parentDirectoryName;
        videoFile.filePath = option.filePath;
        videoFile.type = option.type;
        videoFile.name = option.name;
        videoFile.size = fileSize;
        videoFile.recordedId = option.recordedId;
        videoFile.isExternalFile = option.isExternalFile === true;

        const newVideoFileId = await this.videoFileDB.insertOnce(videoFile).catch(err => {
            this.log.system.error(`failed to add video: ${option.parentDirectoryName}/${option.filePath}`);
            this.log.system.error(err);
            throw err;
        });

        this.recordedEvent.emitAddVideoFile(newVideoFileId);

        return newVideoFileId;
    }

    /** 出力の登録は cleanup 中でも失敗させない (エンコード結果を失わないため)。 */
    private async addVideoFileShared(option: AddVideoFileOption): Promise<apid.VideoFileId> {
        const release = recordingFileReferences.share(option.recordedId);
        try {
            return await this.addVideoFileInner(option);
        } finally {
            release();
        }
    }

    /**
     * option で指定されたビデオファイルを追加する
     * @param option: UploadedVideoFileInfo
     * @return Promise<void>
     */
    public async addUploadedVideoFile(option: UploadedVideoFileOption): Promise<apid.RecordedId> {
        return withLocalRecordingReference(option.recordedId ?? null, () => this.addUploadedVideoFileInner(option));
    }

    private async addUploadedVideoFileInner(option: UploadedVideoFileOption): Promise<apid.RecordedId> {
        this.log.system.info(`add uploaded file: ${option.recordedId ?? 'auto'}`);

        // recorded id が指定されていない場合は TS を解析して番組情報を作る
        // (放送 TS には放送局・番組名・時刻がすべて入っているため、画面から入力させる必要が無い)
        let recordedId = option.recordedId;
        let isNewRecorded = false;
        if (typeof recordedId === 'undefined') {
            try {
                recordedId = await this.createRecordedFromUploadedTsFile(option);
                isNewRecorded = true;
            } catch (error) {
                await RecordedManageModel.unlinkRejectedUpload(option);
                throw error;
            }
        }

        // 指定された番組情報を取得
        const recorded = await this.recordedDB.findId(recordedId);
        if (recorded === null) {
            await RecordedManageModel.unlinkRejectedUpload(option);
            throw new Error('RecordedIdIsNull');
        }

        // 親ディレクトリ
        const parentDirPath = this.videoUtil.getParentDirPath(option.parentDirectoryName);
        if (parentDirPath === null) {
            this.log.system.error(`parent directory is null: ${option.parentDirectoryName}`);
            await RecordedManageModel.unlinkRejectedUpload(option);
            throw new Error('ParentDirectoryIsNull');
        }

        // サブディレクトリ
        let dirPath = parentDirPath;
        if (typeof option.subDirectory !== 'undefined') {
            dirPath = path.join(
                dirPath,
                await this.recordingUtilModel.formatFilePathString(option.subDirectory, recorded),
            );

            const relative = path.relative(path.resolve(parentDirPath), path.resolve(dirPath));
            if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
                throw new Error('RecordingDestinationOutsideRoot');
            // check dir
            try {
                await FileUtil.stat(dirPath);
            } catch (err: any) {
                // mkdirp directory
                this.log.system.info(`mkdirp: ${dirPath}`);
                await mkdirp(dirPath);
            }
        }

        // アップロードファイルのローカスパスが指定されていれば、そちらのファイル名を使いパスを生成する
        // コピー先のファイルパスを生成する
        let filePath: string | undefined;
        if (typeof option.localFilePath !== 'undefined') {
            const fileName = path.basename(option.localFilePath);
            filePath = await this.getUploadedVideoFilePath(dirPath, fileName);
        } else if (typeof option.fileName !== 'undefined') {
            filePath = await this.getUploadedVideoFilePath(dirPath, option.fileName);
        }

        if (typeof filePath === 'undefined') {
            throw new Error('File path could not be determined');
        }

        const uploadSourcePath = option.localFilePath ?? option.filePath;
        if (typeof uploadSourcePath === 'undefined') {
            throw new Error('File path could not be determined');
        }
        const targetPath = filePath;
        const root = await fs.promises.realpath(parentDirPath);
        const targetParent = await fs.promises.realpath(path.dirname(targetPath));
        const relativeParent = path.relative(root, targetParent);
        if (relativeParent === '..' || relativeParent.startsWith('..' + path.sep) || path.isAbsolute(relativeParent))
            throw new Error('RecordingDestinationOutsideRoot');
        if (recorded.endReason === 'storage-segmented') throw new Error('RecordingContinuationRequiresReview');
        const destinationDir = resolveStorageDirectory(this.configuration.getConfig(), option.parentDirectoryName);
        if (destinationDir === undefined) throw new Error('RecordingStorageUnknown');

        // DB が新しいパスを参照するまで元ファイルは残す (transferRecordingFile)
        let videoFileId: apid.VideoFileId | undefined;
        let isRegistering = false;
        try {
            await this.mutateFiles(async () => {
                const rows = await this.videoFileDB.findAll();
                await assertUnsharedPhysicalPath(
                    rows,
                    this.videoUtil,
                    uploadSourcePath,
                    undefined,
                    this.config.recording?.storageProbeTimeoutMs,
                );
                assertUnsharedManagedPath(rows, this.videoUtil, targetPath);
                await assertStorageMount(destinationDir, this.config.recording?.storageProbeTimeoutMs);
                this.log.system.info(`move file ${uploadSourcePath} -> ${targetPath}`);
                try {
                    await transferRecordingFile(
                        uploadSourcePath,
                        targetPath,
                        async () => {
                            isRegistering = true;
                            await assertStorageMount(destinationDir, this.config.recording?.storageProbeTimeoutMs);
                            videoFileId = await this.addVideoFileInner({
                                recordedId: recordedId!,
                                parentDirectoryName: option.parentDirectoryName,
                                filePath: path.relative(parentDirPath, targetPath),
                                type: option.fileType,
                                name: option.viewName,
                            });
                        },
                        handle =>
                            assertStorageMount(destinationDir, this.config.recording?.storageProbeTimeoutMs, handle),
                    );
                } catch (err) {
                    if (videoFileId !== undefined) {
                        this.log.system.warn(`uploaded source remains after registration: ${uploadSourcePath}`);
                        this.log.system.warn(err);
                    } else if (isRegistering === false) {
                        this.log.system.error('move file error');
                        throw new Error('FileMoveError', { cause: err });
                    } else {
                        throw err;
                    }
                }
            });
            if (videoFileId === undefined) throw new Error('RecordingUploadRegistrationUnconfirmed');
        } catch (err: any) {
            this.log.system.error(
                `uploaded video could not be registered; preserving file for recovery: ${targetPath}`,
            );
            this.log.system.error(err);
            // 自動生成した番組情報は動画が登録できなければ残す意味が無い
            if (isNewRecorded === true && videoFileId === undefined) {
                await this.delete(recordedId, true).catch(() => {});
            }
            throw err;
        }

        // CM検出の判定JSONがある動画だけ、EPGStation所有のチャプターと判定材料も一緒に移動する。
        // 判定 JSON は録画名を書き換えるため、移動元と inode を共有しない。
        const evidencePath = CmDetectionFileUtil.getEvidencePath(uploadSourcePath);
        for (const sidecarPath of CmDetectionFileUtil.getOwnedSidecarPaths(uploadSourcePath)) {
            const isEvidence = sidecarPath === evidencePath;
            const destinationPath = isEvidence
                ? CmDetectionFileUtil.getEvidencePath(targetPath)
                : ChapterFileUtil.getChapterFilePath(targetPath);
            try {
                await FileUtil.copyFileNoReplace(sidecarPath, destinationPath);
                if (isEvidence) {
                    const evidence = JSON.parse(await fs.promises.readFile(destinationPath, 'utf8'));
                    evidence.videoFileName = path.basename(targetPath);
                    await fs.promises.writeFile(destinationPath, JSON.stringify(evidence, null, 2), 'utf8');
                }
                await FileUtil.unlink(sidecarPath);
            } catch (err) {
                this.log.system.warn(`preserve CM detection sidecar: ${sidecarPath}: ${String(err)}`);
            }
        }

        // DB確定後の解析失敗で原本/登録済み動画を消さない。
        // TS の PSI/SI 解析 + ffprobe による実測メタデータの取得 (失敗しても登録は成功のまま)
        try {
            await this.videoFileAnalyzeModel.analyzeAll(videoFileId!);
        } catch (err) {
            this.log.system.warn(`uploaded file analysis failed: ${String(err)}`);
        }

        // 通知
        const needsCreateThumbnail = typeof recorded.thumbnails === 'undefined' || recorded.thumbnails.length === 0;
        this.recordedEvent.emitAddUploadedVideoFile(videoFileId!, needsCreateThumbnail, recordedId);

        return recordedId;
    }

    /**
     * アップロードされた TS ファイルを解析し、番組情報を新規作成する。
     *
     * 放送 TS の PSI/SI には放送局 (SDT/NIT)・番組名・開始時刻・尺・ジャンル (EIT[p/f]) が
     * 入っているため、画面から番組情報を入力させずに登録できる。
     * 解析できなかった場合は番組情報を作れないので例外を投げる
     * @param option: UploadedVideoFileOption
     * @return Promise<apid.RecordedId>
     */
    private async createRecordedFromUploadedTsFile(option: UploadedVideoFileOption): Promise<apid.RecordedId> {
        const filePath = option.localFilePath ?? option.filePath;
        if (typeof filePath === 'undefined') {
            throw new Error('File path could not be determined');
        }

        // 対象判定は fileType ではなく拡張子で行う。
        // tsreplace 系 (映像だけ差し替え済みで出力拡張子は .ts のまま) は fileType が encoded でも
        // PSI/SI を保持しているため、番組情報を取り出せる。
        // 完全な再マルチプレクス (.mp4/.mkv 等) には PSI/SI が無いので画面から入力してもらう
        const name = option.fileName ?? path.basename(filePath);
        if (isImportTsFile(name) === false) {
            throw new Error('RecordedIdIsRequired');
        }

        const tsInfo = await this.tsInfoAnalyzer.analyze(filePath).catch(err => {
            this.log.system.warn(`ts info analyze failed: ${filePath}`);
            this.log.system.warn(err instanceof Error ? err.message : String(err));

            return null;
        });
        if (tsInfo === null) {
            throw new Error('TsInfoAnalyzeError');
        }

        // 放送局は network id + service id での厳密な引き当てだけを使う (取り違えると実況や番組表がずれる)
        const channel =
            tsInfo.networkId === null || tsInfo.serviceId === null
                ? null
                : await this.channelDB.findNetworkIdAndServiceId(tsInfo.networkId, tsInfo.serviceId).catch(() => null);
        if (channel === null) {
            throw new Error('ChannelIsNotFound');
        }

        const baseName = path.parse(name).name;
        const startAt = tsInfo.eventStartAt ?? tsInfo.firstTdtAt;
        if (startAt === null) {
            throw new Error('StartAtIsNotFound');
        }

        // 番組長が取れない場合は実測尺で補う
        let endAt: number;
        if (tsInfo.eventDuration !== null) {
            endAt = startAt + tsInfo.eventDuration * 1000;
        } else {
            const info = await this.videoUtil.getInfo(filePath);
            endAt = startAt + Math.max(1000, Math.round(info.duration * 1000));
        }

        const createOption: apid.CreateNewRecordedOption = {
            channelId: channel.id,
            startAt: startAt,
            endAt: endAt,
            name: tsInfo.eventName ?? baseName,
        };
        RecordedManageModel.applyTsInfoToCreateOption(createOption, tsInfo);

        this.log.system.info(`create recorded from ts: ${createOption.name} (${channel.name})`);

        return await this.createNewRecorded(createOption);
    }

    /**
     * TS 解析結果 (EIT[p/f]) の番組情報を新規録画作成オプションへ写す。
     *
     * EPGStation で録画した番組は Mirakurun の番組情報から概要・詳細・ジャンル 3 組・
     * 映像音声情報まで入るため、取り込み・アップロードでも同じ項目を埋めて表示差を無くす
     * @param createOption: apid.CreateNewRecordedOption 書き込み先
     * @param tsInfo: TsInfo TS 解析結果
     */
    private static applyTsInfoToCreateOption(createOption: apid.CreateNewRecordedOption, tsInfo: TsInfo): void {
        const programId = getImportProgramId(tsInfo);
        if (programId !== null) {
            createOption.programId = programId;
        }
        if (tsInfo.eventDescription !== null) {
            createOption.description = tsInfo.eventDescription;
        }
        if (tsInfo.eventExtended !== null) {
            createOption.extended = tsInfo.eventExtended;
        }

        // ジャンルは EIT の content_descriptor に最大 3 組載る
        const genreKeys: Array<['genre1' | 'genre2' | 'genre3', 'subGenre1' | 'subGenre2' | 'subGenre3']> = [
            ['genre1', 'subGenre1'],
            ['genre2', 'subGenre2'],
            ['genre3', 'subGenre3'],
        ];
        genreKeys.forEach(([genreKey, subGenreKey], i) => {
            const genre = tsInfo.genres[i];
            if (typeof genre === 'undefined') {
                return;
            }
            createOption[genreKey] = genre.lv1;
            createOption[subGenreKey] = genre.lv2;
        });

        if (tsInfo.videoType !== null) {
            createOption.videoType = tsInfo.videoType as apid.ProgramVideoType;
        }
        if (tsInfo.videoResolution !== null) {
            createOption.videoResolution = tsInfo.videoResolution as apid.ProgramVideoResolution;
        }
        if (tsInfo.videoStreamContent !== null) {
            createOption.videoStreamContent = tsInfo.videoStreamContent;
        }
        if (tsInfo.videoComponentType !== null) {
            createOption.videoComponentType = tsInfo.videoComponentType;
        }
        if (tsInfo.audioSamplingRate !== null) {
            createOption.audioSamplingRate = tsInfo.audioSamplingRate as apid.ProgramAudioSamplingRate;
        }
        if (tsInfo.audioComponentType !== null) {
            createOption.audioComponentType = tsInfo.audioComponentType;
        }
    }

    /** 事前検証で拒否した multipart 一時ファイルだけを削除する。 */
    private static async unlinkRejectedUpload(option: UploadedVideoFileOption): Promise<void> {
        if (option.localFilePath === undefined && option.filePath !== undefined) {
            await FileUtil.unlink(option.filePath).catch(() => {});
        }
    }

    /**
     * アップロードファイルの file path を取得する
     * @param dir: directory
     * @param fileName: file name
     * @param conflict: 同名ファイルがあった場合カウントされる
     * @return string
     */
    private async getUploadedVideoFilePath(dir: string, fileName: string, conflict: number = 0): Promise<string> {
        if (path.basename(fileName) !== fileName || fileName === '.' || fileName === '..')
            throw new Error('InvalidUploadFileName');
        if (conflict > 1000) throw new Error('UploadFilenameExhausted');
        const extname = path.extname(fileName);
        const name = fileName.slice(0, fileName.length - extname.length);
        const count = conflict > 0 ? `(${conflict})` : '';

        const filePath = path.join(dir, `${name}${count}${extname}`);

        try {
            // 同盟のファイルが存在するか確認
            await FileUtil.stat(filePath);

            return this.getUploadedVideoFilePath(dir, fileName, conflict + 1);
        } catch (err: any) {
            if (err?.code !== 'ENOENT') throw err;
            return filePath;
        }
    }

    /**
     * 外部録画ファイル (EDCB 等) を取り込む
     * localFilePath は必ず IConfigFile.importDirs 配下の実パス (シンボリックリンク解決後) であることを検証したうえで処理する
     * @param options: ImportedExternalRecordedFileOption[]
     * @return Promise<ImportedExternalRecordedFileResult[]>
     */
    public async importExternalRecordedFiles(
        options: ImportedExternalRecordedFileOption[],
        context?: ImportedExternalRecordedFileContext,
    ): Promise<ImportedExternalRecordedFileResult[]> {
        // 取り込みフォルダーは GUI で変えると再起動なしで変わるため、構築時のコピーではなく現在の値を読む
        const importDirs =
            typeof this.configuration.getImportDirs === 'function'
                ? this.configuration.getImportDirs()
                : (this.config.importDirs ?? []);
        const results: ImportedExternalRecordedFileResult[] = [];
        // 登録済みパスはバッチまたはジョブの先頭で 1 回だけ集める
        const importedPathSet =
            typeof context === 'undefined'
                ? await this.getImportedVideoFilePathSet()
                : (context.importedPathSet ??= await this.getImportedVideoFilePathSet());

        for (const option of options) {
            let recordedId: apid.RecordedId | null = null;
            let isNewRecorded = false;

            try {
                // パス検証 (importDirs 外・シンボリックリンク経由の脱出・.. トラバーサルを拒否する)
                const resolved = await ImportPathValidator.resolveImportTargetPath(option.localFilePath, importDirs);
                if (typeof option.subDirectory !== 'undefined') {
                    ImportPathValidator.validateSubDirectory(option.subDirectory);
                }

                const stats = await FileUtil.stat(resolved.realPath);
                if (stats.isFile() === false) {
                    throw new Error('ExternalFileIsNotFile');
                }

                // register モードで同じ実ファイルを再登録しない。move モードからの再呼び出しも防ぐ。
                const normalizedRealPath = normalizeImportFilePath(resolved.realPath);
                if (importedPathSet.has(normalizedRealPath)) {
                    results.push({ localFilePath: option.localFilePath, imported: false, skipped: true });
                    continue;
                }

                const parsed = path.parse(resolved.realPath);
                // 未指定 = サーバの判定に任せる (強い一致なら既存番組へ追加、それ以外は新規作成)
                const duplicateAction = option.duplicateAction;

                // 重複としてスキップする場合は動画情報の解析すら行わず早期リターンする (ffprobe のコスト削減)
                if (duplicateAction === 'skip') {
                    results.push({ localFilePath: option.localFilePath, imported: false, skipped: true });
                    continue;
                }

                // TS の PSI/SI から放送局・番組情報を取り出す (ファイル名や program.txt の推定より正確)
                const tsInfo = await this.analyzeTsInfoForImport(
                    resolved.realPath,
                    await this.resolveExpectedServiceId(option.channelId),
                );

                const startAt =
                    typeof option.startAt === 'number'
                        ? option.startAt
                        : (tsInfo?.eventStartAt ?? Math.floor(stats.mtimeMs));
                const name =
                    typeof option.name === 'string' && option.name.length > 0
                        ? option.name
                        : (tsInfo?.eventName ?? parsed.name);

                const channelId = await this.resolveImportChannelId(option, tsInfo);
                const duplicateCandidates =
                    typeof this.recordedDB.findDuplicateCandidates === 'function'
                        ? await this.recordedDB.findDuplicateCandidates(
                              channelId,
                              startAt,
                              RecordedManageModel.DUPLICATE_TOLERANCE_MS,
                          )
                        : [];
                const duplicateMatch = matchImportDuplicate(
                    { channelId, startAt, name, tsInfo },
                    duplicateCandidates,
                    RecordedManageModel.DUPLICATE_TOLERANCE_MS,
                );

                let endAt = option.endAt;
                if (typeof endAt !== 'number') {
                    if (tsInfo !== null && tsInfo.eventDuration !== null) {
                        endAt = startAt + tsInfo.eventDuration * 1000;
                    } else {
                        const info = await this.videoUtil.getInfo(resolved.realPath);
                        endAt = startAt + Math.max(1000, Math.round(info.duration * 1000));
                    }
                }

                if (duplicateAction === 'add' && typeof option.duplicateRecordedId === 'number') {
                    // 画面で明示された追加先を最優先する (強い一致の自動判定で別の番組へ付け替えない)
                    recordedId = option.duplicateRecordedId;
                } else if (typeof duplicateAction === 'undefined' && duplicateMatch.matchedRecordedId !== null) {
                    // 強い一致は番組行を増やさず、既存番組へソースだけ追加する。
                    // 利用者が明示的に newRecorded を選んだ場合は従わない
                    recordedId = duplicateMatch.matchedRecordedId;
                } else {
                    const createOption: apid.CreateNewRecordedOption = {
                        channelId,
                        startAt,
                        endAt,
                        name,
                    };
                    if (typeof option.ruleId === 'number') {
                        createOption.ruleId = option.ruleId;
                    }
                    // 番組の概要・詳細・ジャンル・映像音声情報は画面から指定できないため、TS から取れた値をそのまま使う
                    if (tsInfo !== null) {
                        RecordedManageModel.applyTsInfoToCreateOption(createOption, tsInfo);
                    }
                    // 画面から指定されたジャンルは TS 由来の値より優先する
                    if (typeof option.genre1 === 'number') {
                        createOption.genre1 = option.genre1;
                    }
                    if (typeof option.subGenre1 === 'number') {
                        createOption.subGenre1 = option.subGenre1;
                    }
                    recordedId = await this.createNewRecorded(createOption);
                    isNewRecorded = true;
                }

                const mode = option.mode ?? this.config.importDefaultMode ?? 'register';

                if (mode === 'move') {
                    // 録画ディレクトリへ移動する (既存のアップロード処理を再利用する)
                    await this.addUploadedVideoFile({
                        recordedId,
                        parentDirectoryName: option.parentDirectoryName,
                        subDirectory: option.subDirectory,
                        viewName: parsed.base,
                        fileType: option.fileType,
                        localFilePath: resolved.realPath,
                    });
                } else {
                    // register モード: 実ファイルには一切触れず、importDirs のエントリ名 + 相対パスで登録する
                    const videoFileId = await this.addVideoFile({
                        recordedId,
                        parentDirectoryName: resolved.dirName,
                        filePath: resolved.relativePath,
                        type: option.fileType,
                        name: parsed.base,
                        isExternalFile: true,
                    });

                    // 解析済みの TS 情報を保存し、続けて ffprobe で実測メタデータを取る
                    await this.saveAnalyzedInfo(videoFileId, tsInfo);

                    const recorded = await this.recordedDB.findId(recordedId);
                    const needsCreateThumbnail =
                        recorded === null ||
                        typeof recorded.thumbnails === 'undefined' ||
                        recorded.thumbnails.length === 0;
                    this.recordedEvent.emitAddUploadedVideoFile(videoFileId, needsCreateThumbnail, recordedId);
                }

                // 同じバッチ内で同じファイルが重ねて指定されても二重登録しない
                importedPathSet.add(normalizedRealPath);
                results.push({ localFilePath: option.localFilePath, imported: true, recordedId, name });
            } catch (err: any) {
                // DB応答不明時の破壊的ロールバックは禁止。新規行は手動確認用に保持する。
                if (isNewRecorded === true && recordedId !== null)
                    this.log.system.warn(`preserve import registration for review: ${recordedId}`);
                results.push({
                    localFilePath: option.localFilePath,
                    imported: false,
                    error: err instanceof Error ? err.message : String(err),
                });
            }
        }

        return results;
    }

    /**
     * 取り込み対象ファイルの TS を解析する
     * 解析に失敗しても取り込み自体は続行させたいので、失敗時は null を返す
     * @param filePath: string 実ファイルパス
     * @param expectedServiceId: number | null 取り込み先の放送局の service_id (分かる場合)
     * @return Promise<TsInfo | null>
     */
    private async analyzeTsInfoForImport(filePath: string, expectedServiceId: number | null): Promise<TsInfo | null> {
        // 対象判定は fileType ではなく拡張子で行う。
        // tsreplace 系 (映像だけ差し替え済みで出力拡張子は .ts のまま) は fileType が encoded でも
        // PSI/SI を保持しており、放送局・番組情報と firstTdtAt (実況同期に使う開始時刻) を取り出せる。
        // 完全な再マルチプレクス (.mp4/.mkv 等) には PSI/SI が無いので解析しない
        if (isImportTsFile(filePath) === false) {
            return null;
        }

        try {
            // 全サービス録画の TS は本編・サブチャンネル・ワンセグが同居しており、
            // TS だけからは録画対象サービスを一意に決められないため、分かっている場合は指定する
            return await this.tsInfoAnalyzer.analyze(filePath, {
                expectedServiceId: expectedServiceId ?? undefined,
            });
        } catch (err: any) {
            this.log.system.warn(`ts info analyze failed: ${filePath}`);
            this.log.system.warn(err instanceof Error ? err.message : String(err));

            return null;
        }
    }

    /**
     * 放送局 (channelId) から service_id を求める
     * @param channelId: apid.ChannelId
     * @return Promise<number | null> 引けない場合は null
     */
    private async resolveExpectedServiceId(channelId: apid.ChannelId): Promise<number | null> {
        try {
            const channel = await this.channelDB.findId(channelId);

            return channel === null ? null : channel.serviceId;
        } catch (err: any) {
            return null;
        }
    }

    /**
     * 取り込み先の放送局を決める
     * TS から network id / service id が取れた場合はそちらを優先する
     * (ファイル名の放送局名からの推定より確実なため)
     * @param option: ImportedExternalRecordedFileOption
     * @param tsInfo: TsInfo | null
     * @return Promise<apid.ChannelId>
     */
    private async resolveImportChannelId(
        option: ImportedExternalRecordedFileOption,
        tsInfo: TsInfo | null,
    ): Promise<apid.ChannelId> {
        if (tsInfo === null || tsInfo.networkId === null || tsInfo.serviceId === null) {
            return option.channelId;
        }

        const channel = await this.channelDB
            .findNetworkIdAndServiceId(tsInfo.networkId, tsInfo.serviceId)
            .catch(() => null);

        return channel === null ? option.channelId : channel.id;
    }

    /**
     * 取り込んだビデオファイルの解析結果を保存する
     * 解析済みの TS 情報があればそれを保存し、続けて ffprobe による実測メタデータを取る
     * 取り込み自体は成功しているので、失敗しても例外は投げない
     * @param videoFileId: apid.VideoFileId
     * @param tsInfo: TsInfo | null
     * @return Promise<void>
     */
    private async saveAnalyzedInfo(videoFileId: apid.VideoFileId, tsInfo: TsInfo | null): Promise<void> {
        if (tsInfo !== null) {
            await this.videoFileAnalyzeModel.saveTsInfo(videoFileId, tsInfo).catch(err => {
                this.log.system.warn(`save ts info failed: videoFileId ${videoFileId}`);
                this.log.system.warn(err instanceof Error ? err.message : String(err));
            });
        }

        await this.videoFileAnalyzeModel.analyzeMetadata(videoFileId).catch(err => {
            this.log.system.warn(`video metadata analyze failed: videoFileId ${videoFileId}`);
            this.log.system.warn(err instanceof Error ? err.message : String(err));
        });
    }

    /**
     * 登録済み video_file の比較用パス集合を作る (取り込み 1 バッチにつき 1 回だけ呼ぶ)
     * @return Promise<Set<string>> normalizeImportFilePath() 済みのパス集合
     */
    private async getImportedVideoFilePathSet(): Promise<Set<string>> {
        if (typeof this.videoFileDB.findAll !== 'function') return new Set();

        const files: ImportedVideoFilePath[] = [];
        for (const video of await this.videoFileDB.findAll()) {
            const filePath = this.videoUtil.getFullFilePathFromVideoFile(video);
            if (filePath !== null) {
                files.push({ filePath, videoFileId: video.id, recordedId: video.recordedId });
            }
        }

        return new Set((await buildImportedVideoFilePathIndex(files)).keys());
    }

    /**
     * 録画番組情報を新規作成
     * @param option: apid.CreateNewRecordedOption
     * @return Promise<apid.RecordedId>
     */
    public async createNewRecorded(option: apid.CreateNewRecordedOption): Promise<apid.RecordedId> {
        this.log.system.info('create new recorded');

        const recorded = new Recorded();
        recorded.isRecording = false;
        recorded.isProtected = false;
        if (typeof option.programId !== 'undefined') {
            recorded.programId = option.programId;
        }
        if (typeof option.ruleId !== 'undefined') {
            recorded.ruleId = option.ruleId;
        }
        recorded.channelId = option.channelId;

        // 録画時点の放送局名を保持する (channel テーブルから放送局情報が失われた後の表示用)
        try {
            const channel = await this.channelDB.findId(option.channelId);
            if (channel !== null) {
                recorded.channelName = channel.name;
                recorded.halfWidthChannelName = channel.halfWidthName;
            }
        } catch (err: any) {
            this.log.system.warn(`get channel name error: ${option.channelId}`);
            this.log.system.warn(err);
        }

        recorded.startAt = option.startAt;
        recorded.endAt = option.endAt;
        if (option.startAt - option.endAt >= 0) {
            throw new Error('TimeRangeError');
        }
        recorded.duration = option.endAt - option.startAt;
        recorded.name = StrUtil.toDBStr(option.name);
        recorded.halfWidthName = StrUtil.toHalf(option.name);
        if (typeof option.description !== 'undefined') {
            recorded.description = StrUtil.toDBStr(option.description);
            recorded.halfWidthDescription = StrUtil.toHalf(recorded.description);
        }
        if (typeof option.extended !== 'undefined') {
            recorded.extended = StrUtil.toDBStr(option.extended);
            recorded.halfWidthExtended = StrUtil.toHalf(recorded.extended);
        }
        if (typeof option.genre1 !== 'undefined') {
            recorded.genre1 = option.genre1;
        }
        if (typeof option.subGenre1 !== 'undefined') {
            recorded.subGenre1 = option.subGenre1;
        }
        if (typeof option.genre2 !== 'undefined') {
            recorded.genre2 = option.genre2;
        }
        if (typeof option.subGenre2 !== 'undefined') {
            recorded.subGenre2 = option.subGenre2;
        }
        if (typeof option.genre3 !== 'undefined') {
            recorded.genre3 = option.genre3;
        }
        if (typeof option.subGenre3 !== 'undefined') {
            recorded.subGenre3 = option.subGenre3;
        }
        // 映像・音声情報 (EPGStation で録画した番組と同じ項目を TS 解析からも埋める)
        if (typeof option.videoType !== 'undefined') {
            recorded.videoType = option.videoType;
        }
        if (typeof option.videoResolution !== 'undefined') {
            recorded.videoResolution = option.videoResolution;
        }
        if (typeof option.videoStreamContent !== 'undefined') {
            recorded.videoStreamContent = option.videoStreamContent;
        }
        if (typeof option.videoComponentType !== 'undefined') {
            recorded.videoComponentType = option.videoComponentType;
        }
        if (typeof option.audioSamplingRate !== 'undefined') {
            recorded.audioSamplingRate = option.audioSamplingRate;
        }
        if (typeof option.audioComponentType !== 'undefined') {
            recorded.audioComponentType = option.audioComponentType;
        }

        const recordedId = await this.recordedDB.insertOnce(recorded).catch(err => {
            this.log.system.error(err);
            throw err;
        });

        this.log.system.info(`created new recorded: ${recordedId}`);

        this.recordedEvent.emitCreateNewRecorded(recordedId);

        return recordedId;
    }

    /**
     * 指定された video file id のファイルを削除する
     * @param videoFileId: apid.VideoFileId
     * @param isIgnoreProtection: boolean
     * @return Promise<void>
     */
    public async deleteVideoFile(videoFileId: apid.VideoFileId, isIgnoreProtection: boolean = false): Promise<void> {
        await this.mutateFiles(async () => {
            const video = await this.videoFileDB.findId(videoFileId);
            if (video === null) throw new Error('VideoFileIsNotFound');
            await recordingFileReferences.exclusively(
                video.recordedId,
                async () => {
                    const recorded = await this.recordedDB.findId(video.recordedId);
                    if (
                        recorded !== null &&
                        recorded.endReason !== 'storage-segmented' &&
                        (recorded.isProtected !== true || isIgnoreProtection === true)
                    ) {
                        await this.recordedDB.discardAutoEncodeForFile?.(video.recordedId, videoFileId);
                    }
                    await this.deleteVideoFileInner(videoFileId, isIgnoreProtection, video.recordedId);
                },
                { userRequest: true },
            );
        });
    }

    /** 出力登録後の競合を防ぐため、原本削除と代替出力の再確認を同一排他内で行う。 */
    public async deleteEncodedOriginal(sourceId: number, outputId: number): Promise<void> {
        if (![sourceId, outputId].every(id => Number.isSafeInteger(id) && id > 0) || sourceId === outputId)
            throw new Error('EncodedOriginalRemovalNotSafe');
        await this.mutateFiles(async () => {
            const initial = await this.videoFileDB.findId(sourceId);
            if (initial === null) throw new Error('EncodedOriginalRemovalNotSafe');
            await recordingFileReferences.exclusively(
                initial.recordedId,
                async () => {
                    const [source, output, recorded] = await Promise.all([
                        this.videoFileDB.findId(sourceId),
                        this.videoFileDB.findId(outputId),
                        this.recordedDB.findId(initial.recordedId),
                    ]);
                    if (
                        source === null ||
                        output === null ||
                        recorded === null ||
                        recorded.isRecording !== false ||
                        recorded.isProtected !== false ||
                        source.recordedId !== initial.recordedId ||
                        output.recordedId !== initial.recordedId ||
                        source.isExternalFile !== false ||
                        output.isExternalFile !== false ||
                        output.type !== 'encoded' ||
                        !canRemoveOriginalAfterEncode(
                            { ...source, size: Number(source.size) },
                            { ...output, size: Number(output.size) },
                        )
                    )
                        throw new Error('EncodedOriginalRemovalNotSafe');
                    await this.assertVideoStorage(source);
                    await this.assertVideoStorage(output);
                    const [sourcePath, outputPath] = await Promise.all([
                        this.videoUtil.getFullFilePathFromId(sourceId),
                        this.videoUtil.getFullFilePathFromId(outputId),
                    ]);
                    if (
                        sourcePath === null ||
                        outputPath === null ||
                        path.resolve(sourcePath) === path.resolve(outputPath)
                    )
                        throw new Error('EncodedOriginalRemovalNotSafe');
                    const [a, b] = await Promise.all([fs.promises.lstat(sourcePath), fs.promises.lstat(outputPath)]);
                    if (
                        !a.isFile() ||
                        !b.isFile() ||
                        a.size !== Number(source.size) ||
                        b.size !== Number(output.size) ||
                        (a.dev === b.dev && a.ino === b.ino)
                    )
                        throw new Error('EncodedOriginalRemovalNotSafe');
                    await this.recordedDB.releaseAutoEncodeSource?.(initial.recordedId, sourceId);
                    await this.deleteVideoFileInner(sourceId, false, initial.recordedId);
                },
                { userRequest: true },
            );
        });
    }

    private async deleteVideoFileInner(
        videoFileId: apid.VideoFileId,
        isIgnoreProtection: boolean = false,
        expectedRecordedId?: number,
    ): Promise<void> {
        this.log.system.info(`delete video file: ${videoFileId}`);

        const video = await this.videoFileDB.findId(videoFileId);
        if (video === null) {
            this.log.system.info(`video file is not found: ${videoFileId}`);
            throw new Error('VideoFileIsNotFound');
        }

        if (await this.recordedDB.autoEncodeHoldsFile?.(video.recordedId, videoFileId))
            throw new Error('AutoEncodeSourceHeld');
        if (expectedRecordedId !== undefined && video.recordedId !== expectedRecordedId)
            throw new Error('RecordingFileReferenceBusy');
        // プロテクトがかかっているか確認
        let recorded = await this.recordedDB.findId(video.recordedId);
        if (recorded?.endReason === 'storage-segmented') throw new Error('RecordingContinuationRequiresReview');
        if (isIgnoreProtection === false && recorded !== null && recorded.isProtected === true) {
            this.log.system.warn(`${videoFileId} is protected`);
            throw new Error('RecordedIsProtected');
        }

        // 録画中の場合は録画情報ごと削除
        if (recorded?.isRecording === true) {
            return await this.deleteInner(video.recordedId, false);
        }

        // 録画単位の削除と同じくDB確定前のunlinkを避ける。
        const stagedFiles: Array<{ originalPath: string; stagedPath: string }> = [];
        try {
            if (video.isExternalFile === true) {
                this.log.system.info(`skip deleting external file (register mode): video file id ${videoFileId}`);
            } else {
                await this.assertVideoStorage(video);
                const filePath = await this.videoUtil.getFullFilePathFromId(videoFileId);
                if (filePath !== null) {
                    await assertUnsharedPhysicalPath(
                        await this.videoFileDB.findAll(),
                        this.videoUtil,
                        filePath,
                        video.id,
                        this.config.recording?.storageProbeTimeoutMs,
                    );
                    const files = [filePath, ...CmDetectionFileUtil.getOwnedSidecarPaths(filePath)];
                    for (const [index, originalPath] of files.entries()) {
                        const stagedPath = RecordedManageModel.createStagedFilePath(
                            originalPath,
                            video.recordedId,
                            index,
                        );
                        if (await stageDeletion(originalPath, stagedPath)) {
                            stagedFiles.push({ originalPath, stagedPath });
                        } else if (await hasStagedSibling(originalPath)) {
                            throw new Error('RecordedDeletionStagePending');
                        }
                    }
                }
            }
            await this.videoFileDB.deleteOnce(videoFileId);
        } catch (err) {
            for (const staged of stagedFiles.reverse()) {
                try {
                    await restoreDeletion(staged.stagedPath, staged.originalPath);
                } catch (restoreErr) {
                    this.log.system.error(`failed to rollback staged file: ${staged.originalPath}`);
                    this.log.system.error(restoreErr);
                }
            }
            throw err;
        }
        let cleanupFailed = false;
        for (const staged of stagedFiles) {
            try {
                await FileUtil.unlink(staged.stagedPath);
            } catch (err) {
                cleanupFailed = true;
                this.log.system.error(`recorded delete cleanup required: ${staged.stagedPath}`);
                this.log.system.error(err);
            }
        }

        // DB から視聴履歴情報削除 (孤児レコード防止)
        await this.watchHistoryDB.deleteByVideoFileId(videoFileId).catch(err => {
            this.log.system.error(`failed to delete watch history data: ${videoFileId}`);
            this.log.system.error(err);
        });

        // video に紐付けられていた recorded が空かチェック
        recorded = await this.recordedDB.findId(video.recordedId);
        if (recorded !== null && typeof recorded.videoFiles !== 'undefined' && recorded.videoFiles.length === 0) {
            // 空だったので recorded も削除
            this.log.system.info(`empty video files: ${video.recordedId}`);
            await this.deleteInner(video.recordedId, false);
        } else {
            this.recordedEvent.emitDeleteVideoFile(videoFileId);
        }
        if (cleanupFailed) throw new Error('RecordedDeleteCleanupRequired');
    }

    /**
     * 保護状態を変更する
     * @param recordedId: apid.RecordedId
     * @param isProtect: boolean
     * @return Promise<void>
     */
    public async changeProtect(recordedId: apid.RecordedId, isProtect: boolean): Promise<void> {
        await this.mutateFiles(() =>
            withLocalRecordingReference(recordedId, () => this.changeProtectInner(recordedId, isProtect)),
        );
    }

    private async changeProtectInner(recordedId: apid.RecordedId, isProtect: boolean): Promise<void> {
        this.log.system.info((isProtect === true ? 'set protect' : 'remove protect') + `: ${recordedId}`);

        await this.recordedDB.changeProtect(recordedId, isProtect);
        this.recordedEvent.emitChangeProtect(recordedId, isProtect);
    }

    /**
     * RecordedHistory の保存期間外のデータを削除する
     * @return Promise<void>
     */
    public async historyCleanup(): Promise<void> {
        const date = new Date().getTime() - this.config.recordedHistoryRetentionPeriodDays * 24 * 60 * 60 * 1000;
        await this.recordedHistoryDB.delete(date).catch(err => {
            this.log.system.error('failed to historyCleanup');
            this.log.system.error(err);
        });
    }

    /**
     * DB 未登録の動画実ファイル・ディレクトリと、DB 上に存在するが実ファイルが存在しない video file を洗い出す
     * 実削除は行わない (副作用なし)
     * @return Promise<{ orphanFiles: string[]; orphanDirectories: string[]; missingDBVideoFiles: VideoFile[] }>
     */
    private async scanOrphanVideoFiles(): Promise<{
        orphanFiles: string[];
        orphanDirectories: string[];
        missingDBVideoFiles: VideoFile[];
    }> {
        const videoFiles = await this.videoFileDB.findAll();
        // 復旧証跡の取得失敗や破損時は孤立ファイル削除の判定を行わない。
        const retained = new Set<string>();
        const recoveredVideoIds = new Set<number>();
        const recoveryReceipts = await this.recordedDB.findStorageRecoveryReceipts();
        for (const receipt of recoveryReceipts) {
            const evidence = parseRecoveryEvidence(receipt.evidenceJson);
            if (evidence.recordedId !== receipt.recordedId || evidence.videoFileId !== receipt.videoFileId)
                throw new Error('InvalidStorageRecoveryReceipt');
            recoveredVideoIds.add(evidence.videoFileId);
            retained.add(recoveryPath(evidence.source.root, evidence.source.relativePath));
            retained.add(recoveryPath(evidence.destination.root, evidence.destination.relativePath));
        }

        for (const evidence of parseRepublishHistories(
            recoveryReceipts,
            await this.recordedDB.findStorageRecoveryRepublishReceipts(),
        )) {
            recoveredVideoIds.add(evidence.videoFileId);
            retained.add(recoveryPath(evidence.source.root, evidence.source.relativePath));
            retained.add(recoveryPath(evidence.destination.root, evidence.destination.relativePath));
        }

        // ファイル, ディレクトリ索引生成 & DB 上に存在するが実ファイルが存在しないデータの洗い出し
        const fileIndex: { [filePath: string]: boolean } = {}; // ファイル索引
        const dirIndex: { [dirPath: string]: boolean } = {}; // ディレクトリ索引
        const missingDBVideoFiles: VideoFile[] = [];
        for (const video of videoFiles) {
            const videoFilePath = this.videoUtil.getFullFilePathFromVideoFile(video);
            if (videoFilePath === null) {
                continue;
            }

            fileIndex[path.resolve(videoFilePath)] = true;
            dirIndex[path.resolve(path.dirname(videoFilePath))] = true;
            try {
                await this.assertVideoStorage(video);
                if (
                    !recoveredVideoIds.has(video.id) &&
                    (await this.isFileDefinitelyMissing(videoFilePath)) &&
                    !(await hasStagedSibling(videoFilePath))
                ) {
                    missingDBVideoFiles.push(video);
                }
            } catch (err) {
                this.log.system.warn(`preserve video with unknown storage state: ${video.id}`);
            }
        }

        // 実ファイルリストを取得する
        const list: FileUtil.FileList = {
            files: [],
            directories: [],
        };
        const config = this.configuration.getConfig();
        // マウント確認用ファイルを孤立ファイルとして削除しない。
        for (const r of config.recorded) {
            await assertStorageMount(r, config.recording?.storageProbeTimeoutMs);
            if (r.mountMarker) fileIndex[path.resolve(r.path, r.mountMarker)] = true;
            if (config.recordedTmp && config.recording?.storageTmpMountMarker)
                fileIndex[path.resolve(config.recordedTmp, config.recording.storageTmpMountMarker)] = true;
            const l = await FileUtil.getFileList(r.path);
            Array.prototype.push.apply(list.files, l.files);
            Array.prototype.push.apply(list.directories, l.directories);
            dirIndex[path.resolve(r.path)] = true;
        }
        // ディレクトリ削除時にネストが深いディレクトリから削除するためにソート
        list.directories.sort((dir1, dir2) => {
            return dir2.length - dir1.length;
        });

        // 索引上に存在しないファイル・ディレクトリ (= DB 未登録) を抽出する
        // tmp配下は録画ディレクトリと重なっていても通常cleanupでは削除しない。
        const tmpRoot = config.recordedTmp ? await fs.promises.realpath(config.recordedTmp) : null;
        const insideTmp = (file: string): boolean => {
            if (tmpRoot === null) return false;
            const relative = path.relative(tmpRoot, file);
            return (
                relative === '' ||
                (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
            );
        };
        const orphanFiles: string[] = [];
        for (const file of list.files) {
            if (
                typeof fileIndex[path.resolve(file)] !== 'undefined' ||
                parseStagedFile(file) !== null ||
                /^recovered-\d+-\d+\.(ts|m2ts|mts)$/i.test(path.basename(file))
            )
                continue;
            const real = await fs.promises.realpath(file);
            if (!insideTmp(real) && !retained.has(real)) orphanFiles.push(file);
        }
        const retainedDirectories = new Set<string>();
        for (const file of retained) {
            let dir = path.dirname(file);
            while (!retainedDirectories.has(dir)) {
                retainedDirectories.add(dir);
                const parent = path.dirname(dir);
                if (parent === dir) break;
                dir = parent;
            }
        }
        const orphanDirectories: string[] = [];
        for (const dir of list.directories) {
            if (typeof dirIndex[path.resolve(dir)] !== 'undefined') continue;
            const real = await fs.promises.realpath(dir);
            if (!insideTmp(real) && !retainedDirectories.has(real)) orphanDirectories.push(dir);
        }

        return { orphanFiles, orphanDirectories, missingDBVideoFiles };
    }

    /**
     * DB 未登録のドロップログ実ファイルと、DB 上に存在するが実ファイルが存在しない drop log を洗い出す
     * 実削除は行わない (副作用なし)
     * @return Promise<{ orphanFiles: string[]; missingDBDropLogs: DropLogFile[] }>
     */
    private async scanOrphanDropLogFiles(): Promise<{ orphanFiles: string[]; missingDBDropLogs: DropLogFile[] }> {
        const dropLogs = await this.dropLogFileDB.findAll();

        // ファイル索引生成 & DB 上に存在するが実ファイルが存在しないデータの洗い出し
        const fileIndex: { [filePath: string]: boolean } = {}; // ファイル索引
        const missingDBDropLogs: DropLogFile[] = [];
        for (const dropLog of dropLogs) {
            const filePath = this.getDropLogFilePath(dropLog);

            fileIndex[filePath] = true;
            if ((await this.isFileDefinitelyMissing(filePath)) && !(await hasStagedSibling(filePath))) {
                missingDBDropLogs.push(dropLog);
            }
        }

        // 索引上に存在しないファイル (= DB 未登録) を抽出する
        const list = await FileUtil.getFileList(this.config.dropLog);
        const orphanFiles = list.files.filter(
            file => typeof fileIndex[file] === 'undefined' && parseStagedFile(file) === null,
        );

        return { orphanFiles, missingDBDropLogs };
    }

    /**
     * クリーンアップ (削除) 対象の情報を実削除せずに取得する
     * @return Promise<apid.RecordedCleanupInfo>
     */
    public async getCleanupInfo(): Promise<apid.RecordedCleanupInfo> {
        const { orphanFiles: orphanVideoFiles } = await this.scanOrphanVideoFiles();
        const { orphanFiles: orphanDropLogFiles } = await this.scanOrphanDropLogFiles();

        // 削除候補の動画実ファイルの合計サイズを算出する
        let totalSize = 0;
        for (const file of orphanVideoFiles) {
            try {
                totalSize += await FileUtil.getFileSize(file);
            } catch (err: any) {
                // ファイルサイズが取得できなくても無視する
            }
        }

        return {
            videoFiles: {
                count: orphanVideoFiles.length,
                sampleFilePaths: orphanVideoFiles.slice(0, RecordedManageModel.CLEANUP_INFO_SAMPLE_COUNT),
                totalSize: totalSize,
            },
            dropLogs: {
                count: orphanDropLogFiles.length,
                sampleFilePaths: orphanDropLogFiles.slice(0, RecordedManageModel.CLEANUP_INFO_SAMPLE_COUNT),
            },
        };
    }

    /**
     * DB に登録されていない recorded 下のファイル削除 &  DB に登録されているが存在しない番組情報の削除
     * @return Promise<void>
     */
    public async videoFileCleanup(): Promise<void> {
        const release = recordingFileReferences.tryExclusive();
        if (release === null) throw new Error('RecordingFileReferenceBusy');
        try {
            await this.mutateFiles(() => this.videoFileCleanupInner());
        } finally {
            release();
        }
    }

    private async videoFileCleanupInner(): Promise<void> {
        this.log.system.info('start video files cleanup');

        const { orphanFiles, orphanDirectories, missingDBVideoFiles } = await this.scanOrphanVideoFiles();

        // DB 上に存在するが実ファイルが存在しないデータを削除する
        for (const video of missingDBVideoFiles) {
            await this.deleteVideoFileInner(video.id).catch(() => {});
        }

        // ファイル索引上に存在しないファイルを削除する
        for (const file of orphanFiles) {
            this.log.system.info(`delete file: ${file}`);
            await FileUtil.unlink(file).catch(err => {
                this.log.system.error(`failed to delete file: ${file}`);
                this.log.system.error(err);
            });
        }

        // ディレクトリ索引上に存在しないディレクトリを削除する
        for (const dir of orphanDirectories) {
            this.log.system.info(`delete directory: ${dir}`);
            try {
                // ディレクトリが空かチェック
                if ((await FileUtil.isEmptyDirectory(dir)) === true) {
                    await FileUtil.rmdir(dir);
                } else {
                    this.log.system.warn(`directory is not empty: ${dir}`);
                }
            } catch (err: any) {
                this.log.system.error(`failed to delete directory: ${dir}`);
                this.log.system.error(err);
            }
        }

        // 削除処理が中断されて残った退避ファイルを掃除する
        await this.cleanupStagedFiles();

        this.log.system.info('start video files cleanup completed');
    }

    /**
     * 録画削除が中断されて残った退避ファイル (.<ファイル名>.deleting-<recordedId>-<n>) を削除する
     * @return Promise<void>
     */
    private async cleanupStagedFiles(): Promise<void> {
        const dirs = new Set<string>([this.config.thumbnailStorageRoot || this.config.thumbnail, this.config.dropLog]);
        for (const recordedDir of this.config.recorded) {
            dirs.add(recordedDir.path);
        }

        for (const dir of dirs) {
            let files: string[];
            try {
                files = await FileUtil.readDir(dir);
            } catch (err: any) {
                continue;
            }

            for (const file of files) {
                const filePath = path.join(dir, file);
                const staged = parseStagedFile(filePath);
                if (staged === null) continue;
                // DB commit前のクラッシュ・DB障害では退避原本を保持する。
                try {
                    if ((await this.recordedDB.findId(staged.recordedId)) !== null) {
                        this.log.system.warn(`preserve staged file (recorded exists): ${filePath}`);
                        continue;
                    }
                } catch (err) {
                    this.log.system.warn(`preserve staged file (DB unknown): ${filePath}`);
                    continue;
                }
                const stat = await fs.promises.lstat(filePath).catch(() => null);
                if (stat === null || !stat.isFile()) continue;
                this.log.system.info(`delete staged file: ${filePath}`);
                await FileUtil.unlink(filePath).catch(err => {
                    this.log.system.error(`failed to delete staged file: ${filePath}`);
                    this.log.system.error(err);
                });
            }
        }
    }

    /**
     * DB に登録されていないログファイル削除 &  DB に登録されているが存在しないログ情報の削除
     */
    public async dropLogFileCleanup(): Promise<void> {
        await this.mutateFiles(() => this.dropLogFileCleanupInner());
    }

    private async dropLogFileCleanupInner(): Promise<void> {
        this.log.system.info('start drop log files cleanup');

        const { orphanFiles, missingDBDropLogs } = await this.scanOrphanDropLogFiles();

        // DB 上に存在するが実ファイルが存在しないデータを削除する
        for (const dropLog of missingDBDropLogs) {
            this.log.system.warn(`drop file is not exist: ${this.getDropLogFilePath(dropLog)}`);
            try {
                await this.recordedDB.removeDropLogFileId(dropLog.id);
                await this.dropLogFileDB.deleteOnce(dropLog.id);
            } catch (err: any) {
                this.log.system.error(err);
            }
        }

        // ファイル索引上に存在しないファイルを削除する
        for (const file of orphanFiles) {
            this.log.system.info(`delete drop log file: ${file}`);
            await FileUtil.unlink(file).catch(err => {
                this.log.system.error(`failed to drop log file: ${file}`);
                this.log.system.error(err);
            });
        }

        this.log.system.info('start drop log files cleanup completed');
    }

    /**
     * 指定したファイルパスにファイルが存在するか
     * @param filePath: string ファイルパス
     * @return Promise<boolean> ファイルが存在するなら true を返す
     */
    private async isFileDefinitelyMissing(filePath: string): Promise<boolean> {
        try {
            await fs.promises.lstat(filePath);
            return false;
        } catch (err) {
            return (err as NodeJS.ErrnoException).code === 'ENOENT';
        }
    }

    /**
     * 指定された ruleId を録画情報から削除する
     * @param ruleId: apid.Rule
     */
    public async removeRuleId(ruleId: apid.RuleId): Promise<void> {
        await this.recordedDB.removeRuleId(ruleId);
    }
}

namespace RecordedManageModel {
    // getCleanupInfo で返す代表ファイルパスの最大件数
    export const CLEANUP_INFO_SAMPLE_COUNT = 5;

    // 削除中に実ファイルを退避させるときの一時ファイル名
    export const STAGED_FILE_PATTERN = /^\..+\.deleting-\d+-\d+$/;

    /**
     * 削除処理中に実ファイルを退避させる一時パスを生成する
     * @param filePath: string 元のファイルパス
     * @param recordedId: apid.RecordedId
     * @param index: number 同一録画内の連番
     * @return string 退避先パス
     */
    export const createStagedFilePath = (filePath: string, recordedId: apid.RecordedId, index: number): string => {
        return path.join(path.dirname(filePath), `.${path.basename(filePath)}.deleting-${recordedId}-${index}`);
    };
}

export default RecordedManageModel;
