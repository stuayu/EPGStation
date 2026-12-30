import * as fs from 'fs';
import { inject, injectable } from 'inversify';
import * as path from 'path';
import * as apid from '../../../../api';
import Reserve from '../../../db/entities/Reserve';
import Recorded from '../../../db/entities/Recorded';
import DateUtil from '../../../util/DateUtil';
import DiskSpaceUtil from '../../../util/DiskSpaceUtil';
import FileUtil from '../../../util/FileUtil';
import StrUtil from '../../../util/StrUtil';
import IVideoUtil from '../../api/video/IVideoUtil';
import IChannelDB from '../../db/IChannelDB';
import IProgramDB from '../../db/IProgramDB';
import IVideoFileDB from '../../db/IVideoFileDB';
import IConfigFile, { RecordedDirInfo } from '../../IConfigFile';
import IConfiguration from '../../IConfiguration';
import IExecutionManagementModel from '../../IExecutionManagementModel';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IRecordingUtilModel, { RecFilePathInfo } from './IRecordingUtilModel';
import { transferRecordingFile } from './RecordingFileTransfer';
import { acquireRecordingCapacity, assertCapacityLeaseFile, capacityFloorBytes } from './RecordingCapacityLease';
import { resolveRecordingTimingConfig } from './RecordingTimingConfig';
import {
    assertStorageMount,
    isStorageFallbackError,
    resolveStorageDirectory,
    storageError,
} from '../storage/StorageMountGuard';
import { recordingFileReferences } from '../storage/RecordingFileReferences';
import { assertUnsharedManagedPath, assertUnsharedPhysicalPath } from '../storage/ManagedVideoPathGuard';
import {
    DirCandidate,
    estimateRecordingBytes,
    resolveStorageFallbackConfig,
    selectRecordedDir,
} from './RecordedDirCapacity';

