import { spawn } from 'child_process';
import * as fs from 'fs';
import { inject, injectable } from 'inversify';
import * as path from 'path';
import * as apid from '../../../../api';
import Thumbnail from '../../../db/entities/Thumbnail';
import FileUtil from '../../../util/FileUtil';
import ProcessUtil from '../../../util/ProcessUtil';
import IVideoUtil from '../../api/video/IVideoUtil';
import IRecordedDB from '../../db/IRecordedDB';
import IThumbnailDB from '../../db/IThumbnailDB';
import IVideoFileDB from '../../db/IVideoFileDB';
import IThumbnailEvent from '../../event/IThumbnailEvent';
import IConfigFile from '../../IConfigFile';
import IConfiguration from '../../IConfiguration';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import { IPromiseQueue } from '../../IPromiseQueue';
import IThumbnailManageModel from './IThumbnailManageModel';
import { createThumbnailCandidates } from './ThumbnailCandidateGenerator';
import { filterThumbnailCandidatesByChapters } from './ThumbnailChapterFilter';
import ThumbnailExtractor from './ThumbnailExtractor';
import ThumbnailImageAnalyzer, { ThumbnailImageFeatures } from './ThumbnailImageAnalyzer';
import BasicThumbnailScorer from './ThumbnailScorer';
import { resolveThumbnailSearchDuration } from './ThumbnailSearchDuration';
import { hasStagedSibling } from '../recorded/StagedFileDeletion';
import { withLocalRecordingReference, withLocalVideoReference } from '../storage/LocalRecordingReference';
import { isCompletedRecording } from '../../recorded/RecordingEligibility';
import { recordingFileReferences } from '../storage/RecordingFileReferences';
import { getRecordedServiceId, getRecordedVideoMapArgs } from '../../../util/RecordedServiceUtil';
import SceneTileGenerator from '../scene/SceneTileGenerator';
import { getSceneTileManifestPath } from '../scene/SceneTileGenerator';

export type ThumbnailProfile = 'fast' | 'balanced' | 'quality';

/** API 指定を優先し、未指定時は設定、設定も無ければ balanced を返す。 */
export function resolveThumbnailProfile(profile?: ThumbnailProfile, configured?: ThumbnailProfile): ThumbnailProfile {
    return profile ?? configured ?? 'balanced';
}

/** fast profile 以外で候補画像解析を行う。 */
export function shouldAnalyzeThumbnail(profile: ThumbnailProfile): boolean {
    return profile !== 'fast';
}

interface ThumbnailVideoFile {
    id: apid.VideoFileId;
    type: string;
    isExternalFile?: boolean;
    recordedId?: apid.RecordedId;
    size?: number;
    analyzedAt?: number | null;
    duration?: number | null;
}

/** encoded を優先し、複数あれば最新ID、無ければ従来どおり先頭を選ぶ。 */
export function selectThumbnailVideoFile<T extends ThumbnailVideoFile>(videoFiles: T[]): T | undefined {
    const encoded = videoFiles.filter(videoFile => videoFile.type === 'encoded').sort((a, b) => b.id - a.id);
    return encoded[0] ?? videoFiles[0];
}

/** Prefer the original TS for indexed analysis, then fall back to the representative video. */
function selectSceneTileVideoFile<T extends ThumbnailVideoFile>(videoFiles: T[]): T | undefined {
    return (
        videoFiles.find(videoFile => videoFile.type === 'ts' && videoFile.isExternalFile !== true) ??
        videoFiles.find(videoFile => videoFile.type === 'ts') ??
        selectThumbnailVideoFile(videoFiles)
    );
}

/** Thumbnailが現在の代表VideoFileから生成された世代か判定する。 */
export function isThumbnailGenerationCurrent(
    thumbnail: Pick<Thumbnail, 'videoFileId' | 'videoFileSize' | 'videoFileAnalyzedAt'> | null,
    videoFile: ThumbnailVideoFile,
): boolean {
    return (
        thumbnail !== null &&
        thumbnail.videoFileId === videoFile.id &&
        areNullableNumbersEqual(thumbnail.videoFileSize, videoFile.size) &&
        areNullableNumbersEqual(thumbnail.videoFileAnalyzedAt, videoFile.analyzedAt)
    );
}

/** poster と wide のいずれかが現行世代でなければ再生成する。 */
export function shouldRegenerateThumbnail(
    poster: Pick<Thumbnail, 'videoFileId' | 'videoFileSize' | 'videoFileAnalyzedAt'> | null,
    wide: Pick<Thumbnail, 'videoFileId' | 'videoFileSize' | 'videoFileAnalyzedAt'> | null,
    videoFile: ThumbnailVideoFile,
): boolean {
    return (
        isThumbnailGenerationCurrent(poster, videoFile) === false ||
        isThumbnailGenerationCurrent(wide, videoFile) === false
    );
}

function areNullableNumbersEqual(left: number | null | undefined, right: number | null | undefined): boolean {
    if (left === null || typeof left === 'undefined' || right === null || typeof right === 'undefined') {
        return (left === null || typeof left === 'undefined') && (right === null || typeof right === 'undefined');
    }
    return Number(left) === Number(right);
}

