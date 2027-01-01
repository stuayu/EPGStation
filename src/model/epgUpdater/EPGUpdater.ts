import { inject, injectable } from 'inversify';
import IConfigFile from '../IConfigFile';
import IConfiguration from '../IConfiguration';
import ILogger from '../ILogger';
import ILoggerModel from '../ILoggerModel';
import { isFeatureEnabled } from '../FeatureFlags';
import IProgramSeriesApiModel from '../api/schedule/IProgramSeriesApiModel';
import IEPGUpdateManageModel, { EPGUpdateEvent, TunerServerType } from './IEPGUpdateManageModel';
import { decideFullUpdate, fullUpdateRetryDelayMs, shouldRunStreamStartFullUpdate } from './FullUpdateDecision';
import IEPGUpdater from './IEPGUpdater';
import { resolveEPGRealtimeConfig } from './EPGRealtimeConfig';
import { resolveEpgPollingConfig, isPeriodicRefreshWindowOpen } from './EPGPollingConfig';
import { ProgramUpdateNotice } from './ProgramUpdateNotice';
import Util from '../../util/Util';
import IStreamManageModel from '../service/stream/manager/IStreamManageModel';
import IReserveDB from '../db/IReserveDB';
import { selectEPGPollingChannels } from './EPGPollingSelection';
import {
    onEventStreamDisconnected,
    onEventStreamStarted,
    EventStreamFallbackState,
} from './EventStreamFallbackDecision';

@injectable()
class EPGUpdater implements IEPGUpdater {
    private log: ILogger;
    private config: IConfigFile;
    private configuration: IConfiguration;
    private updateManage: IEPGUpdateManageModel;

    // 緊急更新の先行フラッシュ (デバウンス) 用
    private urgentFlushTimer: NodeJS.Timeout | null = null;
    private lastUrgentFlushTime: number = 0;

    private isEventStreamAlive: boolean = false;
    private streamGeneration = 0;
    private tunerServerType: TunerServerType = TunerServerType.mirakurun;
    private lastUpdatedTime: number = 0;
    private lastEventStreamUpdatedTime: number = 0;
    // 最後に updateAll (Mirakurun からの全件取得) が成功した時刻
    private lastFullUpdatedTime: number = 0;
    private lastFullAttemptAt: number | null = null;
    private consecutiveFullUpdateFailures = 0;
    private reconcilePending = false;
    private lastDeletedTime: number = 0;
    private retryCount: number = 0;

    // EPG 更新系タスク (updateAll / saveProgram / deleteOldPrograms) の排他制御用ロック。
    // updateAll は program の全削除 + 全挿入を行う重い処理のため、並行実行すると
    // DELETE FROM program 同士が競合して MySQL の Lock wait timeout (ER_LOCK_WAIT_TIMEOUT) が発生する
    private updateTaskLock: Promise<void> = Promise.resolve();
    private isUpdateTaskRunning: boolean = false;
    private fallbackState: EventStreamFallbackState = { consecutiveSilentDisconnects: 0, polling: false };
    private lastPollingTime = 0;
    private lastReceivedEventAt = 0;
    private streamManage?: IStreamManageModel;
    private reserveDB?: IReserveDB;

