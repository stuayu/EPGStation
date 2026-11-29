import { inject, injectable } from 'inversify';
import { isFeatureEnabled } from '../../FeatureFlags';
import IAppSettingDB from '../../db/IAppSettingDB';
import IRecordedDB, { SeriesRepairFilter } from '../../db/IRecordedDB';
import ISeriesRepairStateDB, { SeriesRepairStatePatch } from '../../db/ISeriesRepairStateDB';
import IConfiguration from '../../IConfiguration';
import IConfigFile from '../../IConfigFile';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IRecordingManageModel from '../recording/IRecordingManageModel';
import ISeriesRecordingRepairer, { SeriesRepairOutcome } from '../../series/ISeriesRecordingRepairer';
import {
    noDataRecheckMs,
    resolveSeriesRepairSettings,
    retryDelayMs,
    SeriesRepairPolicy,
    SeriesRepairSettings,
    SeriesRepairState,
} from '../../series/SeriesRepairPolicy';
import ISeriesMaintenanceLock from './ISeriesMaintenanceLock';
import ISeriesRepairManageModel, {
    SeriesRepairOption,
    SeriesRepairScope,
    SeriesRepairStatus,
} from './ISeriesRepairManageModel';

/**
 * 自動メタデータ修復 (SERIES-04) の実行主体 (Operator のみで動く)。
 * - 対象は「不完全な録画」だけ。全録画の定期再解析はしない (RecordedDB.findForSeriesRepair の条件で絞る)
 * - 録画ごとの状態は series_repair_state に残るので、停止・再起動のあとも続きから再開できる
 * - 起動後の初回 (既定 10 分後) と定期 (既定 6 時間ごと) に all の範囲で実行する。手動 API からも開始できる
 * - 保守ジョブ (バックフィル・放送回コメント修復) と排他する。同時には走らせない
 * - 録画中は負荷を抑えるため、チャンクの間隔を広げる (止めはしない)
 * - 通常のバックフィルの永続カーソル ('seriesBackfill') には触れない
 */
@injectable()
export default class SeriesRepairManageModel implements ISeriesRepairManageModel {
    // 録画中・準備中のあいだは、チャンク間隔を通常の何倍にして負荷を抑えるか
    private static readonly RECORDING_THROTTLE_FACTOR = 4;
    // 排他で開始できなかった定期実行を再試行するまでの待ち (ms)
    private static readonly BUSY_RETRY_MS = 10 * 60 * 1000;
    // 永続化する実行サマリーの設定キー
    private static readonly SETTING_KEY = 'seriesRepair';

    private log: ILogger;
    private config: IConfiguration;
    private recordedDB: IRecordedDB;
    private stateDB: ISeriesRepairStateDB;
    private repairer: ISeriesRecordingRepairer;
    private lock: ISeriesMaintenanceLock;
    private recording: IRecordingManageModel;
    private settingsDB: IAppSettingDB;

