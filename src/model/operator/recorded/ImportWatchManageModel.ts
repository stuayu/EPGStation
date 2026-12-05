import * as fs from 'fs';
import { inject, injectable } from 'inversify';
import * as path from 'path';
import FileUtil from '../../../util/FileUtil';
import EDCBFileNameParser from '../../recorded/import/EDCBFileNameParser';
import EDCBProgramTxtParser from '../../recorded/import/EDCBProgramTxtParser';
import ImportDirectoryScanner from '../../recorded/import/ImportDirectoryScanner';
import IChannelDB from '../../db/IChannelDB';
import IRecordedDB from '../../db/IRecordedDB';
import IConfigFile, { ImportDirInfo } from '../../IConfigFile';
import IConfiguration from '../../IConfiguration';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IRecordedManageModel from './IRecordedManageModel';
import IImportWatchManageModel, { ImportWatchDirStatus, ImportWatchStatus } from './IImportWatchManageModel';
import { resolveImportWatchConfig, ResolvedImportWatchConfig } from '../../recorded/import/ImportWatchConfig';
import { planImportReconcile, ReconcileDir, ReconcileFile } from '../../recorded/import/ImportWatchReconciler';
import IVideoFileDB from '../../db/IVideoFileDB';
import IVideoUtil from '../../api/video/IVideoUtil';
import ITsInfoAnalyzer, { TsInfo } from '../../recorded/ts/ITsInfoAnalyzer';
import {
    buildImportedVideoFilePathIndex,
    ImportedVideoFilePath,
    matchImportDuplicate,
    normalizeImportFilePath,
} from '../../../util/ImportDuplicateMatcher';
import { isImportTsFile } from '../../../util/ImportTsFileExtension';

type ImportCandidateOutcome = 'imported' | 'skipped' | 'failed';

/**
 * 取り込みフォルダー (config.importDirs) の自動監視。
 *
 * - config.importWatch が有効なあいだ、定期走査 (importWatchIntervalSec) とファイルの変更通知 (fs.watch、
 *   importWatchRealtime) で、配下の新規ファイルを自動で取り込む。通知が届かない共有フォルダー (NAS など) でも
 *   定期走査が働くので、どちらのフォルダーでも追従できる
 * - 取り込み済みの外部ファイルが無くなったとき (importWatchOnMissing)・フォルダーを設定から外したとき
 *   (importWatchOnDirRemoved) は、「印を付けて残す」か「猶予の後に登録だけを削除する」かを設定で選べる
 *   (実ファイルには決して触れない)。判断は ImportWatchReconciler (副作用なしの関数) に集約している
 * - 設定は実行のたびに読み直す (ホットリロード)
 */
@injectable()
export default class ImportWatchManageModel implements IImportWatchManageModel {
    private log: ILogger;
    private configuration: IConfiguration;
    private channelDB: IChannelDB;
    private recordedDB: IRecordedDB;
    private recordedManage: IRecordedManageModel;
    private tsInfoAnalyzer?: ITsInfoAnalyzer;
    private videoFileDB?: IVideoFileDB;
    private videoUtil?: IVideoUtil;

