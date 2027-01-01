import { EventEmitter } from 'events';
import { inject, injectable } from 'inversify';
import internal from 'stream';
import * as apid from '../../../../../api';
import ILogger from '../../../ILogger';
import ILoggerModel from '../../../ILoggerModel';
import IMirakurunClientModel from '../../../IMirakurunClientModel';
import IBackendProvider from '../../../backend/IBackendProvider';
import IBackendRouter from '../../../backend/IBackendRouter';
import BackendUrlRedactor from '../../../backend/BackendUrlRedactor';
import ILiveStreamSourceManageModel, {
    LiveStreamSourceBackendSwitch,
    LiveStreamSourceBranchStats,
    LiveStreamSourceLease,
} from './ILiveStreamSourceManageModel';

interface Branch {
    stream: internal.PassThrough;
    queue: Buffer[];
    head: number;
    queuedBytes: number;
    blocked: boolean;
    pendingEnd: boolean;
    stats: LiveStreamSourceBranchStats;
}

interface SharedSource {
    channelId: apid.ChannelId;
    /** この上流を受けているバックエンド */
    backendId: string;
    stream: internal.Readable;
    branches: Set<Branch>;
    closed: boolean;
    /** 初回データを確認し、共有の候補として登録済み (配信中の切断はここから先の出来事) */
    ready: boolean;
    /** 上流数 (BackendRouter.retainUpstream) として数えているか */
    counted: boolean;
    firstDataAt: number | null;
    /** 上流作成時または最後のデータ受信時刻 */
    lastDataAt: number;
    /** 初回データ・切断を待っている呼び出し側 (null なら成功、Error なら失敗で呼ばれる) */
    waiters: Array<(err: Error | null) => void>;
    /** 最初の枝が付くまでに届いた chunk (枝が無い間に捨てないため) */
    pending: Buffer[];
    pendingBytes: number;
    samples: { time: number; bytes: number }[];
    bufferLimit: number;
    onData: (chunk: Buffer) => void;
    /** 配信中の受信停止を監視するタイマー */
    watchdog: ReturnType<typeof setInterval> | null;
}

/** バックエンドごとの候補失敗 (open 内で次の候補へ進んだ記録) */
interface BackendFailure {
    backendId: string;
    reason: string;
}

/** channelId ごとの直近のバックエンド */
interface ChannelBackendState {
    backendId: string;
    /** 直近に切り替えた時刻 (一度も切り替えていなければ null) */
    switchedAt: number | null;
    /** 配信中に上流が切れた理由 (次の開始で切り替えの理由に使う) */
    lostReason: string | null;
}

const MIB = 1024 * 1024;
const RATE_WINDOW_MS = 5000;

/** 直近 5 秒の受信量から 20 秒分の枝バッファ上限を求める。 */
export function calculateLiveSourceBufferLimit(
    samples: ReadonlyArray<{ time: number; bytes: number }>,
    now: number,
): number {
    const bytes = samples.reduce(
        (sum, sample) => sum + (sample.time > now - RATE_WINDOW_MS && sample.time <= now ? sample.bytes : 0),
        0,
    );
    return Math.min(256 * MIB, Math.max(32 * MIB, (bytes * 20 * 1000) / RATE_WINDOW_MS));
}

/**
 * 同じ channelId のライブ受信を 1 本の上流として共有する。
 *
 * バックエンドの選択と切り替え:
 * - 上流を開くときは候補を優先順に試す。接続失敗・最初のデータが FIRST_DATA_TIMEOUT_MS 来ない場合は次の候補へ進む。
 *   候補が 1 件の場合は従来どおりデータを待たずに枝を返す。
 * - 配信中に上流が切れた場合は、残っている枝を終了させて配信を作り直させる。
 *   張り直しはしない。TS の PAT/PMT・PCR の連続性が崩れ、枝だけ繋いでも復号できないことがあるため。
 *   作り直しで開く際に次の候補が選ばれる
 * - 既に上流が生きている channelId には、後から来た視聴は上流を共有するだけで切り替えない (正常な配信を動かさない)
 * - 切り替えは SWITCH_MIN_INTERVAL_MS の間に同じ channelId で繰り返さない。直前に切り替えた後の新規の開始では
 *   切り替え先のみを試し、失敗しても期限内は別の候補に切り替えない。
 */