    private running: boolean = false;
    private cancelRequested: boolean = false;
    private scheduled: boolean = false;
    private timer: NodeJS.Timeout | null = null;
    private nextRunAt: number | null = null;
    private runDone: Promise<void> | null = null;
    private lastRunAt: number | null = null;
    private persistedLoading: Promise<void> | null = null;
    private current: Omit<SeriesRepairStatus, 'stateCounts' | 'nextRunAt' | 'lastRunAt'> =
        SeriesRepairManageModel.initialStatus();

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') config: IConfiguration,
        @inject('IRecordedDB') recordedDB: IRecordedDB,
        @inject('ISeriesRepairStateDB') stateDB: ISeriesRepairStateDB,
        @inject('ISeriesRecordingRepairer') repairer: ISeriesRecordingRepairer,
        @inject('ISeriesMaintenanceLock') lock: ISeriesMaintenanceLock,
        @inject('IRecordingManageModel') recording: IRecordingManageModel,
        @inject('IAppSettingDB') settingsDB: IAppSettingDB,
    ) {
        this.log = logger.getLogger();
        this.config = config;
        this.recordedDB = recordedDB;
        this.stateDB = stateDB;
        this.repairer = repairer;
        this.lock = lock;
        this.recording = recording;
        this.settingsDB = settingsDB;
    }

    /**
     * 自動メタデータ修復を開始する。実行はバックグラウンドで続く
     * @param option: SeriesRepairOption
     * @return Promise<SeriesRepairStatus>
     */
    public async start(option: SeriesRepairOption = {}): Promise<SeriesRepairStatus> {
        if (this.running) return await this.getStatus();

        const scope: SeriesRepairScope = option.scope ?? 'all';
        if (scope !== 'all' && scope !== 'series' && scope !== 'recorded') throw new Error('InvalidRequestBody');
        const seriesIds = SeriesRepairManageModel.positiveIds(option.seriesIds);
        const recordedIds = SeriesRepairManageModel.positiveIds(option.recordedIds);
        if (scope === 'series' && seriesIds.length === 0) throw new Error('InvalidRequestBody');
        if (scope === 'recorded' && recordedIds.length === 0) throw new Error('InvalidRequestBody');

        // 保守ジョブとの排他。await の前に取って二重起動の隙間を作らない
        if (this.lock.tryAcquire('repair') === false) throw new Error('SeriesMaintenanceIsBusy');
        this.running = true;
        try {
            await this.loadPersisted();
            const settings = this.settings();
            this.cancelRequested = false;
            this.current = {
                state: 'running',
                scope,
                startedAt: Date.now(),
                finishedAt: null,
                error: null,
                total: 0,
                processed: 0,
                succeeded: 0,
                noData: 0,
                transientFailed: 0,
                manualLocked: 0,
                excluded: 0,
                throttled: 0,
                limitReached: false,
                lastRecordedId: 0,
            };
            this.log.system.info(
                `series repair: start (scope=${scope}, seriesIds=${seriesIds.join(',') || 'なし'}, ` +
                    `recordedIds=${recordedIds.length}, chunkSize=${settings.chunkSize}, ` +
                    `maxItemsPerRun=${settings.maxItemsPerRun})`,
            );
            this.runDone = this.execute(scope, seriesIds, recordedIds, settings).finally(() => {
                this.running = false;
                this.lock.release('repair');
            });
        } catch (err) {
            this.running = false;
            this.lock.release('repair');
            throw err;
        }

        return await this.getStatus();
    }

    /**
     * 進捗・直近の実行結果・DB 上の状態件数を返す
     * @return Promise<SeriesRepairStatus>
     */
    public async getStatus(): Promise<SeriesRepairStatus> {
        await this.loadPersisted();
        const stateCounts = (await this.stateDB.countByState()) as Record<SeriesRepairState, number>;

        return {
            ...this.current,
            lastRunAt: this.lastRunAt,
            nextRunAt: this.nextRunAt,
            stateCounts: stateCounts,
        };
    }

    /**
     * 実行中の修復を止める (処理中の録画が終わった時点で止まる)
     * @return Promise<void>
     */
    public async cancel(): Promise<void> {
        if (this.running) this.cancelRequested = true;
    }

    /**
     * 録画完了・取り込み後の録画を次回の修復の対象として登録する。実行は行わない
     * @param recordedId: number
     * @return Promise<boolean>
     */
    public async enqueueRecorded(recordedId: number): Promise<boolean> {
        return await this.stateDB.enqueueIfIncomplete(recordedId, Date.now());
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
        this.log.system.info(`series repair: scheduled (first run in ${Math.round(settings.delayMs / 1000)} sec)`);
    }

    /**
     * 録画 1 件分の補完を行い、結果を修復状態へ保存する
     * @param recordedId: number
     * @param settings: SeriesRepairSettings
     */
    private async processOne(recordedId: number, settings: SeriesRepairSettings): Promise<void> {
        const now = Date.now();
        const previous = await this.stateDB.findByRecordedId(recordedId);
        const previousAttempts = previous?.attemptCount ?? 0;

        let outcome: SeriesRepairOutcome;
        try {
            outcome = await this.repairer.repair(recordedId);
        } catch (err) {
            this.log.system.error(`series repair: failed recordedId=${recordedId}`);
            this.log.system.error(err);
            outcome = { state: 'transient-failed', reason: 'error' };
        }

        const patch = this.toPatch(outcome, previousAttempts, now, settings);
        await this.stateDB.save(recordedId, patch, now);
        this.countOutcome(patch.state);
        this.current.processed++;
        this.current.lastRecordedId = recordedId;
    }

    /**
     * 補完結果を修復状態の値へ変換する。
     * 一時失敗は指数バックオフ、上限に達したら判定不能へ移し次の再確認期限まで待つ。判定不能は期限つきで一度だけ再確認する
     * @param outcome: SeriesRepairOutcome
     * @param previousAttempts: number 直前までの連続失敗回数
     * @param now: number
     * @param settings: SeriesRepairSettings
     * @return SeriesRepairStatePatch
     */
    private toPatch(
        outcome: SeriesRepairOutcome,
        previousAttempts: number,
        now: number,
        settings: SeriesRepairSettings,
    ): SeriesRepairStatePatch {
        switch (outcome.state) {
            case 'succeeded':
                return { state: 'succeeded', reason: null, attemptCount: 0, lastAttemptAt: now, nextAttemptAt: null };
            case 'manual-locked':
                return {
                    state: 'manual-locked',
                    reason: 'manual',
                    attemptCount: previousAttempts,
                    lastAttemptAt: now,
                    nextAttemptAt: null,
                };
            case 'excluded':
                return {
                    state: 'excluded',
                    reason: outcome.reason,
                    attemptCount: previousAttempts,
                    lastAttemptAt: now,
                    nextAttemptAt: null,
                };
            case 'no-data':
                return {
                    state: 'no-data',
                    reason: outcome.reason,
                    attemptCount: previousAttempts + 1,
                    lastAttemptAt: now,
                    nextAttemptAt: now + noDataRecheckMs(settings.noDataRecheckDays),
                };
            case 'transient-failed': {
                const attempts = previousAttempts + 1;
                const reason = outcome.reason ?? 'source-unavailable';
                if (attempts > SeriesRepairPolicy.MAX_TRANSIENT_ATTEMPTS) {
                    // 連続失敗が上限に達した。以後は判定不能として期限つきで再確認する (無限の即時再試行をしない)
                    return {
                        state: 'no-data',
                        reason: 'retry-exhausted',
                        attemptCount: attempts,
                        lastAttemptAt: now,
                        nextAttemptAt: now + noDataRecheckMs(settings.noDataRecheckDays),
                    };
                }

                return {
                    state: 'transient-failed',
                    reason: reason,
                    attemptCount: attempts,
                    lastAttemptAt: now,
                    nextAttemptAt: now + retryDelayMs(reason, attempts),
                };
            }
        }
    }

    /**
     * 件数の内訳に 1 件を加える
     * @param state: SeriesRepairState
     */
    private countOutcome(state: SeriesRepairState): void {
        switch (state) {
            case 'succeeded':
                this.current.succeeded++;
                break;
            case 'no-data':
                this.current.noData++;
                break;
            case 'transient-failed':
                this.current.transientFailed++;
                break;
            case 'manual-locked':
                this.current.manualLocked++;
                break;
            case 'excluded':
                this.current.excluded++;
                break;
            default:
                break;
        }
    }

    /**
     * 実行本体。範囲の録画を id 順にチャンク取得し、1 件ずつ補完する。
     * 途中でキャンセルされても、処理中の 1 件が終わった時点で止まる (状態は録画ごとに保存済み)
     * @param scope: SeriesRepairScope
     * @param seriesIds: number[]
     * @param recordedIds: number[]
     * @param settings: SeriesRepairSettings
     */
    private async execute(
        scope: SeriesRepairScope,
        seriesIds: number[],
        recordedIds: number[],
        settings: SeriesRepairSettings,
    ): Promise<void> {
        try {
            const reset = await this.stateDB.resetRunning(Date.now());
            if (reset > 0) this.log.system.info(`series repair: reset ${reset} interrupted recordings to pending`);

            const explicit = scope !== 'all';
            const filter: SeriesRepairFilter = {
                now: Date.now(),
                ignoreBackoff: explicit,
                seriesIds: scope === 'series' ? seriesIds : undefined,
            };
            this.current.total =
                scope === 'recorded'
                    ? Math.min(recordedIds.length, settings.maxItemsPerRun)
                    : Math.min(await this.recordedDB.countForSeriesRepair(0, filter), settings.maxItemsPerRun);

            let afterId = 0;
            let index = 0;
            for (;;) {
                if (this.cancelRequested) {
                    this.finish('canceled', null, settings);
                    return;
                }
                const remaining = settings.maxItemsPerRun - this.current.processed;
                if (remaining <= 0) {
                    this.current.limitReached = true;
                    this.finish('completed', null, settings);
                    return;
                }

                const rows: { id: number }[] =
                    scope === 'recorded'
                        ? recordedIds.slice(index, index + Math.min(settings.chunkSize, remaining)).map(id => ({ id }))
                        : await this.recordedDB.findForSeriesRepair(
                              afterId,
                              Math.min(settings.chunkSize, remaining),
                              filter,
                          );
                if (rows.length === 0) {
                    this.finish('completed', null, settings);
                    return;
                }

                // 録画中は負荷を抑えるためチャンク間隔を広げる (録画を止めはしない)
                if (this.isRecordingActive()) {
                    this.current.throttled++;
                    await this.sleep(settings.chunkIntervalMs * SeriesRepairManageModel.RECORDING_THROTTLE_FACTOR);
                }

                for (const row of rows) {
                    if (this.cancelRequested) break;
                    await this.processOne(row.id, settings);
                }
                afterId = rows[rows.length - 1].id;
                index += rows.length;
                if (this.cancelRequested) continue;

                await this.sleep(settings.chunkIntervalMs);
            }
        } catch (err) {
            this.log.system.error('series repair: failed');
            this.log.system.error(err);
            this.finish('failed', err instanceof Error ? err.message : String(err), settings);
        }
    }

    /**
     * 実行を終わらせ、結果を保存して定期実行を予約する
     * @param state: 終了時の状態
     * @param error: string | null
     * @param settings: SeriesRepairSettings
     */
    private finish(
        state: 'completed' | 'canceled' | 'failed',
        error: string | null,
        settings: SeriesRepairSettings,
    ): void {
        this.current.state = state;
        this.current.error = error;
        this.current.finishedAt = Date.now();
        this.lastRunAt = this.current.finishedAt;
        this.log.system.info(
            `series repair: ${state} (processed=${this.current.processed}, succeeded=${this.current.succeeded}, ` +
                `noData=${this.current.noData}, transientFailed=${this.current.transientFailed}, ` +
                `manualLocked=${this.current.manualLocked}, excluded=${this.current.excluded})`,
        );
        void this.persistSummary().catch(err => {
            this.log.system.error('series repair: failed to persist summary');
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
     * 定期実行 1 回分。保守ジョブと競合したら少し後に再試行する
     */
    private async runScheduled(): Promise<void> {
        try {
            if (this.isScheduleEnabled() === false) return;
            if (this.running === false) {
                await this.start({ scope: 'all' });
            }
            if (this.runDone !== null) await this.runDone;
        } catch (err) {
            if (err instanceof Error && err.message === 'SeriesMaintenanceIsBusy') {
                this.log.system.info('series repair: scheduled run postponed (another maintenance job is running)');
                this.armTimer(SeriesRepairManageModel.BUSY_RETRY_MS);
                return;
            }
            this.log.system.error('series repair: scheduled run failed');
            this.log.system.error(err);
            this.armTimer(SeriesRepairManageModel.BUSY_RETRY_MS);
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
     * @return SeriesRepairSettings
     */
    private settings(config: IConfigFile = this.config.getConfig()): SeriesRepairSettings {
        return resolveSeriesRepairSettings(config.seriesRepair);
    }

    /**
     * 録画中・録画準備中の件数が 1 以上か
     * @return boolean
     */
    private isRecordingActive(): boolean {
        try {
            const counts = this.recording.getPowerCounts();
            return counts.recordingCount > 0 || counts.recordingPreparationCount > 0;
        } catch {
            return false;
        }
    }

    /**
     * 直近の実行時刻などを永続状態から読む (プロセス生存期間中 1 度だけ)
     */
    private loadPersisted(): Promise<void> {
        if (this.persistedLoading === null) {
            this.persistedLoading = this.settingsDB
                .getAll()
                .then(all => {
                    const saved = (all as Record<string, unknown>)[SeriesRepairManageModel.SETTING_KEY];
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
            [SeriesRepairManageModel.SETTING_KEY]: {
                lastRunAt: this.lastRunAt,
                lastState: this.current.state,
                processed: this.current.processed,
                succeeded: this.current.succeeded,
                noData: this.current.noData,
                transientFailed: this.current.transientFailed,
                manualLocked: this.current.manualLocked,
                excluded: this.current.excluded,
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

    private static initialStatus(): Omit<SeriesRepairStatus, 'stateCounts' | 'nextRunAt' | 'lastRunAt'> {
        return {
            state: 'idle',
            scope: null,
            startedAt: null,
            finishedAt: null,
            error: null,
            total: 0,
            processed: 0,
            succeeded: 0,
            noData: 0,
            transientFailed: 0,
            manualLocked: 0,
            excluded: 0,
            throttled: 0,
            limitReached: false,
            lastRecordedId: 0,
        };
    }
}
