import { inject, injectable } from 'inversify';
import internal from 'stream';
import * as apid from '../../../../../api';
import ILogger from '../../../ILogger';
import ILoggerModel from '../../../ILoggerModel';
import IMirakurunClientModel from '../../../IMirakurunClientModel';
import IBackendRouter from '../../../backend/IBackendRouter';
import ILiveStreamSourceManageModel, {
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
    stream: internal.Readable;
    branches: Set<Branch>;
    closed: boolean;
    samples: { time: number; bytes: number }[];
    bufferLimit: number;
    onData: (chunk: Buffer) => void;
}

const MIB = 1024 * 1024;
const RATE_WINDOW_MS = 5000;

/** 直近 5 秒の受信量から 20 秒分の枝バッファ上限を求める。 */
export function calculateLiveSourceBufferLimit(samples: ReadonlyArray<{ time: number; bytes: number }>, now: number): number {
    const bytes = samples.reduce((sum, sample) => sum + (sample.time > now - RATE_WINDOW_MS && sample.time <= now ? sample.bytes : 0), 0);
    return Math.min(256 * MIB, Math.max(32 * MIB, (bytes * 20 * 1000) / RATE_WINDOW_MS));
}

@injectable()
export default class LiveStreamSourceManageModel implements ILiveStreamSourceManageModel {
    private static readonly MAX_TOTAL_BUFFER_BYTES = 1024 * MIB;
    private static readonly allBranches = new Map<Branch, { manager: LiveStreamSourceManageModel; source: SharedSource }>();
    private static readonly BUFFER_LIMIT_REASON = 'live source branch buffer limit exceeded';
    private static readonly TOTAL_BUFFER_LIMIT_REASON = 'live source total buffer limit exceeded';
    private log: ILogger;
    private backendRouter: IBackendRouter;
    private sources = new Map<apid.ChannelId, SharedSource>();
    private openings = new Map<apid.ChannelId, Promise<SharedSource>>();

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
            stats: { sentBytes: 0, queuedBytes: 0, maxQueuedBytes: 0, disconnectReason: null },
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
     * channelId 用の Mirakurun 受信を開く
     * @param channelId: apid.ChannelId
     * @param priority: number Mirakurun の受信優先度
     * @return Promise<SharedSource>
     */
    private async open(channelId: apid.ChannelId, priority: number): Promise<SharedSource> {
        this.log.stream.info(`get mirakurun service stream: ${channelId}`);

        const stream = await this.backendRouter
            .selectForStream(channelId, 'live')[0]
            .getServiceStream({ channelId, priority, decode: true, purpose: 'live' })
            .catch(err => {
                this.log.system.error(`get mirakurun service stream failed: ${channelId}`);
                throw err;
            });
        const source: SharedSource = {
            channelId,
            stream,
            branches: new Set(),
            closed: false,
            samples: [],
            bufferLimit: 32 * MIB,
            onData: (chunk: Buffer) => {
                const now = Date.now();
                const second = Math.floor(now / 1000) * 1000;
                source.samples = source.samples.filter(sample => sample.time > now - RATE_WINDOW_MS);
                const last = source.samples[source.samples.length - 1];
                if (last != null && last.time === second) last.bytes += chunk.length;
                else source.samples.push({ time: second, bytes: chunk.length });
                source.bufferLimit = calculateLiveSourceBufferLimit(source.samples, now);
                for (const branch of source.branches) this.writeBranch(source, branch, chunk);
                this.enforceTotalLimit();
            },
        };

        const onClose = (): void => {
            if (source.closed === true) {
                return;
            }
            source.closed = true;
            source.stream.removeListener('data', source.onData);
            if (this.sources.get(channelId) === source) {
                this.sources.delete(channelId);
            }
            for (const branch of source.branches) {
                if (branch.stream.destroyed === false) {
                    branch.pendingEnd = true;
                    this.flushBranch(branch);
                }
            }
            source.branches.clear();
            this.log.stream.info(`close shared mirakurun service stream: ${channelId}`);
        };
        stream.once('close', onClose);
        stream.once('end', onClose);
        stream.once('error', err => {
            this.log.system.error(`shared mirakurun service stream error: ${channelId}`);
            this.log.system.error(err);
            onClose();
            if (stream.destroyed === false) {
                stream.destroy();
            }
        });

        this.sources.set(channelId, source);
        // data の flow は次の tick から始まり、それまでに acquire の継続処理が最初の枝を同期的に追加する。
        stream.on('data', source.onData);

        return source;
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
        source.stream.removeListener('data', source.onData);
        if (this.sources.get(source.channelId) === source) {
            this.sources.delete(source.channelId);
        }
        this.log.stream.info(`close shared mirakurun service stream: ${source.channelId}`);
        source.stream.destroy();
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
        let largest: { branch: Branch; manager: LiveStreamSourceManageModel; source: SharedSource; bytes: number } | undefined;
        for (const [branch, owner] of LiveStreamSourceManageModel.allBranches) {
            const bytes = owner.manager.getQueuedBytes(branch);
            total += bytes;
            if (largest == null || bytes > largest.bytes) largest = { branch, ...owner, bytes };
        }
        if (total > LiveStreamSourceManageModel.MAX_TOTAL_BUFFER_BYTES && largest != null) {
            largest.manager.failBranch(largest.source, largest.branch, LiveStreamSourceManageModel.TOTAL_BUFFER_LIMIT_REASON);
            this.enforceTotalLimit();
        }
    }

    private failBranch(source: SharedSource, branch: Branch, reason = LiveStreamSourceManageModel.BUFFER_LIMIT_REASON): void {
        branch.stats.disconnectReason = reason;
        this.log.stream.warn(
            `${reason}: ${source.channelId} (queued: ${this.getQueuedBytes(branch)})`,
        );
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