@injectable()
export default class LiveStreamSourceManageModel implements ILiveStreamSourceManageModel {
    private static readonly MAX_TOTAL_BUFFER_BYTES = 1024 * MIB;
    private static readonly MAX_PENDING_BYTES = 32 * MIB;
    private static readonly FIRST_DATA_TIMEOUT_MS = 10 * 1000;
    private static readonly CONNECT_TIMEOUT_MS = 30000; // 上流が応答を返すまでの上限
    private static readonly SOURCE_STALLED_MS = 5 * 1000;
    /** 配信中の上流をこの時間データが来なければサーバ側から閉じる (一時的な受信の途切れでは閉じない長さ) */
    private static readonly SOURCE_ABANDON_MS = 10 * 1000;
    private static readonly WATCHDOG_INTERVAL_MS = 1000;
    private static readonly SWITCH_MIN_INTERVAL_MS = 30 * 1000;
    private static readonly allBranches = new Map<
        Branch,
        { manager: LiveStreamSourceManageModel; source: SharedSource }
    >();
    private static readonly BUFFER_LIMIT_REASON = 'live source branch buffer limit exceeded';
    private static readonly TOTAL_BUFFER_LIMIT_REASON = 'live source total buffer limit exceeded';
    private static readonly SWITCH_EVENT = 'backendSwitch';
    private log: ILogger;
    private backendRouter: IBackendRouter;
    private sources = new Map<apid.ChannelId, SharedSource>();
    private openings = new Map<apid.ChannelId, Promise<SharedSource>>();
    private channelBackends = new Map<apid.ChannelId, ChannelBackendState>();
    private switchEmitter = new EventEmitter();

    constructor(
        @inject('ILoggerModel') logger: ILoggerModel,
        @inject('IMirakurunClientModel') _mirakurunClientModel: IMirakurunClientModel,
        @inject('IBackendRouter') backendRouter: IBackendRouter,
    ) {
        this.log = logger.getLogger();
        this.backendRouter = backendRouter;
    }

    /**
     * channelId 単位で共有する Mirakurun 受信から配信枝を取得する
     * @param channelId: apid.ChannelId
     * @param priority: number Mirakurun の受信優先度
     * @return Promise<LiveStreamSourceLease>
     */
    public async acquire(channelId: apid.ChannelId, priority: number): Promise<LiveStreamSourceLease> {
        let source = this.sources.get(channelId);
        // EOF を出さずに止まった上流は、再接続も同じ無音の接続へ吸い込まれる。
        // 既存の枝も終了させ、次の視聴で正常な上流を開き直す。
        if (
            source !== undefined &&
            !source.closed &&
            Date.now() - source.lastDataAt >= LiveStreamSourceManageModel.SOURCE_STALLED_MS
        ) {
            this.handleUpstreamClosed(source, 'upstream stalled');
            source.stream.destroy();
            source = undefined;
        }
        if (typeof source === 'undefined' || source.closed === true) {
            let opening = this.openings.get(channelId);
            if (typeof opening === 'undefined') {
                opening = this.open(channelId, priority);
                this.openings.set(channelId, opening);
            }

            try {
                source = await opening;
            } finally {
                if (this.openings.get(channelId) === opening) {
                    this.openings.delete(channelId);
                }
            }
        }

        if (source.closed === true || this.sources.get(channelId) !== source) {
            return await this.acquire(channelId, priority);
        }

        const branch: Branch = {
            stream: new internal.PassThrough(),
            queue: [],
            head: 0,
            queuedBytes: 0,
            blocked: false,
            pendingEnd: false,
            stats: {
                sentBytes: 0,
                queuedBytes: 0,
                maxQueuedBytes: 0,
                disconnectReason: null,
                backendId: source.backendId,
            },
        };
        source.branches.add(branch);
        LiveStreamSourceManageModel.allBranches.set(branch, { manager: this, source });
        // エンコード経路など、利用側が error を購読しない場合にも未処理例外にしない。
        branch.stream.on('error', () => {});
        branch.stream.on('drain', () => this.flushBranch(branch));
        branch.stream.once('close', () => {
            if (branch.stats.disconnectReason === null) branch.stats.disconnectReason = 'branch closed';
            this.release(source as SharedSource, branch);
        });
        this.flushPending(source, branch);
        this.log.stream.debug(`reuse mirakurun service stream: ${channelId} (references: ${source.branches.size})`);

        let released = false;
        return {
            stream: branch.stream,
            getStats: () => ({ ...branch.stats, queuedBytes: this.getQueuedBytes(branch) }),
            release: () => {
                if (released === true) {
                    return;
                }
                released = true;
                this.release(source as SharedSource, branch);
            },
        };
    }

