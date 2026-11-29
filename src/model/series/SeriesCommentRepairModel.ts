import { inject, injectable } from 'inversify';
import * as apid from '../../../api';
import SeriesBroadcast from '../../db/entities/SeriesBroadcast';
import IAppSettingDB from '../db/IAppSettingDB';
import ISeriesBroadcastDB, { SeriesBroadcastSnapshot } from '../db/ISeriesBroadcastDB';
import ISeriesDB from '../db/ISeriesDB';
import ILogger from '../ILogger';
import ILoggerModel from '../ILoggerModel';
import ISyobocalProgramLookup from '../metadata/syobocal/ISyobocalProgramLookup';
import ISeriesBackfillManageModel from '../operator/series/ISeriesBackfillManageModel';
import ISeriesMaintenanceLock from '../operator/series/ISeriesMaintenanceLock';
import ISeriesCommentRepairJournal, { RepairJournalEntry } from './ISeriesCommentRepairJournal';
import ISeriesCommentRepairModel from './ISeriesCommentRepairModel';
import {
    addSeriesCommentRepairCounts,
    broadcastKey,
    countSeriesCommentRepairPlans,
    planSeriesCommentRepair,
    RepairExistingBroadcast,
    RepairLookup,
    RepairRecordingInput,
    SeriesCommentRepairPlan,
    toRepairLookup,
} from './SeriesCommentRepairPlanner';

type RepairRun = apid.SeriesCommentRepairRun;
type PreviewItem = apid.SeriesCommentRepairPreviewItem;
type RollbackResult = apid.SeriesCommentRepairRollbackResult;

// 中断要求を処理の途中へ伝えるための印 (メッセージで判別する)
const CANCELED_MESSAGE = 'CommentRepairCanceled';

/**
 * 放送回コメントの修復 (旧データの移し替え) の実行モデル (Operator 側)。
 *
 * - 作品ごとに「判定 → 適用」を直列で行う。判定は SeriesCommentRepairPlanner の純粋関数、
 *   照会は ISyobocalProgramLookup (既存のキャッシュとレート制御を通る) を 1 件ずつ呼ぶ
 * - 適用は作品単位。適用前に変更履歴 (journal) を追記し、ロールバックはそれを逆順にたどって戻す
 * - 再開: 実行状態 (完了した作品の最後の ID) を app_setting へ作品ごとに保存する。
 *   異常終了で running のまま残った実行は中断扱いにして、次の start() で続きから再開する
 * - ドライランは DB を一切変えず、結果をメモリ上に持つ (再起動すると消える)
 */
@injectable()
export default class SeriesCommentRepairModel implements ISeriesCommentRepairModel {
    // app_setting に保存するキー (実行履歴のみ。変更履歴はファイルへ書く)
    private static readonly SETTING_KEY = 'seriesCommentRepair';
    // 保持する実行履歴の件数 (それより古い実行は変更履歴ごと捨てる)
    private static readonly MAX_RUNS = 20;
    // 画面へ返すドライラン結果の明細の上限 (件数は全件数える)
    private static readonly MAX_PREVIEW_ITEMS = 1000;
    // ロールバック結果に載せる競合の上限
    private static readonly MAX_CONFLICTS = 200;
    // 明細の表示用に切り詰めるコメントの長さ
    private static readonly PREVIEW_COMMENT_LENGTH = 200;

