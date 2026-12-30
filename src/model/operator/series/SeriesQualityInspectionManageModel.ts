import { inject, injectable } from 'inversify';
import { isFeatureEnabled } from '../../FeatureFlags';
import VideoQualityInspectionRecord from '../../../db/entities/VideoQualityInspection';
import IAppSettingDB from '../../db/IAppSettingDB';
import IVideoFileDB from '../../db/IVideoFileDB';
import { withLocalVideoReference } from '../storage/LocalRecordingReference';
import IVideoQualityInspectionDB, {
    QualityInspectionCandidateRow,
    QualityInspectionPatch,
    QualityInspectionScopeFilter,
} from '../../db/IVideoQualityInspectionDB';
import IConfiguration from '../../IConfiguration';
import IConfigFile from '../../IConfigFile';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IRecordingManageModel from '../recording/IRecordingManageModel';
import IVideoQualityInspectModel, { QualityFileStat } from '../../video/IVideoQualityInspectModel';
import {
    decideQualityInspection,
    MAX_QUALITY_INSPECTION_TRANSIENT_ATTEMPTS,
    QUALITY_INSPECTION_ANALYSIS_VERSION,
    QUALITY_INSPECTION_STORAGE_OFFLINE_RETRY_MS,
    qualityInspectionRetryDelayMs,
    QualityInspectionState,
    resolveSeriesQualityInspectionSettings,
    SeriesQualityInspectionSettings,
    serializeQualityInspectionSummary,
} from '../../series/SeriesQualityInspectionPolicy';
import ISeriesMaintenanceLock from './ISeriesMaintenanceLock';
import ISeriesQualityInspectionManageModel, {
    IIPCServerProvider,
    SeriesQualityInspectionOption,
    SeriesQualityInspectionScope,
    SeriesQualityInspectionStatus,
} from './ISeriesQualityInspectionManageModel';

// 1 日 (ms)。analysis-failed の再確認期限 (日) を ms へ換算する
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 録画品質の自動検査 (SERIES-05) の実行主体 (Operator のみで動く)。メタデータ修復 (SERIES-04) とは別のジョブ。
 * - 同時に検査するのは 1 ファイルだけ (逐次。ffprobe を並列に走らせない)
 * - 録画中の録画は候補にしない。保存先が見えないファイルは削除扱いにせず storage-offline で再試行を待つ
 * - 検査済みで、サイズ・更新時刻・検査版が変わっていないファイルは再検査しない (stat だけで飛ばす)
 * - 録画・エンコード・配信の負荷があるあいだは、開始を抑止し (定期実行) 、実行中は間隔を広げる
 * - 保守ジョブ (修復・バックフィル・放送回コメント修復) と排他する
 * - 状態は動画ファイルごとに video_quality_inspection へ残るので、停止・再起動のあとも続きから再開できる
 */
@injectable()
export default class SeriesQualityInspectionManageModel implements ISeriesQualityInspectionManageModel {
    // 負荷があるあいだは、ファイル間の待ちを通常の何倍にして負荷を抑えるか
    private static readonly THROTTLE_FACTOR = 4;
    // 候補をまとめて取る件数
    private static readonly CHUNK_SIZE = 100;
    // 排他で開始できなかった定期実行を再試行するまでの待ち (ms)
    private static readonly BUSY_RETRY_MS = 10 * 60 * 1000;
    // 永続化する実行サマリーの設定キー
    private static readonly SETTING_KEY = 'seriesQualityInspection';

    private log: ILogger;
    private config: IConfiguration;
    private db: IVideoQualityInspectionDB;
    private inspector: IVideoQualityInspectModel;
    private lock: ISeriesMaintenanceLock;
    private recording: IRecordingManageModel;
    private ipcProvider: IIPCServerProvider;
    private settingsDB: IAppSettingDB;