    private timer: NodeJS.Timeout | null = null;
    private stopped: boolean = true;
    private seen: Set<string> = new Set();
    private isTicking: boolean = false;
    // ファイルの変更通知。取り込みフォルダーの name ごと
    private watchers: Map<string, { path: string; watcher: fs.FSWatcher }> = new Map();
    // 変更通知が使えなかったフォルダー (name)。一定時間は再試行しない
    private watcherFailedAt: Map<string, number> = new Map();
    private eventTimer: NodeJS.Timeout | null = null;
    // 監視の状況 (getStatus が返す)
    private lastScan = {
        startedAt: null as number | null,
        finishedAt: null as number | null,
        durationMs: null as number | null,
        imported: 0,
        failed: 0,
        markedMissing: 0,
        markedDetached: 0,
        restored: 0,
        deleted: 0,
        error: null as string | null,
    };
    private nextScanAt: number | null = null;
    private dirStates: Map<string, { accessible: boolean; candidateCount: number | null }> = new Map();
    private readonly seenFilePath: string;
    private retryAttempts: Map<string, number> = new Map();

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('IChannelDB') channelDB: IChannelDB,
        @inject('IRecordedDB') recordedDB: IRecordedDB,
        @inject('IRecordedManageModel') recordedManage: IRecordedManageModel,
        @inject('ITsInfoAnalyzer') tsInfoAnalyzer?: ITsInfoAnalyzer,
        @inject('IVideoFileDB') videoFileDB?: IVideoFileDB,
        @inject('IVideoUtil') videoUtil?: IVideoUtil,
    ) {
        this.log = logger.getLogger();
        this.configuration = configuration;
        this.channelDB = channelDB;
        this.recordedDB = recordedDB;
        this.recordedManage = recordedManage;
        this.tsInfoAnalyzer = tsInfoAnalyzer;
        this.videoFileDB = videoFileDB;
        this.videoUtil = videoUtil;
        this.seenFilePath = path.join(__dirname, '..', '..', '..', '..', 'data', ImportWatchManageModel.FILE_NAME);
    }

    /**
     * 監視を始める。設定は実行のたびに読み直す。自動監視が無効なあいだは何もせず、有効になるのを待つ
     */
    public start(): void {
        if (this.stopped === false) {
            return;
        }
        this.stopped = false;
        this.loadSeen().catch(() => {});
        this.schedule(ImportWatchManageModel.FIRST_SCAN_DELAY_MS);
        this.log.system.info('import watch: started (settings are re-read on every run)');
    }

    /**
     * 監視を停止する
     */
    public stop(): void {
        this.stopped = true;
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        if (this.eventTimer !== null) {
            clearTimeout(this.eventTimer);
            this.eventTimer = null;
        }
        this.closeAllWatchers();
        this.nextScanAt = null;
    }

    /**
     * 今すぐ 1 回走査する (手動の再走査)
     * @return Promise<boolean> 始めたら true。走査中なら false
     */
    public async scanNow(): Promise<boolean> {
        if (this.isTicking === true) {
            return false;
        }
        const config = this.configuration.getConfig();
        if ((config.importDirs ?? []).length === 0) {
            throw new Error('ImportDirsAreNotConfigured');
        }
        this.tick(true).catch(err => {
            this.log.system.error('import watch scan error');
            this.log.system.error(err);
        });

        return true;
    }

    /**
     * 監視の状況を返す
     * @return Promise<ImportWatchStatus>
     */
    public async getStatus(): Promise<ImportWatchStatus> {
        const config = this.configuration.getConfig();
        const resolved = resolveImportWatchConfig(config);
        const tracked = new Map<string, { tracked: number; missing: number }>();
        if (typeof this.videoFileDB !== 'undefined') {
            for (const file of await this.videoFileDB.findExternal()) {
                const entry = tracked.get(file.parentDirectoryName) ?? { tracked: 0, missing: 0 };
                entry.tracked++;
                if (file.importStatus === 'missing') entry.missing++;
                tracked.set(file.parentDirectoryName, entry);
            }
        }

        const dirs: ImportWatchDirStatus[] = (config.importDirs ?? []).map(dir => {
            const state = this.dirStates.get(dir.name);
            const count = tracked.get(dir.name);

            return {
                name: dir.name,
                path: dir.path,
                accessible: state?.accessible ?? true,
                watching: this.watchers.has(dir.name),
                candidateCount: state?.candidateCount ?? null,
                trackedCount: count?.tracked ?? 0,
                missingCount: count?.missing ?? 0,
            };
        });

        return {
            enabled: resolved.enabled,
            intervalSec: resolved.intervalSec,
            realtime: resolved.realtime,
            onMissing: resolved.onMissing,
            missingGraceSec: resolved.missingGraceSec,
            onDirRemoved: resolved.onDirRemoved,
            scanning: this.isTicking,
            lastScanStartedAt: this.lastScan.startedAt,
            lastScanFinishedAt: this.lastScan.finishedAt,
            lastScanDurationMs: this.lastScan.durationMs,
            lastScanImported: this.lastScan.imported,
            lastScanFailed: this.lastScan.failed,
            lastScanMarkedMissing: this.lastScan.markedMissing,
            lastScanMarkedDetached: this.lastScan.markedDetached,
            lastScanRestored: this.lastScan.restored,
            lastScanDeleted: this.lastScan.deleted,
            lastScanError: this.lastScan.error,
            nextScanAt: this.nextScanAt,
            dirs,
        };
    }

    /**
     * 次の走査を予約する。実行のたびに設定を読み直し、自動監視が無効なら一定間隔で有効になるのを待つ
     * @param delayMs: number 待ち時間
     */
    private schedule(delayMs: number): void {
        if (this.stopped === true) {
            return;
        }
        if (this.timer !== null) {
            clearTimeout(this.timer);
        }
        this.nextScanAt = Date.now() + delayMs;
        this.timer = setTimeout(() => {
            this.timer = null;
            this.runScheduled().catch(err => {
                this.log.system.error('import watch tick error');
                this.log.system.error(err);
            });
        }, delayMs);
        // 監視のタイマーだけでプロセスを生かさない
        this.timer.unref();
    }

    private async runScheduled(): Promise<void> {
        if (this.stopped === true) {
            return;
        }
        const resolved = resolveImportWatchConfig(this.configuration.getConfig());

        if (resolved.enabled === false) {
            // 無効なあいだは走査も変更通知も止め、設定が有効になるのを待つ (手動の再走査は scanNow で行える)
            this.closeAllWatchers();
            this.nextScanAt = null;
            this.schedule(ImportWatchManageModel.DISABLED_RECHECK_MS);

            return;
        }
        // フォルダーが 1 つも無くても走査する (最後のフォルダーを外したときに、その録画へ「設定から外れた」の印を付けるため)
        try {
            await this.tick(false);
        } finally {
            this.schedule(resolved.intervalSec * 1000);
        }
    }

    /**
     * importDirs を走査し、新規ファイルの取り込みと、追跡中のファイルの状態の整理を行う
     * @param manual: boolean 手動の再走査か (自動監視が無効でも走査する)
     */
    private async tick(manual: boolean): Promise<void> {
        if (this.isTicking === true) {
            return;
        }
        this.isTicking = true;
        const startedAt = Date.now();
        const result = { imported: 0, failed: 0, markedMissing: 0, markedDetached: 0, restored: 0, deleted: 0 };
        let scanError: string | null = null;

        try {
            const config = this.configuration.getConfig();
            const resolved = resolveImportWatchConfig(config);
            const importDirs = config.importDirs ?? [];
            const channels = await this.channelDB.findAll();
            let importedPathIndex: Set<string> | null = null;
            const now = Date.now();

            for (const dir of importDirs) {
                const accessible = await this.isDirectoryReadable(dir.path);
                const state = { accessible, candidateCount: null as number | null };
                this.dirStates.set(dir.name, state);
                if (accessible === false) {
                    this.log.system.warn(`import watch: directory is not accessible, skip: ${dir.name}`);
                    continue;
                }

                const candidates = await ImportDirectoryScanner.scan(dir.path, true);
                state.candidateCount = candidates.length;

                for (const candidate of candidates) {
                    if (this.seen.has(candidate.filePath) === true) {
                        continue;
                    }
                    // 書き込み中のファイルは取り込まない (更新が止まってから、次の走査で取り込む)
                    if ((await this.isStillWriting(candidate.filePath, now)) === true) {
                        continue;
                    }

                    // 未処理候補が見つかった場合だけ索引を構築し、同一 tick 内で共有する。
                    importedPathIndex ??= await this.getImportedVideoFilePathIndex();
                    const outcome = await this.importCandidate(
                        candidate,
                        channels,
                        importedPathIndex,
                        config,
                        dir,
                    ).catch(err => {
                        const nextRetryCount = (this.retryAttempts.get(candidate.filePath) ?? 0) + 1;
                        this.retryAttempts.set(candidate.filePath, nextRetryCount);
                        this.log.system.warn(`import watch: failed to import ${candidate.filePath}`);
                        this.log.system.warn(err);

                        return 'failed' as const;
                    });

                    if (outcome === 'imported') result.imported++;
                    if (outcome === 'failed') result.failed++;
                    if (outcome !== 'failed') {
                        this.seen.add(candidate.filePath);
                    }
                }
            }

            await this.saveSeen();
            await this.reconcile(resolved, importDirs, now, result);
            this.syncWatchers(importDirs, resolved);
        } catch (err: any) {
            scanError = err instanceof Error ? err.message : String(err);
            throw err;
        } finally {
            this.isTicking = false;
            this.lastScan = {
                startedAt,
                finishedAt: Date.now(),
                durationMs: Date.now() - startedAt,
                ...result,
                error: scanError,
            };
            if (manual === true) {
                this.log.system.info(
                    `import watch: manual scan finished (imported ${result.imported}, failed ${result.failed})`,
                );
            }
        }
    }

    /**
     * 追跡中の外部ファイルの状態を整理する。判断は planImportReconcile (副作用なし) に任せ、ここでは適用だけを行う
     */
    private async reconcile(
        resolved: ResolvedImportWatchConfig,
        importDirs: ImportDirInfo[],
        now: number,
        result: { markedMissing: number; markedDetached: number; restored: number; deleted: number },
    ): Promise<void> {
        const videoFileDB = this.videoFileDB;
        if (typeof videoFileDB === 'undefined') {
            return;
        }
        const externals = await videoFileDB.findExternal();
        if (externals.length === 0) {
            return;
        }

        const dirMap = new Map<string, ReconcileDir>();
        for (const dir of importDirs) {
            dirMap.set(dir.name, { configured: true, accessible: this.dirStates.get(dir.name)?.accessible ?? true });
        }

        // 実ファイルの有無を調べる。ENOENT / ENOTDIR 以外のエラー (入出力エラー・切断など) は判断せず、そのフォルダーを触らない
        const files: ReconcileFile[] = [];
        const fullPaths = new Map<number, string>();
        const unsure = new Set<string>();
        for (let i = 0; i < externals.length; i += ImportWatchManageModel.STAT_CONCURRENCY) {
            const batch = externals.slice(i, i + ImportWatchManageModel.STAT_CONCURRENCY);
            const checked = await Promise.all(
                batch.map(async video => {
                    const dir = importDirs.find(d => d.name === video.parentDirectoryName);
                    if (typeof dir === 'undefined' || dirMap.get(dir.name)?.accessible === false) {
                        return { video, exists: true, fullPath: null as string | null };
                    }
                    const fullPath = path.join(dir.path, video.filePath);
                    const exists = await this.checkExists(fullPath);
                    if (exists === 'error') unsure.add(dir.name);

                    return { video, exists: exists !== 'no', fullPath };
                }),
            );
            for (const item of checked) {
                files.push({
                    videoFileId: item.video.id,
                    parentDirectoryName: item.video.parentDirectoryName,
                    importStatus:
                        item.video.importStatus === 'missing' || item.video.importStatus === 'detached'
                            ? item.video.importStatus
                            : null,
                    importStatusAt: item.video.importStatusAt === null ? null : Number(item.video.importStatusAt),
                    exists: item.exists,
                });
                if (item.fullPath !== null) fullPaths.set(item.video.id, item.fullPath);
            }
        }
        for (const name of unsure) {
            const entry = dirMap.get(name);
            if (typeof entry !== 'undefined') entry.accessible = false;
            const state = this.dirStates.get(name);
            if (typeof state !== 'undefined') state.accessible = false;
            this.log.system.warn(`import watch: could not check files, treat directory as unavailable: ${name}`);
        }

        const plan = planImportReconcile(files, dirMap, resolved, now);
        for (const item of plan) {
            try {
                if (item.action.kind === 'mark') {
                    await videoFileDB.updateImportStatus(item.videoFileId, item.action.status, item.action.at);
                    if (item.action.status === 'missing') result.markedMissing++;
                    else result.markedDetached++;
                    this.log.system.info(`import watch: video file ${item.videoFileId} marked ${item.action.status}`);
                } else if (item.action.kind === 'clear') {
                    await videoFileDB.updateImportStatus(item.videoFileId, null, null);
                    result.restored++;
                    this.log.system.info(`import watch: video file ${item.videoFileId} is available again`);
                } else if (item.action.kind === 'delete') {
                    // 実ファイルには触れない (外部ファイルの登録解除のみ)。プロテクトされた録画は削除せず印のまま残す
                    await this.recordedManage.deleteVideoFile(item.videoFileId);
                    const fullPath = fullPaths.get(item.videoFileId);
                    if (typeof fullPath !== 'undefined') this.seen.delete(fullPath);
                    result.deleted++;
                    this.log.system.info(
                        `import watch: video file ${item.videoFileId} registration deleted (${item.action.reason})`,
                    );
                }
            } catch (err: any) {
                this.log.system.warn(`import watch: failed to update video file ${item.videoFileId}`);
                this.log.system.warn(err);
            }
        }
        if (result.deleted > 0) {
            await this.saveSeen();
        }
    }

    /**
     * ファイルの変更通知の監視を、設定に合わせて開始・停止する。使えない環境 (共有フォルダーなど) では、
     * 一度だけ警告して定期走査に任せる
     */
    private syncWatchers(importDirs: ImportDirInfo[], resolved: ResolvedImportWatchConfig): void {
        const desired = new Map<string, string>();
        if (resolved.enabled === true && resolved.realtime === true) {
            for (const dir of importDirs) {
                if (this.dirStates.get(dir.name)?.accessible === true) desired.set(dir.name, dir.path);
            }
        }

        for (const [name, entry] of this.watchers) {
            if (desired.get(name) !== entry.path) {
                this.closeWatcher(name);
            }
        }
        const now = Date.now();
        for (const [name, dirPath] of desired) {
            if (this.watchers.has(name) === true) continue;
            const failedAt = this.watcherFailedAt.get(name);
            if (typeof failedAt !== 'undefined' && now - failedAt < ImportWatchManageModel.WATCHER_RETRY_MS) continue;

            try {
                const watcher = fs.watch(dirPath, { recursive: true, persistent: false }, (_event, filename) => {
                    this.onFileEvent(name, filename);
                });
                watcher.on('error', err => {
                    this.log.system.warn(`import watch: file event watcher failed, polling only: ${name}`);
                    this.log.system.warn(err);
                    this.watcherFailedAt.set(name, Date.now());
                    this.closeWatcher(name);
                });
                this.watchers.set(name, { path: dirPath, watcher });
            } catch (err: any) {
                this.watcherFailedAt.set(name, now);
                this.log.system.warn(`import watch: file event watcher is unavailable, polling only: ${name}`);
                this.log.system.warn(err);
            }
        }
    }

    private closeWatcher(name: string): void {
        const entry = this.watchers.get(name);
        if (typeof entry === 'undefined') return;
        try {
            entry.watcher.close();
        } catch {
            // すでに閉じている
        }
        this.watchers.delete(name);
    }

    private closeAllWatchers(): void {
        for (const name of Array.from(this.watchers.keys())) {
            this.closeWatcher(name);
        }
    }

    /**
     * ファイルの変更通知を受けたら、短い待ちの後に走査する。連続した通知 (書き込み中の更新) は 1 回にまとめる
     */
    private onFileEvent(_dirName: string, filename: string | Buffer | null): void {
        if (this.stopped === true) return;
        const name = filename === null ? '' : filename.toString();
        // 取り込み対象でないファイルの変更は無視する (サムネイル・一時ファイルなど)
        if (
            name !== '' &&
            ImportDirectoryScanner.VIDEO_EXTENSIONS.includes(path.extname(name).toLowerCase()) === false
        ) {
            return;
        }
        if (this.eventTimer !== null) return;
        this.eventTimer = setTimeout(() => {
            this.eventTimer = null;
            if (this.stopped === true || this.isTicking === true) return;
            const resolved = resolveImportWatchConfig(this.configuration.getConfig());
            if (resolved.enabled === false || resolved.realtime === false) return;
            this.tick(false).catch(err => {
                this.log.system.error('import watch event scan error');
                this.log.system.error(err);
            });
        }, ImportWatchManageModel.EVENT_DEBOUNCE_MS);
        this.eventTimer.unref();
    }

    private async isDirectoryReadable(dirPath: string): Promise<boolean> {
        try {
            await fs.promises.readdir(dirPath);

            return true;
        } catch {
            return false;
        }
    }

    private async checkExists(filePath: string): Promise<'yes' | 'no' | 'error'> {
        try {
            await fs.promises.stat(filePath);

            return 'yes';
        } catch (err: any) {
            return err?.code === 'ENOENT' || err?.code === 'ENOTDIR' ? 'no' : 'error';
        }
    }

    /**
     * ファイルがまだ書き込み中か (最後の更新から一定時間が経っていないか)
     */
    private async isStillWriting(filePath: string, now: number): Promise<boolean> {
        try {
            const stats = await fs.promises.stat(filePath);

            return now - stats.mtimeMs < ImportWatchManageModel.STABLE_AGE_MS;
        } catch {
            return false;
        }
    }

    /**
     * 1 ファイル分の自動取り込み処理
     */
    private async importCandidate(
        candidate: ImportDirectoryScanner.CandidateFile,
        channels: { id: number; name: string; halfWidthName: string; serviceId: number }[],
        importedPathIndex: Set<string> = new Set(),
        config: IConfigFile = this.configuration.getConfig(),
        watchDir?: ImportDirInfo,
    ): Promise<ImportCandidateOutcome> {
        const retryCount = this.retryAttempts.get(candidate.filePath) ?? 0;
        if (retryCount >= ImportWatchManageModel.MAX_RETRY_ATTEMPTS) {
            this.log.system.warn(`import watch: retry limit reached, skip: ${candidate.filePath}`);

            return 'skipped';
        }

        if (importedPathIndex.has(normalizeImportFilePath(candidate.filePath))) {
            this.log.system.info(`import watch: already imported, skip: ${candidate.filePath}`);
            this.retryAttempts.delete(candidate.filePath);

            return 'skipped';
        }

        const parsedName = path.parse(candidate.fileName);
        let name = parsedName.name;
        let channelName: string | undefined;
        let startAt: number | undefined;

        const fileNameResult = EDCBFileNameParser.parse(parsedName.name, config.importFileNamePatterns ?? []);
        if (fileNameResult !== null) {
            if (typeof fileNameResult.name === 'string') name = fileNameResult.name;
            channelName = fileNameResult.channelName;
            startAt = fileNameResult.startAt;
        }

        if (candidate.programTxtPath !== null) {
            try {
                const content = await FileUtil.readFile(candidate.programTxtPath);
                const parsed = EDCBProgramTxtParser.parse(content);
                if (typeof parsed.name === 'string') name = parsed.name;
                if (typeof parsed.channelName === 'string') channelName = parsed.channelName;
                if (typeof parsed.startAt === 'number') startAt = parsed.startAt;
            } catch (err: any) {
                // 読み取り失敗時は無視してファイル名からの推定値を使う
            }
        }

        // ファイル名 / program.txt から局を先に求め、分かれば TS 解析の対象 service_id を固定する。
        let channel =
            typeof channelName === 'string'
                ? channels.find(
                      c =>
                          c.name === channelName ||
                          c.halfWidthName === channelName ||
                          c.name.includes(channelName as string),
                  )
                : undefined;
        const expectedServiceId = channel?.serviceId ?? null;
        const tsInfo = await this.analyzeTsInfo(candidate.filePath, expectedServiceId);
        if (tsInfo?.eventName !== null && typeof tsInfo?.eventName === 'string') name = tsInfo.eventName;
        if (tsInfo?.serviceName !== null && typeof tsInfo?.serviceName === 'string') channelName = tsInfo.serviceName;
        if (tsInfo?.eventStartAt !== null && typeof tsInfo?.eventStartAt === 'number') startAt = tsInfo.eventStartAt;

        let tsChannel: { id: number; name: string; halfWidthName: string; serviceId: number } | null = null;
        if (tsInfo !== null && tsInfo.networkId !== null && tsInfo.serviceId !== null) {
            tsChannel = await this.channelDB
                .findNetworkIdAndServiceId(tsInfo.networkId, tsInfo.serviceId)
                .catch(() => null);
        }
        if (typeof channel !== 'undefined' && tsInfo?.serviceId !== null && typeof tsInfo?.serviceId === 'number') {
            if (channel.serviceId !== tsInfo.serviceId || (tsChannel !== null && tsChannel.id !== channel.id)) {
                this.log.system.warn(`import watch: channel metadata mismatch, skip: ${candidate.filePath}`);

                return 'skipped';
            }
        } else if (typeof channel === 'undefined' && tsChannel !== null) {
            channel = tsChannel;
        }
        if (typeof channel === 'undefined' && typeof channelName === 'string') {
            channel = channels.find(
                c =>
                    c.name === channelName || c.halfWidthName === channelName || c.name.includes(channelName as string),
            );
        }

        if (typeof channel === 'undefined') {
            this.log.system.info(`import watch: channel could not be estimated, skip: ${candidate.filePath}`);

            return 'skipped';
        }

        if (typeof startAt !== 'number') {
            const stats = await FileUtil.stat(candidate.filePath);
            startAt = Math.floor(stats.mtimeMs);
        }

        // 局・時刻の候補から強一致だけ既存番組へ追加し、弱一致は従来どおり取り込まない。
        const duplicates = await this.recordedDB.findDuplicateCandidates(
            channel.id,
            startAt,
            ImportWatchManageModel.DUPLICATE_TOLERANCE_MS,
        );
        const match = matchImportDuplicate(
            { channelId: channel.id, startAt, name, tsInfo },
            duplicates,
            ImportWatchManageModel.DUPLICATE_TOLERANCE_MS,
        );
        if (match.matchedRecordedId === null && duplicates.length > 0) {
            this.log.system.info(`import watch: duplicate detected, skip: ${candidate.filePath}`);

            return 'skipped';
        }

        // 取り込み先の親ディレクトリ名は、このファイルを見つけたフォルダーの名前 (複数フォルダーを設定していても取り違えない)
        const dirName = watchDir?.name ?? (config.importDirs ?? [])[0]?.name;
        if (typeof dirName === 'undefined') {
            return 'skipped';
        }

        const ext = path.extname(candidate.fileName).toLowerCase();
        const fileType = isImportTsFile(candidate.fileName) || ext === '.m2p' ? 'ts' : 'encoded';
        const mode = config.importDefaultMode ?? 'register';
        const parentDirectoryName = mode === 'move' ? config.recorded?.[0]?.name : dirName;

        const [result] = await this.recordedManage.importExternalRecordedFiles([
            {
                localFilePath: candidate.filePath,
                parentDirectoryName: parentDirectoryName ?? '',
                fileType,
                channelId: channel.id,
                mode,
                name,
                startAt,
                duplicateAction: match.matchedRecordedId === null ? undefined : 'add',
                duplicateRecordedId: match.matchedRecordedId ?? undefined,
            },
        ]);

        if (result?.imported === true) {
            this.retryAttempts.delete(candidate.filePath);
            this.log.system.info(`import watch: imported ${candidate.filePath}`);

            return 'imported';
        }

        if (typeof result?.error === 'string') {
            const nextRetryCount = retryCount + 1;
            this.retryAttempts.set(candidate.filePath, nextRetryCount);
            this.log.system.warn(
                `import watch: import failed (${nextRetryCount}/${ImportWatchManageModel.MAX_RETRY_ATTEMPTS}): ${candidate.filePath}: ${result.error}`,
            );

            return 'failed';
        }

        this.retryAttempts.delete(candidate.filePath);
        this.log.system.info(`import watch: skipped ${candidate.filePath}`);

        return 'skipped';
    }

    /**
     * 監視対象 TS の PSI/SI を解析する。
     * @param filePath: string TS ファイルパス
     * @return Promise<TsInfo | null> 解析できない場合は null
     */
    private async analyzeTsInfo(filePath: string, expectedServiceId: number | null): Promise<TsInfo | null> {
        if (isImportTsFile(filePath) === false || typeof this.tsInfoAnalyzer === 'undefined') return null;

        return await (
            expectedServiceId === null
                ? this.tsInfoAnalyzer.analyze(filePath)
                : this.tsInfoAnalyzer.analyze(filePath, { expectedServiceId })
        ).catch(() => null);
    }

    /**
     * 登録済み video_file の実パスを一括で取得する。
     * @return Promise<Set<string>> 比較用に正規化したパス集合
     */
    private async getImportedVideoFilePathIndex(): Promise<Set<string>> {
        const videoFileDB = this.videoFileDB;
        const videoUtil = this.videoUtil;
        if (typeof videoFileDB === 'undefined' || typeof videoUtil === 'undefined') return new Set();

        const files: ImportedVideoFilePath[] = [];
        for (const videoFile of await videoFileDB.findAll()) {
            const filePath = videoUtil.getFullFilePathFromVideoFile(videoFile);
            if (filePath !== null) {
                files.push({ filePath, videoFileId: videoFile.id, recordedId: videoFile.recordedId });
            }
        }

        return new Set((await buildImportedVideoFilePathIndex(files)).keys());
    }

    private async loadSeen(): Promise<void> {
        try {
            const content = await FileUtil.readFile(this.seenFilePath);
            const list: string[] = JSON.parse(content);
            this.seen = new Set(list);
        } catch (err: any) {
            this.seen = new Set();
        }
    }

    private async saveSeen(): Promise<void> {
        try {
            await FileUtil.writeFile(this.seenFilePath, JSON.stringify(Array.from(this.seen)));
        } catch (err: any) {
            this.log.system.error('failed to save import watch seen state');
            this.log.system.error(err);
        }
    }

    private static readonly FILE_NAME = 'importWatchSeen.json';
    // 重複とみなす時刻の許容誤差 (ms)
    private static readonly DUPLICATE_TOLERANCE_MS = 5 * 60 * 1000;
    // DB / ファイルシステムの一時障害を再試行するが、監視ログを無限に増やさない
    private static readonly MAX_RETRY_ATTEMPTS = 3;
    // 起動してから最初の走査までの待ち (ms)
    private static readonly FIRST_SCAN_DELAY_MS = 10 * 1000;
    // 自動監視が無効なあいだ、設定を見直す間隔 (ms)
    private static readonly DISABLED_RECHECK_MS = 60 * 1000;
    // ファイルの変更通知を受けてから走査するまでの待ち (ms。連続した通知をまとめる)
    private static readonly EVENT_DEBOUNCE_MS = 5 * 1000;
    // 最後の更新からこれだけ経ったファイルを取り込む (書き込み中のファイルを避ける) (ms)
    private static readonly STABLE_AGE_MS = 30 * 1000;
    // 変更通知が使えなかったフォルダーを再試行する間隔 (ms)
    private static readonly WATCHER_RETRY_MS = 10 * 60 * 1000;
    // 実ファイルの有無を同時に調べる数
    private static readonly STAT_CONCURRENCY = 16;
}