@injectable()
class RecordingUtilModel implements IRecordingUtilModel {
    private log: ILogger;
    private config: IConfigFile;
    private executeManagementModel: IExecutionManagementModel;
    private channelDB: IChannelDB;
    private programDB: IProgramDB;
    private videoFileDB: IVideoFileDB;
    private videoUtil: IVideoUtil;

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('IExecutionManagementModel') executeManagementModel: IExecutionManagementModel,
        @inject('IChannelDB') channelDB: IChannelDB,
        @inject('IProgramDB') programDB: IProgramDB,
        @inject('IVideoFileDB') videoFileDB: IVideoFileDB,
        @inject('IVideoUtil') videoUtil: IVideoUtil,
    ) {
        this.log = logger.getLogger();
        this.config = configuration.getConfig();
        this.executeManagementModel = executeManagementModel;
        this.channelDB = channelDB;
        this.programDB = programDB;
        this.videoFileDB = videoFileDB;
        this.videoUtil = videoUtil;
    }

    /**
     * 保存先ディレクトリを取得する
     * _getRecPath 関数をラップして排他制御する
     *
     * @param reserve: Reserve
     * @param isEnableTmp: 一時保存ディレクトリを使用するか
     * @param reserveFile: true なら空ファイルを排他的に作成してファイル名を確保する
     * @param excludedPaths: 候補から除く保存先
     * @return Promise<RecFilePathInfo> 保存先ファイルパス
     */
    public async getRecPath(
        reserve: Reserve,
        isEnableTmp: boolean,
        reserveFile = false,
        excludedPaths: ReadonlySet<string> = new Set(),
    ): Promise<RecFilePathInfo> {
        // 名前重複は排他的open/linkでも防止する。NAS容量probeを全録画共通ロックの内側に置かない。
        const candidates = await this.orderedStorageCandidates(reserve, isEnableTmp, excludedPaths);
        const exeId = await this.executeManagementModel.getExecution(
            RecordingUtilModel.GET_REC_PATH_PRIORITY,
            RecordingUtilModel.GET_REC_PATH_LOCK_TIMEOUT,
        );

        const result = await this.prepareFromCandidates(reserve, candidates, reserveFile)
            .finally(() => {
                // 必ずロックを開放するようにする
                this.executeManagementModel.unLockExecution(exeId);
            })
            .catch(async err => {
                const tmp = candidates[0];
                if (
                    tmp?.name === 'tmp' &&
                    this.config.recording?.storageTmpFallbackEnabled === true &&
                    isStorageFallbackError(err)
                ) {
                    return this.getRecPath(
                        reserve,
                        isEnableTmp,
                        reserveFile,
                        new Set([...excludedPaths, path.resolve(tmp.path)]),
                    );
                }
                throw err;
            });
        return result;
    }

    /**
     * 予想録画サイズに対して空き容量が足りない場合、次の優先順位の録画先へ振り替える。
     * 開始・終了マージンと未定番組の計画終了時刻を含めて見積もる。
     *
     * 録画を始めてから ENOSPC になると 0 バイトのファイルと失敗した録画情報しか残らず、
     * リトライしても同じディレクトリへ書きに行くため復旧しない。開始前に振り替える。
     *
     * @param reserve: Reserve
     * @param parentDir: RecordedDirInfo 本来の保存先
     * @return Promise<RecordedDirInfo> 実際に使う保存先
     */
    private estimateRequiredBytes(reserve: Reserve): number {
        const timing = resolveRecordingTimingConfig(
            this.config.recording,
            this.config.timeSpecifiedStartMargin,
            this.config.timeSpecifiedEndMargin,
            reserve,
        );
        return estimateRecordingBytes(
            Math.max(reserve.endAt, reserve.plannedEndAt ?? reserve.endAt) -
                reserve.startAt +
                timing.startMarginMs +
                timing.endMarginMs,
            reserve.channelType,
            resolveStorageFallbackConfig(this.config.recording),
        );
    }

    private async orderedStorageCandidates(
        reserve: Reserve,
        isEnableTmp: boolean,
        excludedPaths: ReadonlySet<string>,
    ): Promise<RecordedDirInfo[]> {
        const config = resolveStorageFallbackConfig(this.config.recording);
        const requiredBytes = this.estimateRequiredBytes(reserve);
        const tmp = isEnableTmp ? resolveStorageDirectory(this.config, 'tmp') : undefined;
        const excluded = (dir: RecordedDirInfo): boolean => excludedPaths.has(path.resolve(dir.path));
        const result: RecordedDirInfo[] = [];
        if (tmp !== undefined) {
            if (!excluded(tmp)) {
                try {
                    await assertStorageMount(tmp, config.probeTimeoutMs);
                    if (this.config.recording?.storageTmpRequireCapacity === true) {
                        const available = await this.getFreeBytes(tmp.path, config.probeTimeoutMs);
                        if (available === null || available < requiredBytes)
                            throw storageError(
                                'STORAGE_CAPACITY_UNAVAILABLE',
                                'Insufficient or unknown temporary recording capacity',
                            );
                    }
                    return [tmp];
                } catch (err) {
                    if (this.config.recording?.storageTmpFallbackEnabled !== true) throw err;
                    this.log.system.warn(`temporary recording unavailable: ${tmp.name}: ${String(err)}`);
                }
            }
            if (this.config.recording?.storageTmpFallbackEnabled !== true) return result;
        }
        const preferred =
            this.config.recorded.find(dir => dir.name === reserve.parentDirectoryName) ?? this.config.recorded[0];
        if (preferred === undefined) return result;
        const ordered = [
            preferred,
            ...(config.enabled ? this.config.recorded.filter(dir => dir.path !== preferred.path) : []),
        ];
        const unique = ordered.filter(
            (dir, index) =>
                dir.name !== 'tmp' &&
                !excluded(dir) &&
                path.resolve(dir.path) !== (tmp ? path.resolve(tmp.path) : '') &&
                ordered.findIndex(other => path.resolve(other.path) === path.resolve(dir.path)) === index,
        );
        // 並列probeで、候補数に比例して録画開始が遅くなることを抑える。
        const measured = await Promise.all(
            unique.map(async dir => {
                try {
                    await assertStorageMount(dir, config.probeTimeoutMs);
                    return {
                        dir,
                        freeBytes: config.enabled ? await this.getFreeBytes(dir.path, config.probeTimeoutMs) : null,
                    };
                } catch (err) {
                    this.log.system.warn(`recording storage unavailable: ${dir.name}: ${String(err)}`);
                    return null;
                }
            }),
        );
        const candidates: DirCandidate[] = measured.filter(
            (candidate): candidate is DirCandidate => candidate !== null,
        );
        while (candidates.length > 0) {
            const selected = selectRecordedDir(candidates, requiredBytes, config.marginBytes);
            if (selected === null) break;
            result.push(selected.dir);
            candidates.splice(
                candidates.findIndex(candidate => candidate.dir === selected.dir),
                1,
            );
        }
        return result;
    }

    /**
     * 空き容量を取得する。取得できない場合は null を返す
     * @param dirPath: string
     * @return Promise<number | null>
     */
    private async getFreeBytes(dirPath: string, timeoutMs?: number): Promise<number | null> {
        const available = await DiskSpaceUtil.getAvailable(dirPath, timeoutMs);
        if (available === null) {
            // 未マウント・未作成のディレクトリは候補から外れるだけにする
            this.log.system.warn(`get disk info error: ${dirPath}`);
        }

        return available;
    }

    /**
     * 保存先ディレクトリを取得する
     * @param reserve: Reserve
     * @param isEnableTmp: 一時保存ディレクトリを使用するか
     * @return Promise<RecFilePathInfo> 保存先ファイルパス
     */
    private async prepareFromCandidates(
        reserve: Reserve,
        candidates: RecordedDirInfo[],
        reserveFile: boolean,
    ): Promise<RecFilePathInfo> {
        let lastError: unknown = storageError('STORAGE_MOUNT_UNAVAILABLE', 'No usable recording destination');
        for (const parentDir of candidates) {
            try {
                return await this.prepareRecPath(reserve, parentDir, reserveFile);
            } catch (err) {
                lastError = err;
                if (!isStorageFallbackError(err)) throw err;
                this.log.system.warn(`recording path preparation failed: ${parentDir.name}: ${String(err)}`);
            }
        }
        throw lastError;
    }

    private async prepareRecPath(
        reserve: Reserve,
        parentDir: RecordedDirInfo,
        reserveFile: boolean,
    ): Promise<RecFilePathInfo> {
        let subDir = parentDir.name === 'tmp' ? '' : (reserve.directory ?? '');
        // ファイル名
        let fileName = reserve.recordedFormat === null ? this.config.recordedFormat : reserve.recordedFormat;
        fileName = await this.formatFilePathString(fileName, reserve);

        // 使用禁止文字列置き換え
        fileName = StrUtil.replaceFileName(fileName);

        // サブディレクトリ
        if (subDir.length > 0) {
            subDir = await this.formatFilePathString(subDir, reserve);
        }

        // ディレクトリ
        const root = path.resolve(parentDir.path);
        const dir = path.resolve(root, subDir);
        const relative = path.relative(root, dir);
        if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
            throw new Error('RecordingDirectoryOutsideRoot');
        }
        await assertStorageMount(parentDir, resolveStorageFallbackConfig(this.config.recording).probeTimeoutMs);

        // ディレクトリが存在するか確認
        try {
            await FileUtil.access(dir, fs.constants.R_OK | fs.constants.W_OK);
        } catch (err: any) {
            if (typeof err.code !== 'undefined' && err.code === 'ENOENT') {
                // ディレクトリが存在しないので作成する
                this.log.system.info(`mkdirp: ${dir}`);
                await FileUtil.mkdir(dir);
            } else {
                // アクセス権に Read or Write が無い
                this.log.system.fatal(`dir permission error: ${dir}`);
                this.log.system.fatal(err);
                throw err;
            }
        }

        const newFileName = await this.getFileName(
            parentDir.path,
            subDir,
            fileName,
            this.config.recordedFileExtension,
            0,
            reserveFile,
        );

        return {
            parendDir: parentDir,
            subDir: subDir,
            fileName: newFileName,
            fullPath: path.join(parentDir.path, subDir, newFileName),
        };
    }

    /**
     * 録画ファイルの重複していないファイル名(拡張子付き)を取得
     * @param parentDir: dir path
     * @param subDir: dub dir
     * @param fileName: file name
     * @param extension: ファイル拡張子
     * @param conflict: 重複回数
     */
    private async getFileName(
        parentDir: string,
        subDir: string,
        fileName: string,
        extension: string,
        conflict: number = 0,
        reserveFile = false,
    ): Promise<string> {
        const conflictStr = conflict === 0 ? '' : `(${conflict})`;
        const newFileName = `${fileName}${conflictStr}${extension}`;
        const fileFullPath = path.join(parentDir, subDir, newFileName);

        if (reserveFile === true) {
            try {
                const reservation = await fs.promises.open(fileFullPath, 'wx');
                await reservation.close();
                return newFileName;
            } catch (error) {
                if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
                return this.getFileName(parentDir, subDir, fileName, extension, conflict + 1, true);
            }
        }

        try {
            await FileUtil.stat(fileFullPath);

            return this.getFileName(parentDir, subDir, fileName, extension, conflict + 1, false);
        } catch (err: any) {
            if (err.code !== 'ENOENT') throw err;
            return newFileName;
        }
    }

    /**
     * recordedTmp にある video を移動する
     * @param reserve: Reserve
     * @param videoFileId: apid.VideoFileId
     * @return Promise<string> 移動先のファイルパスを返す
     */
    public async movingFromTmp(reserve: Reserve, videoFileId: apid.VideoFileId): Promise<string> {
        const originalRow = await this.videoFileDB.findId(videoFileId);
        if (originalRow?.parentDirectoryName !== 'tmp') throw new Error('RecordingFileNotInTmp');
        // 視聴中でも移動は失敗させない。移動中に削除されないことだけを保証する。
        const release = recordingFileReferences.share(originalRow.recordedId);
        try {
            const latest = await this.videoFileDB.findId(videoFileId);
            if (
                latest?.recordedId !== originalRow.recordedId ||
                latest.parentDirectoryName !== 'tmp' ||
                latest.filePath !== originalRow.filePath
            )
                throw new Error('RecordingFilePathChanged');
            return await this.movingFromTmpInner(reserve, videoFileId);
        } finally {
            release();
        }
    }

    private async movingFromTmpInner(reserve: Reserve, videoFileId: apid.VideoFileId): Promise<string> {
        const tmp = resolveStorageDirectory(this.config, 'tmp');
        if (tmp === undefined) throw new Error('RecordedTmpIsUndefined');
        await assertStorageMount(tmp, resolveStorageFallbackConfig(this.config.recording).probeTimeoutMs);
        const oldVideoFilePath = await this.videoUtil.getFullFilePathFromId(videoFileId);

        if (oldVideoFilePath === null) {
            throw new Error('VideoFilePathIsNull');
        }

        if (typeof this.config.recordedTmp === 'undefined') {
            throw new Error('RecordedTmpIsUndefined');
        }

        // 本来の保存先を取得
        const newRecPath = await this.getRecPath(reserve, false);
        const paths = await this.videoFileDB.findAll();
        await assertUnsharedPhysicalPath(
            paths,
            this.videoUtil,
            oldVideoFilePath,
            videoFileId,
            this.config.recording?.storageProbeTimeoutMs,
        );
        assertUnsharedManagedPath(paths, this.videoUtil, newRecPath.fullPath, videoFileId);

        this.log.system.info(`move file: ${oldVideoFilePath} -> ${newRecPath.fullPath}`);
        await assertStorageMount(
            newRecPath.parendDir,
            resolveStorageFallbackConfig(this.config.recording).probeTimeoutMs,
        );
        const storage = resolveStorageFallbackConfig(this.config.recording);
        const lease =
            this.config.recording?.storageCapacityLeaseEnabled === true
                ? await acquireRecordingCapacity(
                      newRecPath.parendDir.path,
                      (await fs.promises.stat(oldVideoFilePath)).size,
                      capacityFloorBytes(storage.marginBytes, newRecPath.parendDir.limitThreshold),
                      storage.probeTimeoutMs ?? 3000,
                  )
                : null;
        try {
            await transferRecordingFile(
                oldVideoFilePath,
                newRecPath.fullPath,
                async () => {
                    await assertStorageMount(tmp, resolveStorageFallbackConfig(this.config.recording).probeTimeoutMs);
                    await assertStorageMount(
                        newRecPath.parendDir,
                        resolveStorageFallbackConfig(this.config.recording).probeTimeoutMs,
                    );
                    const latestPaths = await this.videoFileDB.findAll();
                    assertUnsharedManagedPath(latestPaths, this.videoUtil, oldVideoFilePath, videoFileId);
                    assertUnsharedManagedPath(latestPaths, this.videoUtil, newRecPath.fullPath, videoFileId);
                    await this.videoFileDB.updateFilePath({
                        videoFileId,
                        parentDirectoryName: newRecPath.parendDir.name,
                        filePath: path.join(newRecPath.subDir, newRecPath.fileName),
                    });
                    // 更新対象が消失・変更された場合は元ファイルを残す。
                    const saved = await this.videoFileDB.findId(videoFileId);
                    if (
                        saved?.parentDirectoryName !== newRecPath.parendDir.name ||
                        saved.filePath !== path.join(newRecPath.subDir, newRecPath.fileName)
                    ) {
                        throw new Error('RecordingFilePathCommitUnconfirmed');
                    }
                },
                lease === null ? undefined : handle => assertCapacityLeaseFile(lease, handle),
            );
        } finally {
            lease?.release();
        }
        return newRecPath.fullPath;
    }

    /**
     * 指定した videoFileId のファイルサイズを更新する
     * @param videoFileId: apid.VideoFileId
     * @return Promise<void>
     */
    public async updateVideoFileSize(videoFileId: apid.VideoFileId): Promise<void> {
        this.log.system.info(`update file size: ${videoFileId}`);

        const videoFileFullPath = await this.videoUtil.getFullFilePathFromId(videoFileId);
        if (videoFileFullPath === null) {
            throw new Error('VideoFilePathIsNull');
        }

        try {
            const fileSize = await FileUtil.getFileSize(videoFileFullPath);
            await this.videoFileDB.updateSize(videoFileId, fileSize);
        } catch (err: any) {
            this.log.system.error(`update file size error: ${videoFileId}`);
            this.log.system.error(err);
        }
    }

    public async formatFilePathString(format: string, src: Recorded | Reserve): Promise<string> {
        let id: string;
        let programName: string = src.name;
        let channelType: string = 'NULL';
        let channel: string = 'NULL';
        if (src instanceof Reserve) {
            // Reserve
            id = src.id.toString(10);
            channelType = src.channelType;
            channel = src.channel;
            // 時刻指定予約時の番組名取得
            if (src.isTimeSpecified === true) {
                // 時刻指定予約なので番組情報を取得する
                const program = await this.programDB.findChannelIdAndTime(src.channelId, src.startAt);
                programName = program === null ? '番組名なし' : program.name;
            }
        } else {
            // Recorded
            id = src.reserveId?.toString(10) || 'NULL';
        }

        // 局名
        let channelName = src.channelId.toString(10); // 局名が取れなかったときのために id で一旦セットする
        let halfWidthChannelName = channelName;
        let sid = 'NULL';
        try {
            const ch = await this.channelDB.findId(src.channelId);
            if (ch !== null) {
                channelName = ch.name;
                halfWidthChannelName = ch.halfWidthName;
                sid = ch.serviceId.toString(10);
                channelType = ch.channelType;
                channel = ch.channel;
            }
        } catch (err: any) {
            this.log.system.warn(`channel name get error: ${src.channelId}`);
        }
        const jaDate = DateUtil.getJaDate(new Date(src.startAt));

        return format
            .replace(/%YEAR%/g, DateUtil.format(jaDate, 'yyyy'))
            .replace(/%SHORTYEAR%/g, DateUtil.format(jaDate, 'YY'))
            .replace(/%MONTH%/g, DateUtil.format(jaDate, 'MM'))
            .replace(/%DAY%/g, DateUtil.format(jaDate, 'dd'))
            .replace(/%HOUR%/g, DateUtil.format(jaDate, 'hh'))
            .replace(/%MIN%/g, DateUtil.format(jaDate, 'mm'))
            .replace(/%SEC%/g, DateUtil.format(jaDate, 'ss'))
            .replace(/%DOW%/g, DateUtil.format(jaDate, 'w'))
            .replace(/%TYPE%/g, channelType)
            .replace(/%CHID%/g, src.channelId?.toString(10) || 'NULL')
            .replace(/%CHNAME%/g, channelName)
            .replace(/%HALF_WIDTH_CHNAME%/g, halfWidthChannelName)
            .replace(/%CH%/g, channel)
            .replace(/%SID%/g, sid)
            .replace(/%ID%/g, id.toString())
            .replace(/%TITLE%/g, programName === null ? 'NULL' : programName)
            .replace(/%HALF_WIDTH_TITLE%/g, src.halfWidthName === null ? 'NULL' : src.halfWidthName);
    }
}

namespace RecordingUtilModel {
    export const GET_REC_PATH_LOCK_TIMEOUT = 5.0 * 1000;
    export const GET_REC_PATH_PRIORITY = 1;
}

export default RecordingUtilModel;