    private running: boolean = false;
    private cancelRequested: boolean = false;
    private scheduled: boolean = false;
    private timer: NodeJS.Timeout | null = null;
    private nextRunAt: number | null = null;
    private runDone: Promise<void> | null = null;
    private lastRunAt: number | null = null;
    private persistedLoading: Promise<void> | null = null;
    private current: Omit<SeriesQualityInspectionStatus, 'stateCounts' | 'nextRunAt' | 'lastRunAt'> =
        SeriesQualityInspectionManageModel.initialStatus();

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') config: IConfiguration,
        @inject('IVideoQualityInspectionDB') db: IVideoQualityInspectionDB,
        @inject('IVideoQualityInspectModel') inspector: IVideoQualityInspectModel,
        @inject('ISeriesMaintenanceLock') lock: ISeriesMaintenanceLock,
        @inject('IRecordingManageModel') recording: IRecordingManageModel,
        @inject('IIPCServerProvider') ipcProvider: IIPCServerProvider,
        @inject('IAppSettingDB') settingsDB: IAppSettingDB,
        @inject('IVideoFileDB') private readonly videoFileDB: IVideoFileDB,
    ) {
        this.log = logger.getLogger();
        this.config = config;
        this.db = db;
        this.inspector = inspector;
        this.lock = lock;
        this.recording = recording;
        this.ipcProvider = ipcProvider;
        this.settingsDB = settingsDB;
    }

    /**
     * 録画品質の自動検査を開始する。実行はバックグラウンドで続く
     * @param option: SeriesQualityInspectionOption
     * @return Promise<SeriesQualityInspectionStatus>
     */
    public async start(option: SeriesQualityInspectionOption = {}): Promise<SeriesQualityInspectionStatus> {
        if (this.running) return await this.getStatus();

        const scope: SeriesQualityInspectionScope = option.scope ?? 'all';
        if (scope !== 'all' && scope !== 'series' && scope !== 'recorded') throw new Error('InvalidRequestBody');
        const seriesIds = SeriesQualityInspectionManageModel.positiveIds(option.seriesIds);
        const recordedIds = SeriesQualityInspectionManageModel.positiveIds(option.recordedIds);
        if (scope === 'series' && seriesIds.length === 0) throw new Error('InvalidRequestBody');
        if (scope === 'recorded' && recordedIds.length === 0) throw new Error('InvalidRequestBody');

        // 保守ジョブとの排他。await の前に取って二重起動の隙間を作らない
        if (this.lock.tryAcquire('quality-inspection') === false) throw new Error('SeriesMaintenanceIsBusy');
        this.running = true;
        try {
            await this.loadPersisted();
            const settings = this.settings();
            const filter: QualityInspectionScopeFilter = {
                scope,
                seriesIds: scope === 'series' ? seriesIds : undefined,
                recordedIds: scope === 'recorded' ? recordedIds : undefined,
            };
            this.cancelRequested = false;
            this.current = {
                state: 'running',
                scope,
                startedAt: Date.now(),
                finishedAt: null,
                error: null,
                total: 0,
                processed: 0,
                inspected: 0,
                skipped: 0,
                transientFailed: 0,
                storageOffline: 0,
                analysisFailed: 0,
                excluded: 0,
                throttled: 0,
                limitReached: false,
                lastVideoFileId: 0,
            };
            this.log.system.info(
                `series quality inspection: start (scope=${scope}, seriesIds=${seriesIds.join(',') || 'なし'}, ` +
                    `recordedIds=${recordedIds.length}, maxItemsPerRun=${settings.maxItemsPerRun})`,
            );
            this.runDone = this.execute(filter, settings).finally(() => {
                this.running = false;
                this.lock.release('quality-inspection');
            });
        } catch (err) {
            this.running = false;
            this.lock.release('quality-inspection');
            throw err;
        }

        return await this.getStatus();
    }

    /**
     * 進捗・直近の実行結果・検査状態の件数を返す
     * @return Promise<SeriesQualityInspectionStatus>
     */
    public async getStatus(): Promise<SeriesQualityInspectionStatus> {
        await this.loadPersisted();
        const stateCounts = await this.db.countByState();

        return {
            ...this.current,
            lastRunAt: this.lastRunAt,
            nextRunAt: this.nextRunAt,
            stateCounts: stateCounts,
        };
    }

    /**
     * 実行中の検査を止める (処理中のファイルが終わった時点で止まる)
     * @return Promise<void>
     */
    public async cancel(): Promise<void> {
        if (this.running) this.cancelRequested = true;
    }

    /**
     * 初回の実行と定期実行を予約する
     */
    public schedule(): void {
        if (this.scheduled) return;
        this.scheduled = true;

        const config = this.config.getConfig();
        if (isFeatureEnabled(config, 'seriesLibrary') === false) return;
        const settings = this.settings(config);
        if (settings.enable === false) return;

        this.armTimer(settings.delayMs);
        this.log.system.info(
            `series quality inspection: scheduled (first run in ${Math.round(settings.delayMs / 1000)} sec)`,
        );
    }

    /**
     * 実行本体。候補の動画ファイルを id 順にまとめて取り、1 件ずつ確かめる。
     * 途中でキャンセルされても、処理中の 1 件が終わった時点で止まる (状態は保存済み)
     * @param filter: QualityInspectionScopeFilter
     * @param settings: SeriesQualityInspectionSettings
     */
    private async execute(
        filter: QualityInspectionScopeFilter,
        settings: SeriesQualityInspectionSettings,
    ): Promise<void> {
        try {
            const reset = await this.db.resetRunning(Date.now());
            if (reset > 0)
                this.log.system.info(`series quality inspection: reset ${reset} interrupted files to pending`);

            this.current.total = await this.db.countCandidates(filter);

            let afterId = 0;
            for (;;) {
                if (this.cancelRequested) {
                    this.finish('canceled', null, settings);
                    return;
                }

                const rows = await this.db.findCandidates(
                    afterId,
                    SeriesQualityInspectionManageModel.CHUNK_SIZE,
                    filter,
                );
                if (rows.length === 0) {
                    this.finish('completed', null, settings);
                    return;
                }

                for (const row of rows) {
                    if (this.cancelRequested) break;
                    if (this.current.processed >= settings.maxItemsPerRun) {
                        this.current.limitReached = true;
                        break;
                    }
                    afterId = row.videoFileId;
                    const attempted = await this.processOne(row, settings);
                    if (attempted) await this.sleep(await this.itemIntervalMs(settings));
                }

                if (this.current.limitReached) {
                    this.finish('completed', null, settings);
                    return;
                }
            }
        } catch (err) {
            this.log.system.error('series quality inspection: failed');
            this.log.system.error(err);
            this.finish('failed', err instanceof Error ? err.message : String(err), settings);
        }
    }

    /**
     * 動画ファイル 1 件を確かめ、必要なら検査して結果を保存する
     * @param row: QualityInspectionCandidateRow
     * @param settings: SeriesQualityInspectionSettings
     * @return Promise<boolean> ffprobe 等の検査を試みたら true (待ちを挟む対象)。変化なし・期限内は false
     */
    private async processOne(
        row: QualityInspectionCandidateRow,
        settings: SeriesQualityInspectionSettings,
    ): Promise<boolean> {
        this.current.lastVideoFileId = row.videoFileId;
        try {
            return await withLocalVideoReference(this.videoFileDB, row.videoFileId, async () => {
                const latest = await this.videoFileDB.findId(row.videoFileId);
                if (
                    latest === null ||
                    latest.recordedId !== row.recordedId ||
                    latest.parentDirectoryName !== row.parentDirectoryName ||
                    latest.filePath !== row.filePath ||
                    latest.type !== row.type
                ) {
                    this.current.skipped++;
                    return false;
                }
                return this.processOneInner({ ...row, size: Number(latest.size) }, settings);
            });
        } catch (err) {
            if (!(err instanceof Error) || err.message !== 'RecordingFileReferenceBusy') throw err;
            this.current.skipped++;
            return false;
        }
    }

    private async processOneInner(
        row: QualityInspectionCandidateRow,
        settings: SeriesQualityInspectionSettings,
    ): Promise<boolean> {
        const now = Date.now();

        try {
            const prev = await this.db.findByVideoFileId(row.videoFileId);
            const stat = await this.inspector.stat(row);

            if (stat.kind === 'offline') {
                if (this.isBackingOff(prev, 'storage-offline', now)) {
                    this.current.skipped++;
                    return false;
                }
                await this.saveFailure(
                    row,
                    'storage-offline',
                    'storage-offline',
                    prev,
                    now,
                    now + QUALITY_INSPECTION_STORAGE_OFFLINE_RETRY_MS,
                );
                this.current.storageOffline++;
                this.current.processed++;
                return true;
            }

            if (stat.kind === 'missing') {
                if (this.isBackingOff(prev, 'analysis-failed', now)) {
                    this.current.skipped++;
                    return false;
                }
                await this.saveFailure(
                    row,
                    'analysis-failed',
                    'missing-file',
                    prev,
                    now,
                    now + settings.recheckDays * DAY_MS,
                );
                this.current.analysisFailed++;
                this.current.processed++;
                return true;
            }

            const decision = decideQualityInspection(
                prev === null
                    ? null
                    : {
                          state: prev.state as QualityInspectionState,
                          fileSize: prev.fileSize === null ? null : Number(prev.fileSize),
                          fileMtimeMs: prev.fileMtimeMs === null ? null : Number(prev.fileMtimeMs),
                          analysisVersion: Number(prev.analysisVersion),
                          attemptCount: Number(prev.attemptCount),
                          nextAttemptAt: prev.nextAttemptAt === null ? null : Number(prev.nextAttemptAt),
                      },
                stat,
                QUALITY_INSPECTION_ANALYSIS_VERSION,
                now,
            );
            if (decision !== 'inspect') {
                this.current.skipped++;
                return false;
            }

            return await this.inspectAndSave(row, stat, prev, settings, now);
        } catch (err) {
            // 想定外の例外は 1 ファイルの失敗として記録し、残りは続ける
            this.log.system.error(`series quality inspection: failed videoFileId=${row.videoFileId}`);
            this.log.system.error(err);
            const attempts = Number((await this.db.findByVideoFileId(row.videoFileId))?.attemptCount ?? 0) + 1;
            await this.db.save(
                row.videoFileId,
                row.recordedId,
                {
                    state: 'transient-failed',
                    reason: 'error',
                    attemptCount: attempts,
                    lastAttemptAt: now,
                    nextAttemptAt: now + qualityInspectionRetryDelayMs(attempts),
                },
                now,
            );
            this.current.transientFailed++;
            this.current.processed++;
            return true;
        }
    }

    /**
     * 変化のあったファイル (または未検査) を ffprobe で検査し、結果を保存する
     * @param row: QualityInspectionCandidateRow
     * @param stat: 今のファイル
     * @param prev: 保存済みの検査行 (無ければ null)
     * @param settings: SeriesQualityInspectionSettings
     * @param now: number
     * @return Promise<boolean> 検査を試みたら true
     */
    private async inspectAndSave(
        row: QualityInspectionCandidateRow,
        stat: Extract<QualityFileStat, { kind: 'ok' }>,
        prev: VideoQualityInspectionRecord | null,
        settings: SeriesQualityInspectionSettings,
        now: number,
    ): Promise<boolean> {
        // 検査中の状態を残す (異常終了時に running のまま残っても次回の開始で pending へ戻す)
        await this.db.save(
            row.videoFileId,
            row.recordedId,
            {
                state: 'running',
                reason: null,
                attemptCount: Number(prev?.attemptCount ?? 0),
                lastAttemptAt: now,
                nextAttemptAt: null,
            },
            now,
        );

        const expectedMs =
            row.recordedStartAt !== null && row.recordedEndAt !== null && row.recordedEndAt > row.recordedStartAt
                ? row.recordedEndAt - row.recordedStartAt
                : null;
        const outcome = await this.inspector.inspect(row, stat, expectedMs);
        this.current.processed++;

        if (outcome.kind === 'inspected') {
            await this.db.save(
                row.videoFileId,
                row.recordedId,
                {
                    state: 'inspected',
                    reason: null,
                    attemptCount: 0,
                    lastAttemptAt: now,
                    nextAttemptAt: null,
                    inspectedAt: now,
                    analysisVersion: QUALITY_INSPECTION_ANALYSIS_VERSION,
                    fileSize: stat.size,
                    fileMtimeMs: stat.mtimeMs,
                    summaryJson: serializeQualityInspectionSummary(outcome.summary),
                },
                now,
            );
            this.current.inspected++;
            return true;
        }

        if (outcome.kind === 'transient-failed') {
            const attempts = Number(prev?.attemptCount ?? 0) + 1;
            if (attempts > MAX_QUALITY_INSPECTION_TRANSIENT_ATTEMPTS) {
                // 連続失敗が上限に達した。無限に即時再試行せず、解析失敗として再確認期限まで待つ
                await this.saveFailure(
                    row,
                    'analysis-failed',
                    'retry-exhausted',
                    prev,
                    now,
                    now + settings.recheckDays * DAY_MS,
                    stat,
                );
                this.current.analysisFailed++;
                return true;
            }
            await this.db.save(
                row.videoFileId,
                row.recordedId,
                {
                    state: 'transient-failed',
                    reason: outcome.reason,
                    attemptCount: attempts,
                    lastAttemptAt: now,
                    nextAttemptAt: now + qualityInspectionRetryDelayMs(attempts),
                    fileSize: stat.size,
                    fileMtimeMs: stat.mtimeMs,
                },
                now,
            );
            this.current.transientFailed++;
            return true;
        }

        if (outcome.kind === 'storage-offline') {
            await this.saveFailure(
                row,
                'storage-offline',
                'storage-offline',
                prev,
                now,
                now + QUALITY_INSPECTION_STORAGE_OFFLINE_RETRY_MS,
            );
            this.current.storageOffline++;
            return true;
        }

        // ffprobe の失敗・ファイル欠落: 同じファイルなら recheckDays の期限まで再検査しない
        await this.saveFailure(
            row,
            'analysis-failed',
            outcome.reason,
            prev,
            now,
            now + settings.recheckDays * DAY_MS,
            stat,
        );
        this.current.analysisFailed++;
        return true;
    }

    /**
     * 失敗系の状態を保存する。検査結果の要約と検査済みの記録は残さない (古い結果を使わない)
     * @param row: QualityInspectionCandidateRow
     * @param state: QualityInspectionState
     * @param reason: string
     * @param prev: 保存済みの検査行 (無ければ null)
     * @param now: number
     * @param nextAttemptAt: number
     * @param stat: 検査したファイル (分かる場合のみ。保存先の切断では分からない)
     */
    private async saveFailure(
        row: QualityInspectionCandidateRow,
        state: QualityInspectionState,
        reason: string,
        prev: VideoQualityInspectionRecord | null,
        now: number,
        nextAttemptAt: number,
        stat?: { size: number; mtimeMs: number },
    ): Promise<void> {
        const patch: QualityInspectionPatch = {
            state,
            reason,
            // 保存先の切断は連続失敗に数えない。解析の失敗は次の試行を 1 増やす
            attemptCount:
                state === 'storage-offline' ? Number(prev?.attemptCount ?? 0) : Number(prev?.attemptCount ?? 0) + 1,
            lastAttemptAt: now,
            nextAttemptAt,
        };
        if (stat !== undefined) {
            patch.fileSize = stat.size;
            patch.fileMtimeMs = stat.mtimeMs;
            patch.summaryJson = null;
            patch.analysisVersion = QUALITY_INSPECTION_ANALYSIS_VERSION;
        }
        await this.db.save(row.videoFileId, row.recordedId, patch, now);
    }

    /**
     * 失敗系の再試行期限より前か (同じ状態で期限内なら触らない)
     * @param prev: 保存済みの検査行
     * @param state: QualityInspectionState
     * @param now: number
     * @return boolean
     */
    private isBackingOff(
        prev: VideoQualityInspectionRecord | null,
        state: QualityInspectionState,
        now: number,
    ): boolean {
        return prev !== null && prev.state === state && prev.nextAttemptAt !== null && Number(prev.nextAttemptAt) > now;
    }

    /**
     * 実行を終わらせ、結果を保存して定期実行を予約する
     * @param state: 終了時の状態
     * @param error: string | null
     * @param settings: SeriesQualityInspectionSettings
     */
    private finish(
        state: 'completed' | 'canceled' | 'failed',
        error: string | null,
        settings: SeriesQualityInspectionSettings,
    ): void {
        this.current.state = state;
        this.current.error = error;
        this.current.finishedAt = Date.now();
        this.lastRunAt = this.current.finishedAt;
        this.log.system.info(
            `series quality inspection: ${state} (processed=${this.current.processed}, inspected=${this.current.inspected}, ` +
                `skipped=${this.current.skipped}, transientFailed=${this.current.transientFailed}, ` +
                `storageOffline=${this.current.storageOffline}, analysisFailed=${this.current.analysisFailed})`,
        );
        void this.persistSummary().catch(err => {
            this.log.system.error('series quality inspection: failed to persist summary');
            this.log.system.error(err);
        });

        // 定期実行は今回の実行の終わりから間隔を置く。キャンセルされた場合も次回は予約する
        if (this.scheduled && this.isScheduleEnabled()) this.armTimer(settings.intervalMs);
    }

    /**
     * 定期実行の予約タイマーを仕掛ける (unref して終了を妨げない)
     * @param ms: number
     */
    private armTimer(ms: number): void {
        if (this.timer !== null) clearTimeout(this.timer);
        this.nextRunAt = Date.now() + ms;
        this.timer = setTimeout(() => {
            this.timer = null;
            this.nextRunAt = null;
            void this.runScheduled();
        }, ms);
        if (typeof this.timer.unref === 'function') this.timer.unref();
    }

    /**
     * 定期実行 1 回分。録画・エンコード・配信の負荷があるとき、または保守ジョブと競合したときは少し後に再試行する
     */
    private async runScheduled(): Promise<void> {
        try {
            if (this.isScheduleEnabled() === false) return;
            if (this.running === false) {
                // 録画・エンコード・ライブ配信の最中は開始を抑止する (負荷を優先する)
                if (await this.isBusyNow(true)) {
                    this.log.system.info('series quality inspection: scheduled run postponed (recording or streaming)');
                    this.armTimer(SeriesQualityInspectionManageModel.BUSY_RETRY_MS);
                    return;
                }
                await this.start({ scope: 'all' });
            }
            if (this.runDone !== null) await this.runDone;
        } catch (err) {
            if (err instanceof Error && err.message === 'SeriesMaintenanceIsBusy') {
                this.log.system.info(
                    'series quality inspection: scheduled run postponed (another maintenance job is running)',
                );
                this.armTimer(SeriesQualityInspectionManageModel.BUSY_RETRY_MS);
                return;
            }
            this.log.system.error('series quality inspection: scheduled run failed');
            this.log.system.error(err);
            this.armTimer(SeriesQualityInspectionManageModel.BUSY_RETRY_MS);
        }
    }

    /**
     * 定期実行が有効か (機能フラグと設定の両方を見る。設定は実行のたびに読み直す)
     * @return boolean
     */
    private isScheduleEnabled(): boolean {
        const config = this.config.getConfig();

        return isFeatureEnabled(config, 'seriesLibrary') && this.settings(config).enable;
    }

    /**
     * 設定を既定値つきで読む
     * @param config: IConfigFile 省略時は現在の設定
     * @return SeriesQualityInspectionSettings
     */
    private settings(config: IConfigFile = this.config.getConfig()): SeriesQualityInspectionSettings {
        return resolveSeriesQualityInspectionSettings(config.seriesQualityInspection);
    }

    /**
     * 負荷の有無。録画・録画準備・エンコード実行・ライブ配信・録画配信のいずれかがあれば負荷ありとみなす。
     * startOnly が true のときは開始の抑止に使うため、エンコードの待ちは含めない (待ちは進行を止めない)
     * @param startOnly: boolean 開始判定のときは true
     * @return boolean
     */
    private async isBusyNow(startOnly: boolean = false): Promise<boolean> {
        try {
            const counts = this.recording.getPowerCounts();
            if (counts.recordingCount > 0 || counts.recordingPreparationCount > 0) return true;
        } catch {
            // 録画の状態が取れなければ、負荷なしとして扱う (録画中の判定は他の経路でも行う)
        }
        try {
            const activity = (await this.ipcProvider()).getPowerActivity();
            if (activity.liveStreamCount > 0 || activity.recordedStreamCount > 0) return true;
            if (activity.encodeRunningCount > 0) return true;
            return startOnly === false && activity.encodeWaitingCount > 0;
        } catch {
            return false;
        }
    }

    /**
     * ファイル 1 件ごとの待ち時間 (ms)。負荷があるあいだは延ばす
     * @param settings: SeriesQualityInspectionSettings
     * @return number
     */
    private async itemIntervalMs(settings: SeriesQualityInspectionSettings): Promise<number> {
        if ((await this.isBusyNow()) === false) return settings.itemIntervalMs;
        // 録画・配信の負荷があるあいだは待ちを延ばす (止めはしない)
        this.current.throttled++;
        return settings.itemIntervalMs * SeriesQualityInspectionManageModel.THROTTLE_FACTOR;
    }

    /**
     * 直近の実行時刻などを永続状態から読む (プロセス生存期間中 1 度だけ)
     */
    private loadPersisted(): Promise<void> {
        if (this.persistedLoading === null) {
            this.persistedLoading = this.settingsDB
                .getAll()
                .then(all => {
                    const saved = (all as Record<string, unknown>)[SeriesQualityInspectionManageModel.SETTING_KEY];
                    if (saved && typeof saved === 'object') {
                        const at = (saved as { lastRunAt?: unknown }).lastRunAt;
                        if (typeof at === 'number') this.lastRunAt = at;
                    }
                })
                .catch(err => {
                    this.persistedLoading = null;
                    throw err;
                });
        }

        return this.persistedLoading;
    }

    /**
     * 直近の実行サマリーを永続化する (再起動後も最終実行日時を見られるようにする)
     */
    private async persistSummary(): Promise<void> {
        await this.settingsDB.upsert({
            [SeriesQualityInspectionManageModel.SETTING_KEY]: {
                lastRunAt: this.lastRunAt,
                lastState: this.current.state,
                processed: this.current.processed,
                inspected: this.current.inspected,
                skipped: this.current.skipped,
                transientFailed: this.current.transientFailed,
                storageOffline: this.current.storageOffline,
                analysisFailed: this.current.analysisFailed,
            },
        });
    }

    private sleep(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * 正の整数の ID だけを重複なく残す
     * @param value: number[] | undefined
     * @return number[]
     */
    private static positiveIds(value: number[] | undefined): number[] {
        if (Array.isArray(value) === false) return [];

        return [...new Set(value.filter(x => typeof x === 'number' && Number.isInteger(x) && x > 0))];
    }

    private static initialStatus(): Omit<SeriesQualityInspectionStatus, 'stateCounts' | 'nextRunAt' | 'lastRunAt'> {
        return {
            state: 'idle',
            scope: null,
            startedAt: null,
            finishedAt: null,
            error: null,
            total: 0,
            processed: 0,
            inspected: 0,
            skipped: 0,
            transientFailed: 0,
            storageOffline: 0,
            analysisFailed: 0,
            excluded: 0,
            throttled: 0,
            limitReached: false,
            lastVideoFileId: 0,
        };
    }
}