    /**
     * バックエンドの切り替えを購読する
     * @param listener: (event: LiveStreamSourceBackendSwitch) => void
     * @return () => void 購読を外す関数
     */
    public onBackendSwitch(listener: (event: LiveStreamSourceBackendSwitch) => void): () => void {
        this.switchEmitter.on(LiveStreamSourceManageModel.SWITCH_EVENT, listener);

        return () => {
            this.switchEmitter.off(LiveStreamSourceManageModel.SWITCH_EVENT, listener);
        };
    }

    /**
     * channelId の上流を、候補のバックエンドを順に試して開く
     * @param channelId: apid.ChannelId
     * @param priority: number Mirakurun の受信優先度
     * @return Promise<SharedSource>
     */
    private async open(channelId: apid.ChannelId, priority: number): Promise<SharedSource> {
        this.log.stream.info(`get mirakurun service stream: ${channelId}`);

        const candidates = this.orderCandidates(channelId);
        if (candidates.length === 0) {
            this.log.system.error(`no backend is available for live stream: ${channelId}`);
            throw new Error(`BackendIsNotAvailable: channelId: ${channelId}, purpose: live`);
        }

        const failures: BackendFailure[] = [];
        const failoverEnabled = this.backendRouter.hasAdditionalBackends?.() ?? candidates.length > 1;
        for (let index = 0; index < candidates.length; index++) {
            const provider = candidates[index];
            const hasNext = index < candidates.length - 1;
            if (this.backendRouter.beginStreamAttempt?.(provider.id) === false) continue;
            try {
                const source = await this.openCandidate(
                    channelId,
                    priority,
                    provider,
                    failoverEnabled ? LiveStreamSourceManageModel.FIRST_DATA_TIMEOUT_MS : null,
                );
                this.commitSwitch(channelId, provider.id, failures);

                return source;
            } catch (err: unknown) {
                const reason = BackendUrlRedactor.redactText(errorMessage(err));
                failures.push({ backendId: provider.id, reason });
                this.backendRouter.reportStreamFailure?.(provider.id, reason);
                this.log.system.error(`get mirakurun service stream failed: ${channelId} (backend: ${provider.id})`);
                if (hasNext === false) {
                    throw err;
                }
                this.log.stream.warn(
                    `live backend failover: ${channelId} ${provider.id} -> next candidate (${reason})`,
                );
            }
        }

        throw new Error(`BackendIsNotAvailable: channelId: ${channelId}, purpose: live`);
    }