    private static readonly EVENT_STREAM_REONNECTION_MAX = 12;
    // event stream の短時間再接続で同じ全件取得を繰り返さない間隔
    private static readonly STREAM_START_FULL_UPDATE_INTERVAL = 60 * 1000;

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IConfiguration') configuration: IConfiguration,
        @inject('IEPGUpdateManageModel') updateManage: IEPGUpdateManageModel,
        @inject('IProgramSeriesApiModel') private programSeries: IProgramSeriesApiModel,
        @inject('IStreamManageModel') streamManage?: IStreamManageModel,
        @inject('IReserveDB') reserveDB?: IReserveDB,
    ) {
        this.log = logger.getLogger();
        this.config = configuration.getConfig();
        this.configuration = configuration;
        this.updateManage = updateManage;
        this.streamManage = streamManage;
        this.reserveDB = reserveDB;

        // 災害時の特番割り込み・前番組の延長など、即時に反映すべき更新は
        // 10 秒周期の tick を待たずに短いデバウンスで先行して DB へ書く
        this.updateManage.on(EPGUpdateEvent.URGENT_ENQUEUED, () => {
            this.scheduleUrgentFlush();
        });

        this.updateManage.on(EPGUpdateEvent.PROGRAM_UPDATED, (programIds?: number[]) => {
            this.lastEventStreamUpdatedTime = new Date().getTime();
            // NOTE this.config.epgUpdateIntervalTime の周期で予約情報を更新させるため無効化
            // this.notify();
            if (programIds && programIds.length > 0) this.precomputeProgramSeries(programIds);
        });

        // EIT[p/f] 相当の更新は 10 秒周期の短サイクルでも即座にクライアントへ伝える
        // (視聴中の番組情報・番組表をその場で書き換えるため)
        this.updateManage.on(EPGUpdateEvent.ON_AIR_PROGRAM_UPDATED, (channelIds?: number[]) => {
            if (typeof process.send === 'undefined' || !channelIds || channelIds.length === 0) return;
            process.send({ msg: 'onAirProgramUpdated', channelIds });
        });

        // 変更のあった放送局・時間帯・番組 id を親プロセスへ渡す。
        // EIT[p/f] の窓の外で起きた変更 (数時間先の延長・特番差し込み) もここには載る
        this.updateManage.on(EPGUpdateEvent.PROGRAM_RANGE_UPDATED, (notice?: ProgramUpdateNotice) => {
            if (typeof process.send === 'undefined' || typeof notice === 'undefined') return;
            process.send({ msg: 'programUpdated', notice: notice });
        });

        this.updateManage.on(EPGUpdateEvent.SERVICE_UPDATED, () => {
            this.lastEventStreamUpdatedTime = new Date().getTime();
            // NOTE this.config.epgUpdateIntervalTime の周期で予約情報を更新させるため無効化
            // this.notify();
        });

        this.updateManage.on(EPGUpdateEvent.SERVER_TYPE_DETECTED, (type: TunerServerType) => {
            this.tunerServerType = type;
        });

        this.updateManage.on(EPGUpdateEvent.STREAM_STARTED, async () => {
            const generation = ++this.streamGeneration;
            this.lastReceivedEventAt = Date.now();
            this.log.system.info('event stream started');
            const now = new Date().getTime();
            if (
                shouldRunStreamStartFullUpdate(
                    this.lastFullUpdatedTime,
                    now,
                    EPGUpdater.STREAM_START_FULL_UPDATE_INTERVAL,
                )
            ) {
                // 定期実行タスクの updateAll と同時に走らないよう排他制御する
                await this.runExclusiveUpdateTask(async () => {
                    if (generation !== this.streamGeneration) return;
                    // ロック待ちの間に他タスクが全件更新を終えた場合は重複しない。
                    if (
                        !shouldRunStreamStartFullUpdate(
                            this.lastFullUpdatedTime,
                            Date.now(),
                            EPGUpdater.STREAM_START_FULL_UPDATE_INTERVAL,
                        )
                    ) {
                        this.isEventStreamAlive = true;
                        return;
                    }
                    try {
                        await this.tryFullUpdate();
                    } catch (err) {
                        this.log.system.error('updateAll error');
                        this.log.system.error(err);
                    }
                    if (generation === this.streamGeneration) this.isEventStreamAlive = true;
                });
            } else {
                this.log.system.info('skip updateAll after event stream reconnect: recent full update');
                this.isEventStreamAlive = true;
            }
        });

        this.updateManage.on(EPGUpdateEvent.STREAM_EVENT_RECEIVED, () => {
            this.lastReceivedEventAt = Date.now();
            this.fallbackState = onEventStreamStarted();
            this.retryCount = 0;
        });

        this.updateManage.on(EPGUpdateEvent.STREAM_ABORTED, () => {
            ++this.streamGeneration;
            this.reconcilePending = true;
            this.log.system.info('has disconnected from the mirakurun');
            this.isEventStreamAlive = false;
        });
        this.updateManage.on(EPGUpdateEvent.STREAM_NO_EVENT, () => {
            ++this.streamGeneration;
            this.reconcilePending = true;
            this.fallbackState = onEventStreamDisconnected(
                this.fallbackState,
                false,
                resolveEpgPollingConfig(this.configuration.getConfig()).silentDisconnectThreshold,
            );
            this.isEventStreamAlive = false;
        });
    }

    /**
     * EPG 更新処理開始
     */
    public async start(): Promise<void> {
        this.log.system.info('start EPG update');

        // チューナーサーバの種別を確認
        this.tunerServerType = await this.updateManage.checkTunerServerType();

        // event streamを開始
        this.startEventStreamAnalysis();

        // 放送中や放送開始時刻が間近の番組は短いサイクルでDBへ保存する
        // NOTE: DB負荷などを考慮しEvent受信と同時のDB反映は見合わせる
        setInterval(async () => {
            // 前回の更新処理が実行中の間は tick をスキップする。
            // スキップしないと、番組数が多く updateAll に時間がかかる環境では
            // ウォッチドッグ判定 (lastEventStreamUpdatedTime) が更新される前に次の tick が発火し、
            // updateAll が多重起動されて DELETE FROM program 同士が競合し Lock wait timeout となる
            if (this.isUpdateTaskRunning === true) {
                return;
            }

            await this.runExclusiveUpdateTask(async () => {
                const now = new Date().getTime();
                const config = this.configuration.getConfig();
                const interval = (value: unknown, fallback: number, minimum: number): number =>
                    typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= 10080
                        ? value * 60000
                        : fallback;
                const updateInterval = interval(config.epgUpdateIntervalTime, 600000, 1);
                const fullRefreshInterval = interval(config.epgFullRefreshIntervalTime, 21600000, 0);
                const deleteInterval = interval(config.epgDeleteIntervalTime, updateInterval, 1);

                try {
                    this.checkSilentStream(now);
                    if (this.fallbackState.polling === true) {
                        await this.pollImportantChannels(now).catch(err => this.log.system.warn(err));
                    }
                    if (this.isEventStreamAlive === true) {
                        if (this.tunerServerType === TunerServerType.mirakurun) {
                            // mirakurun の場合
                            await this.updateMirakurunEventStream(updateInterval, now);
                        } else {
                            // mirakc の場合
                            await this.updateMirakcEvent(updateInterval, now);
                        }
                    }

                    const fullUpdateReason =
                        this.lastFullUpdatedTime === 0
                            ? 'initial'
                            : this.reconcilePending &&
                                shouldRunStreamStartFullUpdate(
                                    this.lastFullUpdatedTime,
                                    now,
                                    EPGUpdater.STREAM_START_FULL_UPDATE_INTERVAL,
                                )
                              ? 'reconcile'
                              : decideFullUpdate({
                                    isEventStreamAlive: this.isEventStreamAlive,
                                    now: now,
                                    lastUpdatedTime: this.lastUpdatedTime,
                                    lastEventStreamUpdatedTime: this.lastEventStreamUpdatedTime,
                                    lastFullUpdatedTime: this.lastFullUpdatedTime,
                                    updateIntervalMs: updateInterval,
                                    fullRefreshIntervalMs: fullRefreshInterval,
                                });
                    if (
                        fullUpdateReason !== null &&
                        (fullUpdateReason !== 'periodic' || (await this.canRunPeriodicFullRefresh(now)))
                    ) {
                        if (fullUpdateReason === 'staleEventStream') {
                            this.log.system.warn('no epg event updates for a long time, running full refresh');
                        } else if (fullUpdateReason === 'periodic') {
                            this.log.system.info(
                                `periodic full refresh: ${Math.floor((now - this.lastFullUpdatedTime) / 60000)} min since last full update`,
                            );
                        }
                        await this.tryFullUpdate();
                    }
                } catch (err: any) {
                    this.log.system.error('EPG update error');
                    this.log.system.error(err);
                }

                if (this.config.gGuide?.enabled) {
                    await this.updateManage.tickGuide(now).catch(() => this.log.system.warn('G-GUIDE merge failed'));
                }
                if (this.lastDeletedTime + deleteInterval <= now) {
                    // 古い番組情報を削除
                    await this.updateManage.deleteOldPrograms().catch(err => {
                        this.log.system.error('delete old programs error');
                        this.log.system.error(err);
                    });
                    this.lastDeletedTime = now;
                }
            });
        }, 10 * 1000);
    }

    /** event stream 障害時だけ、重要チャンネルをサービス単位で取得する。 */
    private checkSilentStream(now: number): void {
        const config = resolveEpgPollingConfig(this.configuration.getConfig());
        if (
            config.enabled &&
            config.silentStreamPollingMs > 0 &&
            this.isEventStreamAlive &&
            this.lastReceivedEventAt > 0 &&
            now - this.lastReceivedEventAt >= config.silentStreamPollingMs
        ) {
            this.fallbackState = { ...this.fallbackState, polling: true };
        }
    }

    private async pollImportantChannels(now: number): Promise<void> {
        const polling = resolveEpgPollingConfig(this.configuration.getConfig());
        if (!polling.enabled || !this.fallbackState.polling) return;
        const intervalMs = polling.intervalMs;
        if (this.lastPollingTime + intervalMs > now) return;
        this.lastPollingTime = now;
        const candidates: import('./EPGPollingSelection').PollingChannelCandidate[] = (
            this.streamManage?.getStreamInfos() ?? []
        )
            .filter(item => item.info.type === 'LiveStream' || item.info.type === 'LiveHLS')
            .map(item => ({ channelId: (item.info as any).channelId, activeStream: true }));
        const reserves =
            this.reserveDB === undefined
                ? []
                : await this.reserveDB.findLists({ startAt: now, endAt: now + 5 * 60 * 1000 });
        for (const reserve of reserves) {
            if (reserve.isSkip || reserve.isOverlap) continue;
            candidates.push({
                channelId: reserve.channelId,
                recording: reserve.startAt <= now && reserve.endAt >= now,
                upcomingRecording: reserve.startAt > now,
            });
        }
        const limit = polling.maxChannels;
        const channelIds = selectEPGPollingChannels(candidates, limit);
        if (channelIds.length > 0) await this.updateManage.updateProgramsByChannels(channelIds);
    }

    /**
     * 緊急更新の先行フラッシュを予約する。
     *
     * event stream は 1 つの更新につき複数のイベントを連続で送ってくるため、
     * 受信のたびに DB を書かず debounceMs だけ待って 1 回にまとめる。
     * さらに minIntervalMs で連続フラッシュの間隔を絞り、
     * EPG の大量流入時に DB 更新が張り付かないようにする
     */
    private scheduleUrgentFlush(): void {
        // updateAll が完了するまではキューのフラッシュを行わない (通常の tick と同じ扱い)
        if (this.isEventStreamAlive === false) {
            return;
        }

        // 予約済みなら何もしない (デバウンスの待ち時間を延長しない = 更新が来続けても必ず反映される)
        if (this.urgentFlushTimer !== null) {
            return;
        }

        const realtime = resolveEPGRealtimeConfig(this.configuration.getConfig());
        if (realtime.enabled === false) {
            return;
        }

        const sinceLastFlush = new Date().getTime() - this.lastUrgentFlushTime;
        const wait = Math.max(realtime.debounceMs, realtime.minIntervalMs - sinceLastFlush);

        this.urgentFlushTimer = setTimeout(() => {
            this.urgentFlushTimer = null;
            this.runUrgentFlush().catch(err => {
                this.log.system.error('urgent epg flush error');
                this.log.system.error(err);
            });
        }, wait);
    }

    /**
     * 緊急更新の先行フラッシュを実行する。
     * 定期実行タスク (updateAll など) と競合しないよう同じロックに乗せる
     */
    private async runUrgentFlush(): Promise<void> {
        this.lastUrgentFlushTime = new Date().getTime();

        await this.runExclusiveUpdateTask(async () => {
            if (this.isEventStreamAlive === false) {
                return;
            }

            try {
                await this.updateManage.saveProgram(0, { urgentOnly: true });
            } catch (err: any) {
                this.log.system.error('urgent program update error');
                this.log.system.error(err);
            }
        });
    }

    /**
     * EPG 更新系タスクを直列化して実行する
     * event stream 開始時の updateAll と定期実行タスクが同時に走らないようにする
     * @param task: 実行するタスク
     * @return Promise<void> タスクの完了を待つ Promise
     */
    private runExclusiveUpdateTask(task: () => Promise<void>): Promise<void> {
        const run = this.updateTaskLock.then(async () => {
            this.isUpdateTaskRunning = true;
            if (typeof process.send !== 'undefined') process.send({ msg: 'updateRunning', running: true });
            try {
                await task();
            } finally {
                this.isUpdateTaskRunning = false;
                if (typeof process.send !== 'undefined') process.send({ msg: 'updateRunning', running: false });
            }
        });
        this.updateTaskLock = run.catch(() => {});

        return run;
    }

    /**
     * mirakurun の event stream 解析開始
     * stream に問題が発生した場合は this.isEventStreamAlive が false になる
     */
    private async startEventStreamAnalysis(): Promise<void> {
        while (true) {
            try {
                this.log.system.info('trying to connecting to the mirakurun');
                await this.updateManage.start();
                throw new Error('Event stream unexpectedly ended');
            } catch (err: any) {
                this.isEventStreamAlive = false;
                this.log.system.error('destroy event stream');

                // スリープ時間が 60 秒を超えないようにチェック
                if (this.retryCount < EPGUpdater.EVENT_STREAM_REONNECTION_MAX) {
                    this.retryCount++;
                }
                const retryInterval = this.retryCount * 5 * 1000;
                await Util.sleep(retryInterval);
            }
        }
    }

    /**
     * updateAll (全件取得) が終わった後の時刻管理をまとめて行う
     * @param now: number 現在時刻 (ms)
     * @param notify: boolean 予約側へ通知するか
     */
    private async canRunPeriodicFullRefresh(now: number): Promise<boolean> {
        const settings = resolveEpgPollingConfig(this.configuration.getConfig());
        if (!isPeriodicRefreshWindowOpen(now, settings)) return false;
        if (settings.periodicQuietBeforeRecordingMs === 0) return true;
        if (this.reserveDB === undefined) return false;
        try {
            const reserves = await this.reserveDB.findLists({
                startAt: now,
                endAt: now + settings.periodicQuietBeforeRecordingMs,
            });
            return !reserves.some(
                reserve =>
                    !reserve.isSkip &&
                    !reserve.isOverlap &&
                    reserve.endAt > now &&
                    reserve.startAt <= now + settings.periodicQuietBeforeRecordingMs,
            );
        } catch (err) {
            this.log.system.warn('periodic EPG refresh deferred: reserve lookup failed');
            this.log.system.warn(err);
            return false;
        }
    }

    private async tryFullUpdate(): Promise<boolean> {
        const now = Date.now();
        const retryMs = resolveEpgPollingConfig(this.configuration.getConfig()).fullRefreshRetryMs;
        const wait = fullUpdateRetryDelayMs(this.consecutiveFullUpdateFailures, retryMs);
        if (this.lastFullAttemptAt !== null && now - this.lastFullAttemptAt < wait) return false;
        const generation = this.streamGeneration;
        this.lastFullAttemptAt = now;
        try {
            await this.updateManage.updateAll();
            this.consecutiveFullUpdateFailures = 0;
            this.applyFullUpdateResult(Date.now());
            if (generation === this.streamGeneration) this.reconcilePending = false;
            return true;
        } catch (err) {
            // 失敗時は終了時点から再試行間隔を数える。
            this.lastFullAttemptAt = Date.now();
            this.consecutiveFullUpdateFailures++;
            const nextWait = fullUpdateRetryDelayMs(this.consecutiveFullUpdateFailures, retryMs);
            this.log.system.warn(
                `full EPG update failed ${this.consecutiveFullUpdateFailures} time(s) in a row; next attempt in ${Math.round(nextWait / 1000)} s`,
            );
            throw err;
        }
    }

    private applyFullUpdateResult(now: number, notify: boolean = true): void {
        this.lastUpdatedTime = now;
        // updateAll 後は全件数削除が行われるため削除時間も更新する
        this.lastDeletedTime = now;
        this.lastEventStreamUpdatedTime = now;
        this.lastFullUpdatedTime = now;
        if (notify === true) {
            this.notify();
        }
    }

    /**
     * mirakurun の event stream の解析結果を保存する
     * @param updateInterval: number 更新間隔 (ミリ秒)
     * @param now: 現在時刻 エポックミリ秒
     */
    private async updateMirakurunEventStream(updateInterval: number, now: number): Promise<void> {
        if (this.lastUpdatedTime + updateInterval > now) {
            // updateInterval 分だけ経過するまでは直近の5分間のデータのみ更新する
            await this.updateManage.saveProgram(now + 5 * 60 * 1000).catch(e => {
                this.log.system.error('program update error');
                throw e;
            });
        } else {
            // updateInterval 分だけ経過したのですべてのデータを更新する
            await this.updateManage.saveService().catch(e => {
                this.log.system.error('service update error');
                throw e;
            });
            await this.updateManage.saveProgram().catch(e => {
                this.log.system.error('program update error');
                throw e;
            });
            this.lastUpdatedTime = now;

            // NOTE this.config.epgUpdateIntervalTime の周期で予約情報を更新させるため追加
            this.notify();
        }
    }

    /**
     * mirakc の /events の解析結果を元に番組情報を更新する
     * @param updateInterval
     * @param now
     */
    private async updateMirakcEvent(updateInterval: number, now: number): Promise<void> {
        // 放映中のものはすぐに更新する
        await this.updateManage.saveOnAirServices().catch(e => {
            this.log.system.error('failed to save onair services');
            throw e;
        });

        // 放映中以外の者は updateInterval の間隔で更新する
        if (this.lastUpdatedTime + updateInterval <= now) {
            // NOTE await を付けないと失敗時に unhandledRejection になる
            await this.updateManage.saveUpdateServices().catch(e => {
                this.log.system.error('failed to save update services');
                throw e;
            });
            this.lastUpdatedTime = now;

            // NOTE this.config.epgUpdateIntervalTime の周期で予約情報を更新させるため追加
            this.notify();
        }
    }

    /**
     * EPG 更新で変更があった番組について、シリーズ対応の事前マッピングを計算する (§4.10)。
     * feature flag が無効な場合や外部要因での失敗は EPG 更新自体に影響させない (graceful degradation)
     */
    private precomputeProgramSeries(programIds: number[]): void {
        if (!isFeatureEnabled(this.config, 'seriesLibrary') || !isFeatureEnabled(this.config, 'programSeriesMapping'))
            return;
        this.programSeries.precompute(programIds).catch(err => {
            this.log.system.warn('program series precompute error');
            this.log.system.warn(err);
        });
    }

    /**
     * 親プロセスへ更新が完了したことを知らせる
     */
    private notify(): void {
        if (typeof process.send !== 'undefined') {
            process.send({ msg: 'updated' });
        }
    }
}

export default EPGUpdater;