    private log: ILogger;
    private loaded = false;
    private runs: RepairRun[] = [];
    private running = false;
    private cancelRequested = false;
    private dryRunReport: apid.SeriesCommentRepairDryRun | null = null;

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('ISeriesDB') private seriesDB: ISeriesDB,
        @inject('ISeriesBroadcastDB') private broadcastDB: ISeriesBroadcastDB,
        @inject('IAppSettingDB') private settingsDB: IAppSettingDB,
        @inject('ISyobocalProgramLookup') private programLookup: ISyobocalProgramLookup,
        @inject('ISeriesCommentRepairJournal') private journal: ISeriesCommentRepairJournal,
        @inject('ISeriesBackfillManageModel') private backfill: ISeriesBackfillManageModel,
        @inject('ISeriesMaintenanceLock') private maintenanceLock: ISeriesMaintenanceLock,
    ) {
        this.log = logger.getLogger();
    }

    /**
     * 修復を開始する (実行中なら現在の状態を返すのみ)
     * @param option: apid.SeriesCommentRepairOption
     * @return Promise<apid.SeriesCommentRepairStatus>
     */
    public async start(option: apid.SeriesCommentRepairOption = {}): Promise<apid.SeriesCommentRepairStatus> {
        if (option.dryRun === true) {
            await this.ensureLoaded();
            if (this.running) return this.status();
            this.startDryRun(SeriesCommentRepairModel.normalizeSeriesIds(option.seriesIds));

            return this.status();
        }
        // 実行中の判定と保守ジョブの排他取得は await の前に行う (二重起動と、他の保守ジョブとの競合を防ぐ)
        await this.ensureLoaded();
        if (this.running) return this.status();
        if (this.maintenanceLock.tryAcquire('comment-repair') === false) throw new Error('SeriesMaintenanceIsBusy');

        let started = false;
        try {
            const status = await this.startRun(option);
            started = this.running;
            return status;
        } finally {
            // 実行が始まらなかった場合は排他を解放する (始まった実行は executeRun の終わりで解放する)
            if (started === false) this.maintenanceLock.release('comment-repair');
        }
    }

    /**
     * 本実行の開始 (排他は呼び出し元で取得済み)
     * @param option: apid.SeriesCommentRepairOption
     * @return Promise<apid.SeriesCommentRepairStatus>
     */
    private async startRun(option: apid.SeriesCommentRepairOption): Promise<apid.SeriesCommentRepairStatus> {
        const seriesIds = SeriesCommentRepairModel.normalizeSeriesIds(option.seriesIds);

        // バックフィルと同じ録画の話数を書き換えるため、同時には走らせない
        const backfill = await this.backfill.getStatus();
        if (backfill.state === 'running') throw new Error('SeriesBackfillIsRunning');

        const resumable = this.runs.find(run => run.resumable === true) ?? null;
        let run: RepairRun;
        if (resumable !== null && option.restart !== true) {
            // 作品を指定して続きと違う範囲を始めると、再開位置の意味が崩れるので拒否する
            if (seriesIds !== null && SeriesCommentRepairModel.sameIds(seriesIds, resumable.seriesIds) === false) {
                throw new Error('CommentRepairResumableRunExists');
            }
            run = resumable;
        } else {
            // 中断した実行は破棄する (変更履歴は残るが、最新の実行でなくなるためロールバックできなくなる)
            if (resumable !== null) resumable.resumable = false;
            run = SeriesCommentRepairModel.createRun(seriesIds);
            this.runs.unshift(run);
            await this.trimRuns();
        }

        run.state = 'running';
        run.resumable = false;
        run.finishedAt = null;
        run.error = null;
        this.running = true;
        this.cancelRequested = false;
        await this.persist();
        this.log.system.info(
            `series comment repair: start runId=${run.runId} (lastSeriesId=${run.lastSeriesId}, seriesIds=${
                run.seriesIds === null ? '全件' : run.seriesIds.join(',')
            })`,
        );

        void this.executeRun(run);

        return this.status();
    }

    /**
     * 進捗・最新の実行結果・実行履歴を返す
     * @return Promise<apid.SeriesCommentRepairStatus>
     */
    public async getStatus(): Promise<apid.SeriesCommentRepairStatus> {
        await this.ensureLoaded();

        return this.status();
    }

    /**
     * 実行中の修復を中断する (実行中でなければ何もしない)
     * @return Promise<void>
     */
    public async cancel(): Promise<void> {
        if (this.running) this.cancelRequested = true;
    }

    /**
     * 実行 1 回分の変更を変更前の状態へ戻す
     * @param runId: string
     * @return Promise<apid.SeriesCommentRepairRun>
     */
    public async rollback(runId: string): Promise<RepairRun> {
        await this.ensureLoaded();
        if (this.running) throw new Error('CommentRepairIsRunning');
        const run = this.runs.find(x => x.runId === runId);
        if (run === undefined) throw new Error('CommentRepairRunIsNotFound');
        if (run.rolledBackAt !== null) throw new Error('CommentRepairAlreadyRolledBack');
        // 後の実行の変更の上から戻すと順序が崩れるため、最新の実行からだけ戻せる
        if (this.runs[0] !== run) throw new Error('OnlyLatestCommentRepairCanBeRolledBack');

        const entries = await this.journal.readAll(runId);
        const result: RollbackResult = { restored: 0, alreadyRestored: 0, deletedBroadcasts: 0, conflicts: [] };
        // 記録の逆順に戻す (放送回の作成より後の録画の紐付けを先に外すため)
        for (const entry of [...entries].reverse()) {
            await this.rollbackEntry(entry, result);
        }
        await this.journal.remove(runId);

        run.rolledBackAt = Date.now();
        run.rollback = result;
        run.resumable = false;
        await this.persist();
        this.log.system.info(
            `series comment repair: rolled back runId=${runId} (restored=${result.restored}, ` +
                `alreadyRestored=${result.alreadyRestored}, deletedBroadcasts=${result.deletedBroadcasts}, ` +
                `conflicts=${result.conflicts.length})`,
        );

        return { ...run };
    }

    /**
     * 実行の本体。作品ごとに判定して適用し、完了した作品の位置を保存する
     * @param run: RepairRun
     */
    private async executeRun(run: RepairRun): Promise<void> {
        const memo = new Map<string, RepairLookup>();
        let finished: 'completed' | 'canceled' | 'failed' = 'completed';
        let error: string | null = null;
        try {
            const targets = (await this.resolveTargets(run.seriesIds)).filter(id => id > run.lastSeriesId);
            run.seriesTotal = run.seriesProcessed + targets.length;
            await this.persist();

            for (const seriesId of targets) {
                if (this.cancelRequested) {
                    finished = 'canceled';
                    break;
                }
                const plan = await this.buildPlan(seriesId, memo);
                await this.applyPlan(run.runId, plan);
                run.counts = addSeriesCommentRepairCounts(run.counts, countSeriesCommentRepairPlans([plan]));
                run.lastSeriesId = seriesId;
                run.seriesProcessed++;
                await this.persist();
            }
        } catch (err) {
            if (SeriesCommentRepairModel.isCanceled(err)) {
                finished = 'canceled';
            } else {
                finished = 'failed';
                error = err instanceof Error ? err.message : String(err);
                this.log.system.error(`series comment repair: failed runId=${run.runId}`);
                this.log.system.error(err);
            }
        }

        run.state = finished;
        run.error = error;
        run.finishedAt = Date.now();
        // 中断・失敗は続きから再開できる (ロールバック済みの実行は除く)
        run.resumable = finished !== 'completed' && run.rolledBackAt === null;
        this.running = false;
        this.cancelRequested = false;
        // 本実行の排他を解放する (start() で取得したもの)
        this.maintenanceLock.release('comment-repair');
        this.log.system.info(
            `series comment repair: ${finished} runId=${run.runId} (processed=${run.seriesProcessed}/${run.seriesTotal}, ` +
                `linked=${run.counts.linked}, created=${run.counts.broadcastsCreated}, ` +
                `migrated=${run.counts.episodesMigrated}, pending=${run.counts.pending})`,
        );
        await this.persist().catch(err => {
            this.log.system.error('series comment repair: failed to persist the final state');
            this.log.system.error(err);
        });
    }

    /**
     * ドライランを開始する (DB を変えない)
     * @param seriesIds: number[] | null
     */
    private startDryRun(seriesIds: number[] | null): void {
        const report: apid.SeriesCommentRepairDryRun = {
            state: 'running',
            seriesIds,
            seriesTotal: 0,
            seriesProcessed: 0,
            startedAt: Date.now(),
            finishedAt: null,
            counts: SeriesCommentRepairModel.zeroCounts(),
            items: [],
            itemsTruncated: false,
            error: null,
        };
        this.dryRunReport = report;
        this.running = true;
        this.cancelRequested = false;
        void this.executeDryRun(report);
    }

    /**
     * ドライランの本体。判定だけを行い、結果を報告へ積む
     * @param report: apid.SeriesCommentRepairDryRun
     */
    private async executeDryRun(report: apid.SeriesCommentRepairDryRun): Promise<void> {
        const memo = new Map<string, RepairLookup>();
        try {
            const targets = await this.resolveTargets(report.seriesIds);
            report.seriesTotal = targets.length;
            let completed = true;
            for (const seriesId of targets) {
                if (this.cancelRequested) {
                    completed = false;
                    break;
                }
                const plan = await this.buildPlan(seriesId, memo);
                report.counts = addSeriesCommentRepairCounts(report.counts, countSeriesCommentRepairPlans([plan]));
                for (const item of SeriesCommentRepairModel.previewItemsOf(plan)) {
                    if (report.items.length < SeriesCommentRepairModel.MAX_PREVIEW_ITEMS) report.items.push(item);
                    else report.itemsTruncated = true;
                }
                report.seriesProcessed++;
            }
            report.state = completed ? 'completed' : 'canceled';
        } catch (err) {
            if (SeriesCommentRepairModel.isCanceled(err)) {
                report.state = 'canceled';
            } else {
                report.state = 'failed';
                report.error = err instanceof Error ? err.message : String(err);
                this.log.system.error('series comment repair (dry run): failed');
                this.log.system.error(err);
            }
        } finally {
            report.finishedAt = Date.now();
            this.running = false;
            this.cancelRequested = false;
        }
    }

    /**
     * 作品 1 件分の判定材料を集めて、判定結果を作る。DB は読むだけ
     * @param seriesId: number
     * @param memo: Map<string, RepairLookup> 同じ実行内の照会結果 (同じ放送局・時刻を何度も引かない)
     * @return Promise<SeriesCommentRepairPlan>
     */
    private async buildPlan(seriesId: number, memo: Map<string, RepairLookup>): Promise<SeriesCommentRepairPlan> {
        const series = await this.seriesDB.getSeries(seriesId);
        if (series === null) return { seriesId, recordings: [], episodes: [] };
        const episodes = await this.seriesDB.listEpisodesBySeriesId(seriesId);
        const links = await this.seriesDB.listLinksForCommentRepair(seriesId);

        // 照会は 1 件ずつ直列に行う (プロバイダーへのレート制御とキャッシュを効かせるため)
        const recordings: RepairRecordingInput[] = [];
        for (const link of links) {
            this.throwIfCanceled();
            recordings.push({
                recordedId: link.recordedId,
                episodeId: link.episodeId,
                channelId: link.channelId,
                startAt: link.startAt,
                currentBroadcastId: link.broadcastId,
                lookup: await this.lookup(link.channelId, link.startAt, memo),
            });
        }

        // 自局の放送予定に対応する既存の放送回 (作成・更新・手動確定の判定に使う)
        const existingBroadcasts = new Map<string, RepairExistingBroadcast>();
        for (const recording of recordings) {
            if (recording.lookup.kind !== 'own') continue;
            const startAt = recording.lookup.program.startAt;
            const key = broadcastKey(recording.channelId, startAt);
            if (existingBroadcasts.has(key)) continue;
            const row = await this.broadcastDB.findByChannelAndStart(recording.channelId, startAt);
            if (row !== null) {
                existingBroadcasts.set(key, {
                    id: row.id,
                    seriesId: Number(row.seriesId),
                    manualLock: row.manualLock === true,
                });
            }
        }

        return planSeriesCommentRepair({
            seriesId,
            seriesSyobocalTid: typeof series.syobocalTid === 'number' ? series.syobocalTid : null,
            episodes: episodes.map(e => ({
                episodeId: e.id,
                comment: typeof e.comment === 'string' ? e.comment : null,
                commentSource: typeof e.commentSource === 'string' ? e.commentSource : null,
            })),
            recordings,
            existingBroadcasts,
        });
    }

    /**
     * 放送局・放送開始時刻でしょぼいカレンダーの放送予定を引く (同じ実行内では結果を使い回す)。
     * 例外は「照会に失敗」として扱い、判定を保留にする (旧データを消さない)
     * @param channelId: number
     * @param startAt: number
     * @param memo: Map<string, RepairLookup>
     * @return Promise<RepairLookup>
     */
    private async lookup(channelId: number, startAt: number, memo: Map<string, RepairLookup>): Promise<RepairLookup> {
        const key = `${channelId}:${startAt}`;
        const cached = memo.get(key);
        if (cached !== undefined) return cached;

        let lookup: RepairLookup;
        try {
            lookup = toRepairLookup(await this.programLookup.lookup(channelId, startAt));
        } catch (err) {
            lookup = { kind: 'unavailable', detail: err instanceof Error ? err.message : String(err) };
        }
        memo.set(key, lookup);

        return lookup;
    }

    /**
     * 作品 1 件分の判定結果を DB へ適用する。
     * 順序: 放送回の作成・更新 → 変更履歴の追記 → 録画の紐付け・話数コメントの移行。
     * 履歴は変更より前に書くので、途中で落ちても戻せる。放送回の作成だけは履歴より前に起きるが、
     * 録画から参照されない放送回は画面に出ないため無害
     * @param runId: string
     * @param plan: SeriesCommentRepairPlan
     */
    private async applyPlan(runId: string, plan: SeriesCommentRepairPlan): Promise<void> {
        const now = Date.now();
        const entries: RepairJournalEntry[] = [];
        // 放送回のキー → 紐付け先の放送回 ID (null は競合で触らない)
        const broadcastIds = new Map<string, number | null>();

        // 1. 放送回の作成・更新 (同じ放送回は 1 回だけ。変更前の内容を履歴へ残す)
        for (const p of plan.recordings) {
            if (p.outcome !== 'linked' || p.broadcast === null) continue;
            const draft = p.broadcast.draft;
            const key = broadcastKey(draft.channelId, draft.startAt);
            if (broadcastIds.has(key)) continue;

            const before = await this.broadcastDB.findByChannelAndStart(draft.channelId, draft.startAt);
            if (before !== null && (before.seriesId !== plan.seriesId || before.episodeId !== p.episodeId)) {
                // 判定から適用までの間に別の作品の放送回になっていた場合は触らない
                broadcastIds.set(key, null);
                continue;
            }
            const row = await this.broadcastDB.upsertFromSyobocal(
                { ...draft, seriesId: plan.seriesId, episodeId: p.episodeId },
                now,
            );
            broadcastIds.set(key, row.id);
            if (before === null) {
                entries.push({
                    kind: 'broadcast',
                    action: 'created',
                    id: row.id,
                    afterUpdatedAt: Number(row.updatedAt),
                });
            } else if (before.manualLock !== true) {
                entries.push({
                    kind: 'broadcast',
                    action: 'updated',
                    id: row.id,
                    before: SeriesCommentRepairModel.snapshotOf(before),
                    afterUpdatedAt: Number(row.updatedAt),
                });
            }
        }

        // 2. 録画の紐付け (変更前の放送回を履歴へ残す)
        const linkWrites: Array<{ recordedId: number; broadcastId: number }> = [];
        for (const p of plan.recordings) {
            if (p.outcome !== 'linked' || p.broadcast === null) continue;
            const key = broadcastKey(p.broadcast.draft.channelId, p.broadcast.draft.startAt);
            const target = broadcastIds.get(key);
            if (typeof target !== 'number') continue;
            const link = await this.seriesDB.findLink(p.recordedId);
            if (link === null) continue;
            const current = link.broadcastId ?? null;
            if (current === target) continue;
            entries.push({ kind: 'link', recordedId: p.recordedId, before: current, after: target });
            linkWrites.push({ recordedId: p.recordedId, broadcastId: target });
        }

        // 3. 話数コメントの移行 (変更前のコメントを履歴へ残す)
        const episodeWrites: Array<{ episodeId: number; comment: string }> = [];
        for (const e of plan.episodes) {
            if (e.action !== 'migrate' || e.expectedComment === null) continue;
            entries.push({
                kind: 'episode',
                episodeId: e.episodeId,
                before: { comment: e.expectedComment, commentSource: e.expectedCommentSource },
            });
            episodeWrites.push({ episodeId: e.episodeId, comment: e.expectedComment });
        }

        // 4. 履歴を先に書いてから、録画と話数を書き換える
        await this.journal.append(runId, entries);
        for (const w of linkWrites) {
            await this.seriesDB.updateLinkBroadcastId(w.recordedId, w.broadcastId);
        }
        for (const w of episodeWrites) {
            await this.seriesDB.clearEpisodeCommentIfUnchanged(w.episodeId, w.comment, now);
        }
    }

    /**
     * 変更履歴 1 件を変更前の状態へ戻す。現在の値が「変更前」なら何もせず、「適用後」なら戻し、
     * どちらでもなければ後から手で変えられているので触らず競合として残す
     * @param entry: RepairJournalEntry
     * @param result: RollbackResult 集計先
     */
    private async rollbackEntry(entry: RepairJournalEntry, result: RollbackResult): Promise<void> {
        const now = Date.now();
        const conflict = (message: string): void => {
            if (result.conflicts.length < SeriesCommentRepairModel.MAX_CONFLICTS) result.conflicts.push(message);
        };

        if (entry.kind === 'link') {
            const link = await this.seriesDB.findLink(entry.recordedId);
            if (link === null) {
                conflict(`録画 ${entry.recordedId}: 紐付けが無くなっているため戻せない`);
            } else if ((link.broadcastId ?? null) === entry.before) {
                result.alreadyRestored++;
            } else if ((link.broadcastId ?? null) === entry.after) {
                await this.seriesDB.updateLinkBroadcastId(entry.recordedId, entry.before);
                result.restored++;
            } else {
                conflict(`録画 ${entry.recordedId}: 修復後に放送回を変更されているため戻さない`);
            }
            return;
        }

        if (entry.kind === 'episode') {
            const episode = await this.seriesDB.findEpisodeById(entry.episodeId);
            if (episode === null) {
                conflict(`話数 ${entry.episodeId}: 無くなっているため戻せない`);
            } else if (
                episode.comment === entry.before.comment &&
                episode.commentSource === entry.before.commentSource
            ) {
                result.alreadyRestored++;
            } else if (episode.comment === null && episode.commentSource === null) {
                const restored = await this.seriesDB.restoreEpisodeComment(entry.episodeId, entry.before, now);
                if (restored) result.restored++;
                else conflict(`話数 ${entry.episodeId}: 戻す途中で値が変わったため戻さない`);
            } else {
                conflict(`話数 ${entry.episodeId}: 修復後に話数コメントを編集されているため戻さない`);
            }
            return;
        }

        // 放送回 (作成したものは削除、更新したものは内容を戻す)
        const row = await this.broadcastDB.findById(entry.id);
        if (entry.action === 'created') {
            if (row === null) {
                result.alreadyRestored++;
            } else if (Number(row.updatedAt) !== entry.afterUpdatedAt) {
                conflict(`放送回 ${entry.id}: 修復後に更新されているため削除しない`);
            } else if ((await this.seriesDB.countLinksByBroadcastId(row.id)) > 0) {
                conflict(`放送回 ${entry.id}: まだ録画から参照されているため削除しない`);
            } else {
                await this.broadcastDB.deleteById(row.id);
                result.deletedBroadcasts++;
            }
            return;
        }

        if (row === null) {
            conflict(`放送回 ${entry.id}: 無くなっているため戻せない`);
        } else if (Number(row.updatedAt) === entry.afterUpdatedAt) {
            await this.broadcastDB.updateById(entry.id, entry.before);
            result.restored++;
        } else if (Number(row.updatedAt) === entry.before.updatedAt) {
            result.alreadyRestored++;
        } else {
            conflict(`放送回 ${entry.id}: 修復後に更新されているため戻さない`);
        }
    }

    /**
     * 対象の作品 ID を昇順で返す。指定が無ければリンクのある全作品
     * @param seriesIds: number[] | null
     * @return Promise<number[]>
     */
    private async resolveTargets(seriesIds: number[] | null): Promise<number[]> {
        if (seriesIds !== null) return [...seriesIds].sort((a, b) => a - b);

        return await this.seriesDB.listSeriesIdsWithLinks();
    }

    /**
     * 中断要求が来ていれば処理を打ち切る
     */
    private throwIfCanceled(): void {
        if (this.cancelRequested) throw new Error(CANCELED_MESSAGE);
    }

    /**
     * app_setting から実行履歴を読む (プロセス生存期間中 1 度だけ)。
     * 異常終了で running のまま残った実行は中断扱いにし、続きから再開できるようにする
     */
    private async ensureLoaded(): Promise<void> {
        if (this.loaded) return;
        this.loaded = true;

        const all = await this.settingsDB.getAll();
        const saved = all[SeriesCommentRepairModel.SETTING_KEY] as { runs?: RepairRun[] } | undefined;
        if (saved && Array.isArray(saved.runs)) {
            this.runs = saved.runs.map(run => ({ ...run, counts: { ...run.counts } }));
        }
        for (const run of this.runs) {
            if (run.state !== 'running') continue;
            run.state = 'canceled';
            run.error = 'Operator の再起動により中断';
            run.finishedAt = run.finishedAt ?? Date.now();
            run.resumable = run.rolledBackAt === null;
        }
    }

    /**
     * 実行履歴を app_setting へ保存する
     */
    private async persist(): Promise<void> {
        await this.settingsDB.upsert({ [SeriesCommentRepairModel.SETTING_KEY]: { runs: this.runs } });
    }

    /**
     * 履歴が上限を超えたら古い実行を捨てる (変更履歴のファイルも消す)
     */
    private async trimRuns(): Promise<void> {
        const removed = this.runs.splice(SeriesCommentRepairModel.MAX_RUNS);
        for (const run of removed) {
            if (run.rolledBackAt === null) await this.journal.remove(run.runId);
        }
    }

    private status(): apid.SeriesCommentRepairStatus {
        const latest = this.runs[0] ?? null;

        return {
            running: this.running,
            run: latest === null ? null : SeriesCommentRepairModel.cloneRun(latest),
            runs: this.runs.map(run => SeriesCommentRepairModel.cloneRun(run)),
            resumableRunId: this.runs.find(run => run.resumable === true)?.runId ?? null,
            dryRun: this.dryRunReport === null ? null : { ...this.dryRunReport, items: [...this.dryRunReport.items] },
        };
    }

    private static cloneRun(run: RepairRun): RepairRun {
        return { ...run, seriesIds: run.seriesIds === null ? null : [...run.seriesIds], counts: { ...run.counts } };
    }

    /**
     * 判定結果を画面の明細へ変換する (話数の変更予定と録画の判定)
     * @param plan: SeriesCommentRepairPlan
     * @return PreviewItem[]
     */
    private static previewItemsOf(plan: SeriesCommentRepairPlan): PreviewItem[] {
        const items: PreviewItem[] = [];
        for (const p of plan.recordings) {
            items.push({
                kind: 'recording',
                seriesId: plan.seriesId,
                recordedId: p.recordedId,
                episodeId: p.episodeId,
                outcome: p.outcome,
                detail: p.detail,
                programComment: SeriesCommentRepairModel.truncate(p.programComment),
            });
        }
        for (const e of plan.episodes) {
            if (e.action === 'none') continue;
            items.push({
                kind: 'episode',
                seriesId: plan.seriesId,
                recordedId: null,
                episodeId: e.episodeId,
                outcome: e.action,
                detail: e.detail,
                programComment: null,
            });
        }

        return items;
    }

    private static truncate(value: string | null): string | null {
        if (value === null) return null;

        return value.length > SeriesCommentRepairModel.PREVIEW_COMMENT_LENGTH
            ? `${value.slice(0, SeriesCommentRepairModel.PREVIEW_COMMENT_LENGTH)}…`
            : value;
    }

    /**
     * 放送回の内容を変更前の値として退避する (ロールバック用)
     * @param row: SeriesBroadcast
     * @return SeriesBroadcastSnapshot
     */
    private static snapshotOf(row: SeriesBroadcast): SeriesBroadcastSnapshot {
        const num = (value: number | string | null | undefined): number | null =>
            value === null || value === undefined ? null : Number(value);

        return {
            seriesId: Number(row.seriesId),
            episodeId: num(row.episodeId),
            endAt: num(row.endAt),
            syobocalPid: num(row.syobocalPid),
            syobocalTid: num(row.syobocalTid),
            syobocalChId: num(row.syobocalChId),
            subTitle: row.subTitle ?? null,
            comment: row.comment ?? null,
            airType: row.airType,
            revision: num(row.revision),
            externalUpdatedAt: num(row.externalUpdatedAt),
            lastSyncedAt: num(row.lastSyncedAt),
            confidence: Number(row.confidence),
            source: row.source ?? null,
            updatedAt: Number(row.updatedAt),
        };
    }

    private static createRun(seriesIds: number[] | null): RepairRun {
        return {
            runId: `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
            state: 'running',
            resumable: false,
            seriesIds,
            startedAt: Date.now(),
            finishedAt: null,
            lastSeriesId: 0,
            seriesTotal: 0,
            seriesProcessed: 0,
            counts: SeriesCommentRepairModel.zeroCounts(),
            error: null,
            rolledBackAt: null,
            rollback: null,
        };
    }

    private static zeroCounts(): apid.SeriesCommentRepairCounts {
        return {
            recordings: 0,
            linked: 0,
            alreadyLinked: 0,
            broadcastsCreated: 0,
            broadcastsUpdated: 0,
            noBroadcast: 0,
            pending: 0,
            manualSkipped: 0,
            mismatched: 0,
            episodesMigrated: 0,
            episodesKept: 0,
            episodesDeferred: 0,
            episodesManualSkipped: 0,
        };
    }

    /**
     * 作品 ID の指定を正規化する。未指定は null (= 全件)。指定があるのに有効な ID が無ければ不正
     * @param value: number[] | undefined
     * @return number[] | null
     */
    private static normalizeSeriesIds(value: number[] | undefined): number[] | null {
        if (value === undefined) return null;
        if (Array.isArray(value) === false) throw new Error('InvalidRequestBody');
        const ids = [...new Set(value.filter(x => Number.isInteger(x) && x > 0))].sort((a, b) => a - b);
        if (ids.length === 0) throw new Error('InvalidRequestBody');

        return ids;
    }

    private static sameIds(a: number[], b: number[] | null): boolean {
        if (b === null) return false;

        return a.length === b.length && a.every((x, i) => x === b[i]);
    }

    private static isCanceled(err: unknown): boolean {
        return err instanceof Error && err.message === CANCELED_MESSAGE;
    }
}