    /**
     * 1 つの候補から上流を開き、初回データまで確認する。確認できたものだけ共有に登録する
     * @param channelId: apid.ChannelId
     * @param priority: number
     * @param provider: IBackendProvider
     * @param firstDataTimeoutMs: number | null null なら初回データを待たない
     * @return Promise<SharedSource>
     */
    private async openCandidate(
        channelId: apid.ChannelId,
        priority: number,
        provider: IBackendProvider,
        firstDataTimeoutMs: number | null,
    ): Promise<SharedSource> {
        const controller = new AbortController();
        const startedAt = Date.now();
        let timedOut = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const request = provider.getServiceStream({
            channelId,
            priority,
            decode: true,
            purpose: 'live',
            signal: controller.signal,
        });
        // タイムアウト後に応答が届く実装でも、使われない接続を残さない。
        void request.then(
            stream => {
                if (timedOut && !stream.destroyed) stream.destroy();
            },
            () => {},
        );
        // 切り替え先がない場合も、応答しないバックエンドを待ち続けない
        const connectTimeoutMs = firstDataTimeoutMs ?? LiveStreamSourceManageModel.CONNECT_TIMEOUT_MS;
        const stream = await Promise.race([
            request,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    timedOut = true;
                    controller.abort();
                    reject(new Error(`NoDataWithin${connectTimeoutMs}ms`));
                }, connectTimeoutMs);
            }),
        ]).finally(() => {
            if (timer !== undefined) clearTimeout(timer);
        });
        const source = this.createSource(channelId, provider.id, stream);
        try {
            if (firstDataTimeoutMs !== null) {
                await this.waitForFirstData(source, Math.max(0, firstDataTimeoutMs - (Date.now() - startedAt)));
            }
        } catch (err: unknown) {
            controller.abort();
            this.discardSource(source);
            throw err;
        }

        source.ready = true;
        this.sources.set(channelId, source);
        this.retainUpstream(source);
        this.startWatchdog(source);

        return source;
    }

    /**
     * 上流の受信から共有元を作り、データ・終了の購読を始める
     * @param channelId: apid.ChannelId
     * @param backendId: string
     * @param stream: internal.Readable
     * @return SharedSource
     */
    private createSource(channelId: apid.ChannelId, backendId: string, stream: internal.Readable): SharedSource {
        const source: SharedSource = {
            channelId,
            backendId,
            stream,
            branches: new Set(),
            closed: false,
            ready: false,
            counted: false,
            firstDataAt: null,
            lastDataAt: Date.now(),
            waiters: [],
            pending: [],
            pendingBytes: 0,
            samples: [],
            bufferLimit: 32 * MIB,
            onData: (chunk: Buffer) => this.onSourceData(source, chunk),
            watchdog: null,
        };

        stream.once('close', () => this.handleUpstreamClosed(source, 'upstream closed'));
        stream.once('end', () => this.handleUpstreamClosed(source, 'upstream ended'));
        stream.once('error', err => {
            this.log.system.error(`shared mirakurun service stream error: ${channelId}`);
            this.log.system.error(err);
            this.handleUpstreamClosed(source, `upstream error: ${err.message}`);
            if (stream.destroyed === false) {
                stream.destroy();
            }
        });
        // 枝が付く前に届いたデータは source.pending に溜めるため、ここで流し始めても失わない
        stream.on('data', source.onData);

        return source;
    }

    /**
     * 配信中の上流を監視し、データが来なくなったら閉じて枝を終了させる。
     * 次の視聴開始を待つと、再生中の端末は無音の接続を掴んだままになる
     * @param source: SharedSource
     */
    private startWatchdog(source: SharedSource): void {
        let checkedAt = Date.now();
        source.watchdog = setInterval(() => {
            const now = Date.now();
            // タイマー自体が遅れた回は、イベントループの停滞で受信が処理待ちの可能性があるので判定しない
            const delayed = now - checkedAt >= LiveStreamSourceManageModel.WATCHDOG_INTERVAL_MS * 2;
            checkedAt = now;
            if (delayed || now - source.lastDataAt < LiveStreamSourceManageModel.SOURCE_ABANDON_MS) return;

            this.log.stream.warn(
                `live source has no data: ${source.channelId} (backend: ${source.backendId}, ` +
                    `${source.firstDataAt === null ? 'never received' : 'stopped'})`,
            );
            this.handleUpstreamClosed(source, 'upstream stalled');
            source.stream.destroy();
        }, LiveStreamSourceManageModel.WATCHDOG_INTERVAL_MS);
        source.watchdog.unref?.();
    }

    private stopWatchdog(source: SharedSource): void {
        if (source.watchdog !== null) clearInterval(source.watchdog);
        source.watchdog = null;
    }

    /**
     * 上流の 1 chunk を各枝へ流す。枝が無い間は pending に溜める
     * @param source: SharedSource
     * @param chunk: Buffer
     */
    private onSourceData(source: SharedSource, chunk: Buffer): void {
        if (source.firstDataAt === null) {
            source.firstDataAt = Date.now();
            this.backendRouter.reportStreamSuccess?.(source.backendId);
            for (const waiter of source.waiters.splice(0)) waiter(null);
        }

        const now = Date.now();
        source.lastDataAt = now;
        const second = Math.floor(now / 1000) * 1000;
        source.samples = source.samples.filter(sample => sample.time > now - RATE_WINDOW_MS);
        const last = source.samples[source.samples.length - 1];
        if (last != null && last.time === second) last.bytes += chunk.length;
        else source.samples.push({ time: second, bytes: chunk.length });
        source.bufferLimit = calculateLiveSourceBufferLimit(source.samples, now);

        if (source.branches.size === 0) {
            this.holdPending(source, chunk);
        } else {
            for (const branch of source.branches) this.writeBranch(source, branch, chunk);
        }
        this.enforceTotalLimit();
    }

    /**
     * 枝が無い間の chunk を上限まで溜める。上限を超えたら古いものから捨てる
     * @param source: SharedSource
     * @param chunk: Buffer
     */
    private holdPending(source: SharedSource, chunk: Buffer): void {
        source.pending.push(chunk);
        source.pendingBytes += chunk.length;
        while (source.pendingBytes > LiveStreamSourceManageModel.MAX_PENDING_BYTES && source.pending.length > 1) {
            const dropped = source.pending.shift() as Buffer;
            source.pendingBytes -= dropped.length;
        }
    }

    /**
     * 最初の枝へ溜めていた chunk を流す
     * @param source: SharedSource
     * @param branch: Branch
     */
    private flushPending(source: SharedSource, branch: Branch): void {
        const pending = source.pending;
        source.pending = [];
        source.pendingBytes = 0;
        for (const chunk of pending) {
            if (branch.stream.destroyed === true) break;
            this.writeBranch(source, branch, chunk);
        }
    }

    /**
     * 初回データまたは失敗を待つ
     * @param source: SharedSource
     * @param timeoutMs: number | null null なら時間制限なし
     * @return Promise<void>
     */
    private waitForFirstData(source: SharedSource, timeoutMs: number | null): Promise<void> {
        if (source.firstDataAt !== null) return Promise.resolve();
        if (source.closed === true) return Promise.reject(new Error('UpstreamClosedBeforeData'));

        return new Promise<void>((resolve, reject) => {
            let timer: ReturnType<typeof setTimeout> | null = null;
            const finish = (err: Error | null): void => {
                if (timer !== null) clearTimeout(timer);
                const index = source.waiters.indexOf(finish);
                if (index !== -1) source.waiters.splice(index, 1);
                if (err === null) resolve();
                else reject(err);
            };
            source.waiters.push(finish);
            if (timeoutMs !== null) {
                timer = setTimeout(() => finish(new Error(`NoDataWithin${timeoutMs}ms`)), timeoutMs);
            }
        });
    }

    /**
     * 初回データの確認に失敗した上流を閉じる (共有には登録していないので枝は無い)
     * @param source: SharedSource
     */
    private discardSource(source: SharedSource): void {
        source.closed = true;
        source.stream.removeListener('data', source.onData);
        if (source.stream.destroyed === false) {
            source.stream.destroy();
        }
    }

    /**
     * 上流が閉じた (終了・エラー・切断) ときの後始末。配信中に起きたものは失敗として記録する
     * @param source: SharedSource
     * @param reason: string
     */
    private handleUpstreamClosed(source: SharedSource, reason: string): void {
        if (source.closed === true) {
            return;
        }
        source.closed = true;
        this.stopWatchdog(source);
        source.stream.removeListener('data', source.onData);
        if (this.sources.get(source.channelId) === source) {
            this.sources.delete(source.channelId);
        }
        const wasReady = source.ready === true;
        this.releaseUpstream(source);

        for (const waiter of source.waiters.splice(0)) waiter(new Error(`UpstreamClosedBeforeData: ${reason}`));
        if (wasReady === true) {
            this.backendRouter.reportStreamFailure?.(source.backendId, reason);
            const state = this.channelBackends.get(source.channelId);
            if (state !== undefined && state.backendId === source.backendId) {
                state.lostReason = reason;
            }
        }

        for (const branch of source.branches) {
            if (branch.stream.destroyed === false) {
                if (branch.stats.disconnectReason === null) branch.stats.disconnectReason = reason;
                branch.pendingEnd = true;
                this.flushBranch(branch);
            }
        }
        source.branches.clear();
        this.log.stream.info(`close shared mirakurun service stream: ${source.channelId} (${reason})`);
    }

    /**
     * 配信枝を閉じ、最後の枝なら Mirakurun 受信も閉じる
     * @param source: SharedSource
     * @param branch: Branch
     */
    private release(source: SharedSource, branch: Branch): void {
        const removed = source.branches.delete(branch);
        LiveStreamSourceManageModel.allBranches.delete(branch);
        branch.queue = [];
        branch.head = 0;
        branch.queuedBytes = 0;
        if (branch.stats.disconnectReason === null) branch.stats.disconnectReason = 'released';
        if (branch.stream.destroyed === false) {
            branch.stream.destroy();
        }

        if (removed === false) return;

        this.log.stream.debug(
            `release mirakurun service stream: ${source.channelId} (references: ${source.branches.size})`,
        );
        if (source.branches.size !== 0 || source.closed === true) {
            return;
        }

        source.closed = true;
        this.stopWatchdog(source);
        source.stream.removeListener('data', source.onData);
        if (this.sources.get(source.channelId) === source) {
            this.sources.delete(source.channelId);
        }
        this.releaseUpstream(source);
        this.log.stream.info(`close shared mirakurun service stream: ${source.channelId}`);
        source.stream.destroy();
    }

    /**
     * 候補の順番を決める。直近の切り替えから SWITCH_MIN_INTERVAL_MS の間は切り替え先を先頭にする
     * @param channelId: apid.ChannelId
     * @return IBackendProvider[]
     */
    private orderCandidates(channelId: apid.ChannelId): IBackendProvider[] {
        const candidates = this.backendRouter.selectForStream(channelId, 'live');
        const state = this.channelBackends.get(channelId);
        if (state === undefined || state.switchedAt === null) return candidates;
        if (Date.now() - state.switchedAt >= LiveStreamSourceManageModel.SWITCH_MIN_INTERVAL_MS) return candidates;

        const sticky = candidates.find(provider => provider.id === state.backendId);
        // 往復を防ぐために今の系を優先するだけで、他の候補は消さない。
        // 消すと、切り替え直後に今の系も落ちたとき、健全な予備があるのに配信できなくなる
        return sticky === undefined ? candidates : [sticky, ...candidates.filter(provider => provider !== sticky)];
    }

    /**
     * 開けた上流のバックエンドを記録し、前回と違えば切り替えを通知する
     * @param channelId: apid.ChannelId
     * @param backendId: string 開けた上流のバックエンド
     * @param failures: BackendFailure[] この開始で失敗した候補
     */
    private commitSwitch(channelId: apid.ChannelId, backendId: string, failures: BackendFailure[]): void {
        const now = Date.now();
        const previous = this.channelBackends.get(channelId);
        const fromBackendId = failures[0]?.backendId ?? previous?.backendId ?? null;
        if (fromBackendId === null || fromBackendId === backendId) {
            this.channelBackends.set(channelId, {
                backendId,
                switchedAt: previous?.switchedAt ?? null,
                lostReason: null,
            });

            return;
        }

        const reason =
            failures.length > 0
                ? failures.map(failure => `${failure.backendId}: ${failure.reason}`).join('; ')
                : (previous?.lostReason ?? 'candidate changed');
        this.channelBackends.set(channelId, {
            backendId,
            switchedAt: previous?.backendId === backendId ? previous.switchedAt : now,
            lostReason: null,
        });
        this.log.stream.warn(`live backend switched: ${channelId} ${fromBackendId} -> ${backendId} (${reason})`);
        this.emitSwitch({ channelId, fromBackendId, toBackendId: backendId, reason, at: now });
    }

    /**
     * 切り替えを購読者へ知らせる。購読者の例外で配信を止めない
     * @param event: LiveStreamSourceBackendSwitch
     */
    private emitSwitch(event: LiveStreamSourceBackendSwitch): void {
        try {
            this.switchEmitter.emit(LiveStreamSourceManageModel.SWITCH_EVENT, event);
        } catch (err: unknown) {
            this.log.system.error(err instanceof Error ? err : String(err));
        }
    }

    /**
     * 上流 1 本を数える (同じ source は 1 回だけ)
     * @param source: SharedSource
     */
    private retainUpstream(source: SharedSource): void {
        if (source.counted === true) return;
        source.counted = true;
        this.backendRouter.retainUpstream?.(source.backendId);
    }

    /**
     * 上流 1 本の数を戻す (同じ source は 1 回だけ)
     * @param source: SharedSource
     */
    private releaseUpstream(source: SharedSource): void {
        if (source.counted === false) return;
        source.counted = false;
        this.backendRouter.releaseUpstream?.(source.backendId);
    }

    private getQueuedBytes(branch: Branch): number {
        return branch.queuedBytes + branch.stream.readableLength + branch.stream.writableLength;
    }

    private recordQueueSize(branch: Branch): void {
        branch.stats.maxQueuedBytes = Math.max(branch.stats.maxQueuedBytes, this.getQueuedBytes(branch));
    }

    private writeBranch(source: SharedSource, branch: Branch, chunk: Buffer): void {
        if (branch.stream.destroyed === true) return;
        if (branch.blocked === true) {
            if (this.getQueuedBytes(branch) + chunk.length > source.bufferLimit) {
                this.failBranch(source, branch);
                return;
            }
            branch.queue.push(chunk);
            branch.queuedBytes += chunk.length;
        } else {
            branch.stats.sentBytes += chunk.length;
            branch.blocked = !branch.stream.write(chunk);
        }
        this.recordQueueSize(branch);
        if (this.getQueuedBytes(branch) > source.bufferLimit) {
            this.failBranch(source, branch);
        }
    }

    private enforceTotalLimit(): void {
        let total = 0;
        let largest:
            { branch: Branch; manager: LiveStreamSourceManageModel; source: SharedSource; bytes: number } | undefined;
        for (const [branch, owner] of LiveStreamSourceManageModel.allBranches) {
            const bytes = owner.manager.getQueuedBytes(branch);
            total += bytes;
            if (largest == null || bytes > largest.bytes) largest = { branch, ...owner, bytes };
        }
        if (total > LiveStreamSourceManageModel.MAX_TOTAL_BUFFER_BYTES && largest != null) {
            largest.manager.failBranch(
                largest.source,
                largest.branch,
                LiveStreamSourceManageModel.TOTAL_BUFFER_LIMIT_REASON,
            );
            this.enforceTotalLimit();
        }
    }

    private failBranch(
        source: SharedSource,
        branch: Branch,
        reason = LiveStreamSourceManageModel.BUFFER_LIMIT_REASON,
    ): void {
        branch.stats.disconnectReason = reason;
        this.log.stream.warn(`${reason}: ${source.channelId} (queued: ${this.getQueuedBytes(branch)})`);
        branch.stream.destroy(new Error(reason));
        this.release(source, branch);
    }

    private flushBranch(branch: Branch): void {
        if (branch.stream.destroyed === true) return;
        // drain を受けた場合のみ blocked を解除する。上流終了時は drain を待つ。
        if (branch.blocked === true && branch.stream.writableNeedDrain === true) return;
        branch.blocked = false;
        while (branch.head < branch.queue.length && branch.blocked === false && branch.stream.destroyed === false) {
            const chunk = branch.queue[branch.head];
            delete branch.queue[branch.head++];
            branch.queuedBytes -= chunk.length;
            branch.stats.sentBytes += chunk.length;
            branch.blocked = !branch.stream.write(chunk);
            this.recordQueueSize(branch);
        }
        if (branch.head === branch.queue.length) {
            branch.queue = [];
            branch.head = 0;
        } else if (branch.head > 1024 && branch.head * 2 >= branch.queue.length) {
            branch.queue = branch.queue.slice(branch.head);
            branch.head = 0;
        }
        if (branch.pendingEnd === true && branch.queue.length === 0 && branch.stream.destroyed === false) {
            branch.stream.end();
        }
    }
}

/**
 * 例外からメッセージを取り出す
 * @param err: unknown
 * @return string
 */
function errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}