@injectable()
export default class ThumbnailManageModel implements IThumbnailManageModel {
    /** 実行待ちまたは生成中のサムネイルがあるか返す */
    public isBusy(): boolean {
        return this.queuedRecordedIds.size > 0 || this.queuedSceneTileIds.size > 0 || this.pendingAnalysisJobs > 0;
    }
    // 同じ動画で生成に失敗し続けたときに諦める回数。
    // 定期クリーンアップが「サムネイルの無い録画」を毎回拾うため、
    // これが無いと壊れたファイル 1 件で永久にエラーログが出続ける
    private static readonly MAX_FAILURE_COUNT = 3;
    // 失敗時にログへ出す ffmpeg の stderr の行数 (原因が分からないと直せないため)
    private static readonly STDERR_LOG_LINES = 10;
    // 長時間TSの候補解析はキーフレーム探索とデコードに時間がかかるため、
    // 30分番組でも十分な1時間を上限とする。プロセス停止不能時の無限待機は防ぐ。
    private static readonly FFMPEG_TIMEOUT_MS = 60 * 60 * 1000;

    private log: ILogger;
    private config: IConfigFile;
    private queue: IPromiseQueue;
    private recordedDB: IRecordedDB;
    private videoFileDB: IVideoFileDB;
    private thumbnailDB: IThumbnailDB;
    private thumbnailEvent: IThumbnailEvent;
    private videoUtil: IVideoUtil;
    private extractor = new ThumbnailExtractor();
    private sceneTileGenerator = new SceneTileGenerator();
    private analyzer = new ThumbnailImageAnalyzer();
    private scorer = new BasicThumbnailScorer();
    // 同じ動画が録画完了・定期掃除など複数経路から同時投入されるのを防ぐ。
    private queuedRecordedIds = new Set<apid.RecordedId>();
    private queuedSceneTileIds = new Set<apid.RecordedId>();
    private deferredSceneTileTimers = new Map<apid.RecordedId, NodeJS.Timeout>();
    private pendingAnalysisJobs = 0;
    // 生成に失敗した回数 (recordedId 単位)。プロセス再起動でリセットされる
    private failureCount: { [recordedId: number]: number } = {};

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('IPromiseQueue') queue: IPromiseQueue,
        @inject('IRecordedDB') recordedDB: IRecordedDB,
        @inject('IVideoFileDB') videoFileDB: IVideoFileDB,
        @inject('IThumbnailDB') thumbnailDB: IThumbnailDB,
        @inject('IThumbnailEvent') thumbnailEvent: IThumbnailEvent,
        @inject('IVideoUtil') videoUtil: IVideoUtil,
    ) {
        this.log = logger.getLogger();
        this.config = configuration.getConfig();
        this.queue = queue;
        this.recordedDB = recordedDB;
        this.videoFileDB = videoFileDB;
        this.thumbnailDB = thumbnailDB;
        this.thumbnailEvent = thumbnailEvent;
        this.videoUtil = videoUtil;
    }

    /**
     * サムネイル作成 Queue に追加する
     * @param recordedId: apid.RecordedId
     */
    public add(recordedId: apid.RecordedId, profile?: 'fast' | 'balanced' | 'quality'): void {
        // 失敗し続けている動画は諦める。
        // (定期クリーンアップが毎回拾うため、放置するとエラーログが延々と出る)
        const failureCount = this.failureCount[recordedId] ?? 0;
        if (failureCount >= ThumbnailManageModel.MAX_FAILURE_COUNT) {
            this.log.system.debug(`skip thumbnail queue (failed ${failureCount} times): ${recordedId}`);

            return;
        }
        if (this.queuedRecordedIds.has(recordedId)) {
            this.log.system.debug(`skip duplicate thumbnail queue: ${recordedId}`);

            return;
        }
        this.queuedRecordedIds.add(recordedId);

        this.log.system.info(`add thumbnail queue: ${recordedId}`);

        this.queue.add<void>(() => {
            return this.create(recordedId, profile)
                .then(() => {
                    delete this.failureCount[recordedId];
                })
                .catch(err => {
                    if (err instanceof Error && err.message === 'RecordingFileReferenceBusy') return;
                    const count = (this.failureCount[recordedId] ?? 0) + 1;
                    this.failureCount[recordedId] = count;
                    this.log.system.error(
                        `create thumbnail error: recordedId=${recordedId} (${count}/${ThumbnailManageModel.MAX_FAILURE_COUNT})`,
                    );
                    this.log.system.error(err);
                    if (count >= ThumbnailManageModel.MAX_FAILURE_COUNT) {
                        this.log.system.warn(
                            `give up creating thumbnail: ${recordedId} (retry after restarting or re-adding the recorded)`,
                        );
                    }
                })
                .finally(() => {
                    this.queuedRecordedIds.delete(recordedId);
                });
        });
    }

    /** Add a serialized task to the same queue used by thumbnail generation. */
    public enqueueAnalysisJob<T>(job: () => Promise<T>): Promise<T> {
        this.pendingAnalysisJobs++;
        return this.queue.add(job).finally(() => {
            this.pendingAnalysisJobs--;
        });
    }

    /** Queue scene extraction after the regular thumbnail and caption jobs. */
    public addSceneTile(recordedId: apid.RecordedId): void {
        if (this.queuedSceneTileIds.has(recordedId) || this.deferredSceneTileTimers.has(recordedId)) return;
        this.queuedSceneTileIds.add(recordedId);
        void this.queue
            .add(() => this.createSceneTile(recordedId))
            .catch(err => {
                this.log.system.error(`create scene tile error: recordedId=${recordedId}`);
                this.log.system.error(err);
            })
            .finally(() => this.queuedSceneTileIds.delete(recordedId));
    }

    public addSceneTileAndWait(
        recordedId: apid.RecordedId,
        shouldStart?: () => Promise<boolean> | boolean,
    ): Promise<boolean> {
        return this.queue.add(async () => {
            if (shouldStart !== undefined && (await shouldStart()) === false) return false;
            return this.createSceneTile(recordedId, false);
        });
    }

    private async createSceneTile(recordedId: apid.RecordedId, deferWhenBusy = true): Promise<boolean> {
        const initial = await this.recordedDB.findId(recordedId);
        const source = selectSceneTileVideoFile(initial?.videoFiles ?? []);
        if (source === undefined) throw new Error('SceneTileVideoFileIsNotFound');
        return withLocalVideoReference(this.videoFileDB, source.id, () =>
            this.createSceneTileInner(recordedId, source.id, source.isExternalFile === true, deferWhenBusy),
        );
    }

    private async createSceneTileInner(
        recordedId: apid.RecordedId,
        expectedVideoId: apid.VideoFileId,
        expectedExternal: boolean,
        deferWhenBusy: boolean,
    ): Promise<boolean> {
        if (this.queuedRecordedIds.size > 0 || this.pendingAnalysisJobs > 0) {
            if (deferWhenBusy) this.deferSceneTile(recordedId, 'thumbnail or caption job is queued');
            return false;
        }
        const recorded = await this.recordedDB.findId(recordedId);
        if (recorded === null || isCompletedRecording(recorded) === false) return false;
        const [activeRecordings] = await this.recordedDB.findAll(
            { isHalfWidth: false, isRecording: true },
            { isNeedVideoFiles: false, isNeedThumbnails: false, isNeedsDropLog: false, isNeedTags: false },
        );
        if (activeRecordings.length > 0) {
            if (deferWhenBusy) this.deferSceneTile(recordedId, 'recording is active');
            return false;
        }
        const source = selectSceneTileVideoFile(recorded.videoFiles ?? []);
        if (source === undefined) throw new Error('SceneTileVideoFileIsNotFound');
        if (source.id !== expectedVideoId || (source.isExternalFile === true) !== expectedExternal) {
            throw new Error('RecordingFileReferenceBusy');
        }
        const filePath = await this.videoUtil.getFullFilePathFromId(source.id);
        if (filePath === null) throw new Error('SceneTileVideoFilePathIsNotFound');
        const durationSeconds =
            source.duration && source.duration > 0
                ? source.duration
                : Math.max(0, (recorded.endAt - recorded.startAt) / 1000);
        if (durationSeconds <= 0) throw new Error('SceneTileDurationIsInvalid');

        const root = this.config.thumbnailStorageRoot || this.config.thumbnail;
        await FileUtil.mkdir(root);
        const outputPath = path.join(root, `${recordedId}.tile.webp`);
        const manifestPath = getSceneTileManifestPath(outputPath);
        try {
            const [manifestText, tileStat] = await Promise.all([
                fs.promises.readFile(manifestPath, 'utf8'),
                fs.promises.stat(outputPath),
            ]);
            const previous = JSON.parse(manifestText) as { version?: number; frameCount?: number };
            if (
                previous.version === 1 &&
                Number.isSafeInteger(previous.frameCount) &&
                (previous.frameCount ?? 0) > 0 &&
                tileStat.isFile() &&
                tileStat.size > 0
            ) {
                this.log.system.debug(`skip existing scene tile: recordedId=${recordedId}`);
                return true;
            }
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
        }
        // Hide any invalid or stale pair while the replacement is being written.
        await fs.promises.rm(manifestPath, { force: true });
        const videoMapArgs = source.type === 'ts' ? getRecordedVideoMapArgs(recorded) : [];
        const generatedManifest = await this.sceneTileGenerator.generate({
            ffmpeg: this.config.ffmpeg,
            inputPath: filePath,
            outputPath,
            durationSeconds,
            videoMapArgs,
        });
        const generatedTile = await fs.promises.stat(outputPath);
        if (
            generatedManifest.version !== 1 ||
            generatedManifest.frameCount <= 0 ||
            !generatedTile.isFile() ||
            generatedTile.size <= 0
        ) {
            throw new Error('SceneTileOutputIsInvalid');
        }
        this.log.system.info(
            `created scene tile: recordedId=${recordedId}, frames=${Math.ceil(durationSeconds / 10)}, manifest=${getSceneTileManifestPath(outputPath)}`,
        );
        return true;
    }

    private deferSceneTile(recordedId: apid.RecordedId, reason: string): void {
        if (this.deferredSceneTileTimers.has(recordedId)) return;
        const retry = setTimeout(() => {
            this.deferredSceneTileTimers.delete(recordedId);
            this.addSceneTile(recordedId);
        }, 60 * 1000);
        retry.unref?.();
        this.deferredSceneTileTimers.set(recordedId, retry);
        this.log.system.debug(`defer scene tile (${reason}): recordedId=${recordedId}`);
    }

    /**
     * サムネイル生成をして生成したファイルを Thumbnail に登録する
     * @param recordedId: apid.RecordedId
     */
    private async create(recordedId: apid.RecordedId, profile?: 'fast' | 'balanced' | 'quality'): Promise<void> {
        const initial = await this.recordedDB.findId(recordedId);
        const selected = selectThumbnailVideoFile(initial?.videoFiles ?? []);
        if (!selected) throw new Error('VideoFileIsNotFound');
        await withLocalRecordingReference(selected.isExternalFile === true ? null : recordedId, () =>
            this.createInner(recordedId, selected.id, selected.isExternalFile === true, profile),
        );
    }

    private async createInner(
        recordedId: apid.RecordedId,
        expectedVideoId: number,
        external: boolean,
        profile?: 'fast' | 'balanced' | 'quality',
    ): Promise<void> {
        const recorded = await this.recordedDB.findId(recordedId);
        const videoFile = selectThumbnailVideoFile(recorded?.videoFiles ?? []);
        if (videoFile?.id !== expectedVideoId || (videoFile.isExternalFile === true) !== external)
            throw new Error('RecordingFileReferenceBusy');
        const videoFilePath = await this.videoUtil.getFullFilePathFromId(videoFile.id);
        if (recorded === null || videoFile === undefined || videoFilePath === null) {
            this.log.system.error(`video file is not found: recordedId=${recordedId}`);
            throw new Error('VideoFileIsNotFound');
        }

        const currentPoster = await this.thumbnailDB.findByRecordedIdAndVariant(recordedId, 'poster');
        const currentWide = await this.thumbnailDB.findByRecordedIdAndVariant(recordedId, 'wide');
        if (shouldRegenerateThumbnail(currentPoster, currentWide, videoFile) === false) {
            this.log.system.debug(`skip unchanged thumbnail: recordedId=${recordedId}, videoFileId=${videoFile.id}`);
            return;
        }

        // check thumbnail dir
        const thumbnailRoot = this.config.thumbnailStorageRoot || this.config.thumbnail;
        try {
            await FileUtil.access(thumbnailRoot, fs.constants.R_OK | fs.constants.W_OK);
        } catch (err: any) {
            if (typeof err.code !== 'undefined' && err.code === 'ENOENT') {
                // ディレクトリが存在しないので作成する
                this.log.system.warn(`mkdirp: ${thumbnailRoot}`);
                await FileUtil.mkdir(thumbnailRoot);
            } else {
                // アクセス権に Read or Write が無い
                this.log.system.fatal(`thumbnail dir permission error: ${thumbnailRoot}`);
                this.log.system.fatal(err);
                throw err;
            }
        }

        const format = this.config.thumbnailFormat === 'webp' ? 'webp' : 'jpeg';
        const effectiveProfile = resolveThumbnailProfile(profile, this.config.thumbnailProfile);
        const searchDuration = resolveThumbnailSearchDuration(
            videoFile.duration ?? 0,
            this.config.thumbnailSearchDuration,
        );
        const serviceId =
            videoFile.type === 'ts' && recorded.recordAllServices === true ? getRecordedServiceId(recorded) : null;
        if (videoFile.type === 'ts' && recorded.recordAllServices === true && serviceId === null) {
            throw new Error('RecordedMainServiceIdIsNotFound');
        }
        const extension = format === 'webp' ? 'webp' : 'jpg';
        const fileName = `${recordedId}-poster.${extension}`;
        const output = path.join(this.config.thumbnailStorageRoot || this.config.thumbnail, fileName);
        const candidateCount =
            effectiveProfile === 'fast'
                ? 5
                : effectiveProfile === 'quality'
                  ? 50
                  : (this.config.thumbnailCandidateCount ?? 20);
        let candidates = createThumbnailCandidates(searchDuration, candidateCount, this.config.thumbnailPosition);
        candidates = await this.filterCandidatesForVideoFile(
            videoFile,
            videoFilePath,
            candidates,
            searchDuration,
            candidateCount,
        );
        let selectedTimestamp =
            candidates[Math.floor(candidates.length / 2)]?.timestamp ?? this.config.thumbnailPosition;
        let selectedScore: number | null = null;
        let selectedFeatures: ThumbnailImageFeatures | null = null;
        if (shouldAnalyzeThumbnail(effectiveProfile)) {
            try {
                const frames = await this.extractor.extractCandidates(
                    this.config.ffmpeg,
                    videoFilePath,
                    candidates,
                    undefined,
                    serviceId ?? undefined,
                );
                if (frames.length === 0) {
                    selectedTimestamp = Math.min(
                        videoFile.duration ?? this.config.thumbnailPosition,
                        Math.max(0, this.config.thumbnailPosition),
                    );
                }
                for (const frame of frames) {
                    const features = this.analyzer.analyze(frame.data, frame.width, frame.height);
                    const score = this.scorer.score(
                        {
                            brightness: features.brightness,
                            contrast: features.contrast,
                            sharpness: features.sharpness,
                            sceneChange: features.edge,
                            blackPenalty: features.blackRatio * 50,
                            blurPenalty: 0,
                            features,
                        },
                        { videoFile },
                    );
                    this.log.system.debug(JSON.stringify({ timestamp: frame.timestamp, ...features, score }));
                    if (selectedScore === null || score > selectedScore) {
                        selectedScore = score;
                        selectedTimestamp = frame.timestamp;
                        selectedFeatures = features;
                    }
                }
            } catch (err) {
                this.log.system.warn(`thumbnail candidate analysis failed, fallback: ${videoFile.id}`);
                this.log.system.debug(err);
            }
        }
        // 低品質候補は legacy 位置、次に中央、最後に取得済み候補へフォールバック。
        if (selectedScore !== null && selectedScore < 15) {
            selectedTimestamp = Math.min(
                videoFile.duration ?? this.config.thumbnailPosition,
                Math.max(0, this.config.thumbnailPosition),
            );
            selectedScore = null;
            selectedFeatures = null;
        }
        const cmdStr = this.config.thumbnailCmd.replace(/%FFMPEG%/g, this.config.ffmpeg);
        const cmds = ProcessUtil.parseCmdStr(cmdStr);
        const serviceMapArgs =
            videoFile.type === 'ts' && recorded.recordAllServices === true ? getRecordedVideoMapArgs(recorded) : [];
        const inputArgIndex = cmds.args.findIndex(arg => arg.includes('%INPUT%'));
        if (serviceMapArgs.length > 0 && inputArgIndex < 0) {
            throw new Error('ThumbnailCommandInputIsNotFound');
        }

        // コマンドの引数準備
        for (let i = 0; i < cmds.args.length; i++) {
            cmds.args[i] = cmds.args[i]
                .replace(/%INPUT%/, videoFilePath)
                .replace(/%OUTPUT%/, output)
                .replace(/%THUMBNAIL_POSITION%/, `${selectedTimestamp.toString(10)}`)
                .replace(/%THUMBNAIL_SIZE%/, this.getPosterSize());
        }
        if (serviceMapArgs.length > 0) cmds.args.splice(inputArgIndex + 1, 0, ...serviceMapArgs);

        // run ffmpeg
        const child = spawn(cmds.bin, cmds.args);
        const processTimer = setTimeout(() => {
            this.log.system.warn(`thumbnail ffmpeg timeout: recordedId=${recordedId}, videoFileId=${videoFile.id}`);
            child.kill('SIGKILL');
        }, ThumbnailManageModel.FFMPEG_TIMEOUT_MS);

        // 失敗時に原因をログへ出せるよう、末尾だけ控えておく
        let stderrLines: string[] = [];
        if (child.stderr !== null) {
            child.stderr.on('data', data => {
                const text = String(data);
                this.log.system.debug(text);
                stderrLines = stderrLines
                    .concat(text.split(/\r?\n/).filter(line => line.trim().length > 0))
                    .slice(-ThumbnailManageModel.STDERR_LOG_LINES);
            });
        }
        if (child.stdout !== null) {
            child.stdout.on('data', () => {});
        }

        // プロセス終了処理
        const endProcessing = async (code: number | null): Promise<boolean> => {
            if (code !== 0) {
                this.log.system.error(
                    `create thumbnail cmd error: ${code}, recordedId=${recordedId}, videoFileId=${videoFile.id}, input: ${videoFilePath}`,
                );
                if (stderrLines.length > 0) {
                    this.log.system.error(`thumbnail cmd stderr: ${stderrLines.join(' / ')}`);
                }

                return false;
            }
            this.log.system.info(`create thumbnail: recordedId=${recordedId}, videoFileId=${videoFile.id}, ${output}`);

            // add DB
            const thumbnail = new Thumbnail();
            thumbnail.filePath = fileName;
            thumbnail.recordedId = recordedId;
            thumbnail.videoFileId = videoFile.id;
            thumbnail.videoFileSize = videoFile.size ?? null;
            thumbnail.videoFileAnalyzedAt = videoFile.analyzedAt ?? null;
            thumbnail.variant = 'poster';
            thumbnail.format = format;
            thumbnail.timestamp = selectedTimestamp;
            thumbnail.score = selectedScore;
            thumbnail.width = this.parseWidth(this.getPosterSize());
            thumbnail.height = this.parseHeight(this.getPosterSize());
            let posterId: apid.ThumbnailId | null = null;
            let wideId: apid.ThumbnailId | null = null;
            const wideName = `${recordedId}-wide.${extension}`;
            const widePath = path.join(this.config.thumbnailStorageRoot || this.config.thumbnail, wideName);

            const rollback = async (): Promise<void> => {
                if (wideId !== null) await this.thumbnailDB.deleteOnce(wideId).catch(() => undefined);
                if (posterId !== null) await this.thumbnailDB.deleteOnce(posterId).catch(() => undefined);

                // ファイル名は録画 id から決まるため、再生成では旧世代と同じパスになる。
                // 復元する旧世代の行が参照しているファイルは消さない (消すと画像の無い行が残る)
                const restoredPaths = [currentPoster, currentWide]
                    .filter((t): t is Thumbnail => t !== null)
                    .map(t => path.join(this.config.thumbnailStorageRoot || this.config.thumbnail, t.filePath));
                for (const generatedPath of [widePath, output]) {
                    if (restoredPaths.includes(generatedPath) === true) continue;
                    await FileUtil.unlink(generatedPath).catch(() => undefined);
                }

                if (currentPoster !== null) await this.thumbnailDB.replaceOnce(currentPoster).catch(() => undefined);
                if (currentWide !== null) await this.thumbnailDB.replaceOnce(currentWide).catch(() => undefined);
            };
            try {
                posterId = await this.thumbnailDB.replaceOnce(thumbnail);
            } catch (err: any) {
                this.log.system.error(`thumbnail add DB error: recordedId=${recordedId}, videoFileId=${videoFile.id}`);
                this.log.system.error(err);

                // delete thumbnail file
                await FileUtil.unlink(output).catch(err => {
                    this.log.system.error(`thumbnail delete error: ${videoFile.id}, ${output}`);
                    this.log.system.error(err);
                });
                return false;
            }

            // V1 wide は同じ選択フレームを互換的に保持。後続版で個別リサイズへ拡張。
            try {
                await this.resize(output, widePath, 640);
                const wide = new Thumbnail();
                wide.filePath = wideName;
                wide.recordedId = recordedId;
                wide.videoFileId = videoFile.id;
                wide.videoFileSize = videoFile.size ?? null;
                wide.videoFileAnalyzedAt = videoFile.analyzedAt ?? null;
                wide.variant = 'wide';
                wide.format = format;
                wide.timestamp = thumbnail.timestamp;
                wide.score = thumbnail.score;
                wide.width = 640;
                wide.height =
                    thumbnail.height === null || thumbnail.width === null
                        ? null
                        : Math.round((thumbnail.height * 640) / thumbnail.width);
                wideId = await this.thumbnailDB.replaceOnce(wide);

                const metaDir = path.join(this.config.thumbnailStorageRoot || this.config.thumbnail, 'meta');
                await FileUtil.mkdir(metaDir);
                await fs.promises.writeFile(
                    path.join(metaDir, `${recordedId}.json`),
                    JSON.stringify(
                        {
                            generator: 'v1.5',
                            selectedTimestamp,
                            score: selectedScore,
                            features: selectedFeatures,
                        },
                        null,
                        2,
                    ),
                    'utf8',
                );

                // 古い画像は新しい世代の後処理が全て成功してから削除する。
                if (currentPoster !== null && currentPoster.filePath !== thumbnail.filePath) {
                    await FileUtil.unlink(
                        path.join(this.config.thumbnailStorageRoot || this.config.thumbnail, currentPoster.filePath),
                    ).catch(() => undefined);
                }
                if (currentWide !== null && currentWide.filePath !== wide.filePath) {
                    await FileUtil.unlink(
                        path.join(this.config.thumbnailStorageRoot || this.config.thumbnail, currentWide.filePath),
                    ).catch(() => undefined);
                }

                // event emit
                this.thumbnailEvent.emitAdded(videoFile.id, recordedId);
            } catch (err) {
                await rollback();
                throw err;
            }

            return true;
        };

        return new Promise<void>((resolve: () => void, reject: (err: Error) => void) => {
            const settle = (processing: Promise<boolean>): void => {
                void processing
                    .then(ok => (ok ? resolve() : reject(new Error('CreateThumbnailExitError'))))
                    .catch(reject);
            };
            let failure: Error | undefined;
            child.on('error', err => {
                failure = err;
            });
            child.once('close', code => {
                clearTimeout(processTimer);
                if (failure !== undefined) reject(failure);
                else settle(endProcessing(code));
            });
        });
    }

    private async filterCandidatesForVideoFile(
        videoFile: ThumbnailVideoFile,
        videoFilePath: string,
        candidates: ReturnType<typeof createThumbnailCandidates>,
        searchDuration: number,
        candidateCount: number,
    ): Promise<ReturnType<typeof createThumbnailCandidates>> {
        if (videoFile.type !== 'encoded') return candidates;
        try {
            const chapters = await this.videoUtil.getChapters(videoFilePath);
            const filtered = filterThumbnailCandidatesByChapters(candidates, chapters, searchDuration, candidateCount);
            if (filtered.usedFallback) {
                this.log.system.warn(`thumbnail chapters contain no usable non-CM range, fallback: ${videoFile.id}`);
            }
            return filtered.candidates;
        } catch (err) {
            this.log.system.warn(`thumbnail chapter analysis failed, continue without chapters: ${videoFile.id}`);
            this.log.system.debug(err);
            return candidates;
        }
    }

    /**
     * 重複しないサムネイルファイル名を返す
     * @param recordedId: recorded id
     * @param conflict: 重複数
     * @return string
     */
    public async getSaveFileName(recordedId: apid.RecordedId, conflict: number = 0, suffix = 'jpg'): Promise<string> {
        const conflictStr = conflict === 0 ? '' : `(${conflict})`;
        const fileName = `${recordedId}${conflictStr}-${suffix}`;
        const filePath = path.join(this.config.thumbnailStorageRoot || this.config.thumbnail, fileName);

        try {
            await FileUtil.stat(filePath);

            return this.getSaveFileName(recordedId, conflict + 1, suffix);
        } catch (err: any) {
            return fileName;
        }
    }

    private parseWidth(size: string): number | null {
        const value = Number.parseInt(size.split('x')[0] ?? '', 10);
        return Number.isFinite(value) ? value : null;
    }

    private parseHeight(size: string): number | null {
        const value = Number.parseInt(size.split('x')[1] ?? '', 10);
        return Number.isFinite(value) ? value : null;
    }

    private getPosterSize(): string {
        const width = Math.max(1, this.config.thumbnailPosterWidth ?? 1280);
        const sourceWidth = this.parseWidth(this.config.thumbnailSize) ?? 16;
        const sourceHeight = this.parseHeight(this.config.thumbnailSize) ?? 9;
        return `${width}x${Math.max(1, Math.round((width * sourceHeight) / sourceWidth))}`;
    }

    private resize(input: string, output: string, width: number): Promise<void> {
        return new Promise((resolve, reject) => {
            const child = spawn(this.config.ffmpeg, [
                '-hide_banner',
                '-loglevel',
                'error',
                '-y',
                '-i',
                input,
                '-vf',
                `scale=${width}:-2`,
                '-frames:v',
                '1',
                '-f',
                'image2',
                output,
            ]);
            const timer = setTimeout(() => child.kill('SIGKILL'), ThumbnailManageModel.FFMPEG_TIMEOUT_MS);
            let failure: Error | undefined;
            child.on('error', err => {
                failure = err;
            });
            child.once('close', code => {
                clearTimeout(timer);
                if (failure !== undefined) {
                    reject(failure);
                } else if (code === 0) {
                    resolve();
                } else {
                    reject(new Error(`ThumbnailResizeExit:${code}`));
                }
            });
        });
    }

    /**
     * 指定したサムネイルを削除する
     * @param thumbnailId: apid.ThumbnailId
     * @return Promise<void>
     */
    public async delete(thumbnailId: apid.ThumbnailId): Promise<void> {
        const thumbnail = await this.thumbnailDB.findId(thumbnailId);
        if (thumbnail === null) {
            throw new Error('ThumbnailIsNotFound');
        }

        this.log.system.info(`delete thumbnail ${thumbnailId}`);

        // DB から削除
        await this.thumbnailDB.deleteOnce(thumbnailId).catch(err => {
            this.log.system.error(`delete thumbnail error: ${thumbnailId}`);
            this.log.system.error(err);
            throw err;
        });

        // サムネイルファイルを削除
        const filePath = path.join(this.config.thumbnailStorageRoot || this.config.thumbnail, thumbnail.filePath);
        await FileUtil.unlink(filePath).catch(err => {
            this.log.system.error(`delete thumbnail error: ${thumbnailId}`);
            this.log.system.error(err);
            throw err;
        });

        this.thumbnailEvent.emitDeleted();
    }

    /**
     * サムネイル再生性
     * @return Promise<void>
     */
    public async regenerate(): Promise<void> {
        this.log.system.info('start regenerate thumbnail');

        const [recordeds] = await this.recordedDB.findAll(
            {
                isHalfWidth: false,
            },
            {
                isNeedVideoFiles: true,
                isNeedThumbnails: true,
                isNeedsDropLog: false,
                isNeedTags: false,
            },
        );

        const recordedIds: apid.RecordedId[] = []; // サムネイル再生成リスト
        for (const recorded of recordeds) {
            if (typeof recorded.videoFiles === 'undefined' || recorded.videoFiles.length === 0) {
                continue;
            }
            const selectedVideoFile = selectThumbnailVideoFile(recorded.videoFiles);
            if (selectedVideoFile === undefined) continue;

            if (typeof recorded.thumbnails === 'undefined' || recorded.thumbnails.length === 0) {
                // サムネイルが存在しないので生成リストに追加
                recordedIds.push(recorded.id);
                continue;
            }

            // ファイルが存在しないサムネイルデータを列挙する
            const nonExistingThumbnailIds: apid.ThumbnailId[] = [];
            let existingThumbnailCnt = 0;

            // サムネイルファイルが存在するか確認
            for (const thumbnail of recorded.thumbnails) {
                const thumbnailPath = path.join(
                    this.config.thumbnailStorageRoot || this.config.thumbnail,
                    thumbnail.filePath,
                );
                try {
                    await FileUtil.stat(thumbnailPath);
                    // ファイルが存在するので無視
                    existingThumbnailCnt++;
                    continue;
                } catch (err: any) {
                    // ファイルが存在しない
                    nonExistingThumbnailIds.push(thumbnail.id);
                }
            }

            // 存在しないサムネイルデータを削除する
            for (const thumbnailId of nonExistingThumbnailIds) {
                await this.thumbnailDB.deleteOnce(thumbnailId).catch(err => {
                    this.log.system.error(`failed to delete non-existing thumbnail data: ${thumbnailId}`);
                    this.log.system.error(err);
                });
            }

            // サムネイル情報が存在しなくなったので生成リストに追加
            if (existingThumbnailCnt === 0) {
                recordedIds.push(recorded.id);
            }
        }

        // 再生成リストにある recordedId から現在の代表動画を選び直す
        for (const recordedId of recordedIds) {
            this.add(recordedId);
        }
    }

    /** 指定録画のサムネイルを削除して再生成する。 */
    public async regenerateRecorded(
        recordedId: apid.RecordedId,
        profile?: 'fast' | 'balanced' | 'quality',
    ): Promise<void> {
        const recorded = await this.recordedDB.findId(recordedId);
        if (recorded === null || recorded.videoFiles === undefined || recorded.videoFiles.length === 0) {
            throw new Error('RecordedIsNotFound');
        }

        const selectedVideoFile = selectThumbnailVideoFile(recorded.videoFiles);
        if (selectedVideoFile === undefined) throw new Error('RecordedIsNotFound');
        await this.replaceRecorded(recordedId, selectedVideoFile.id, profile);
    }

    /**
     * 指定録画のサムネイルを削除し、指定動画ファイルから再生成する
     * @param recordedId: apid.RecordedId
     * @param videoFileId: apid.VideoFileId
     * @param profile: 生成プロファイル
     * @return Promise<void>
     */
    public async replaceRecorded(
        recordedId: apid.RecordedId,
        videoFileId: apid.VideoFileId,
        profile?: 'fast' | 'balanced' | 'quality',
    ): Promise<void> {
        const recorded = await this.recordedDB.findId(recordedId);
        if (
            recorded === null ||
            recorded.videoFiles === undefined ||
            recorded.videoFiles.some(videoFile => videoFile.id === videoFileId) === false
        ) {
            throw new Error('VideoFileIsNotFound');
        }

        const thumbnails = recorded.thumbnails ?? [];
        for (const thumbnail of thumbnails) {
            await this.thumbnailDB.deleteOnce(thumbnail.id).catch(() => undefined);
            await FileUtil.unlink(
                path.join(this.config.thumbnailStorageRoot || this.config.thumbnail, thumbnail.filePath),
            ).catch(() => undefined);
        }
        // profile は V1 では候補数だけに反映し、基本設定を恒久変更しない。
        this.add(recordedId, profile);
    }

    /**
     * DB に登録されていないログファイル削除 &  DB に登録されているが存在しないログ情報の削除
     */
    public async fileCleanup(): Promise<void> {
        await recordingFileReferences.exclusively(null, () => this.fileCleanupInner());
    }

    private async fileCleanupInner(): Promise<void> {
        this.log.system.info('start thumbnail files cleanup');
        const thumbnails = await this.thumbnailDB.findAll();

        // ファイル, ディレクトリ索引生成と DB 上に存在するが実ファイルが存在しないデータを削除する
        const fileIndex: { [filePath: string]: boolean } = {}; // ファイル索引
        for (const thumbnail of thumbnails) {
            const filePath = path.join(this.config.thumbnailStorageRoot || this.config.thumbnail, thumbnail.filePath);

            fileIndex[filePath] = true;
            if ((await this.isFileDefinitelyMissing(filePath)) && !(await hasStagedSibling(filePath))) {
                this.log.system.warn(`thumbnail file is not exist: ${filePath}`);
                // ファイルが存在しないなら削除
                await this.thumbnailDB.deleteOnce(thumbnail.id).catch(err => {
                    this.log.system.error(err);
                });
            }
        }

        // C2 sidecars have no DB rows; retain only files belonging to a known recording.
        const [recordeds] = await this.recordedDB.findAll(
            { isHalfWidth: false },
            { isNeedVideoFiles: false, isNeedThumbnails: false, isNeedsDropLog: false, isNeedTags: false },
        );
        for (const recorded of recordeds) {
            fileIndex[
                path.join(this.config.thumbnailStorageRoot || this.config.thumbnail, `${recorded.id}.tile.webp`)
            ] = true;
            fileIndex[
                path.join(this.config.thumbnailStorageRoot || this.config.thumbnail, `${recorded.id}.tile.json`)
            ] = true;
        }

        // ファイル索引上に存在しないファイルを削除する
        const list = await FileUtil.getFileList(this.config.thumbnailStorageRoot || this.config.thumbnail);
        for (const file of list.files) {
            if (typeof fileIndex[file] !== 'undefined') {
                continue;
            }

            this.log.system.info(`delete thumbnail file: ${file}`);
            await FileUtil.unlink(file).catch(err => {
                this.log.system.error(`failed to thumbnail file: ${file}`);
                this.log.system.error(err);
            });
        }

        this.log.system.info('start thumbnail files cleanup completed');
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
}
