import internal from 'stream';
import * as apid from '../../../../api';

interface SharedSource {
    sourceKey: string;
    stream: internal.Readable;
    branches: Set<internal.PassThrough>;
    closed: boolean;
    onData: (chunk: Buffer) => void;
    /** 初回データの確認中は、最初の枝が付くまで chunk を溜める (初回データ確認付きで開いた上流だけ true) */
    keepPending: boolean;
    pending: Buffer[];
    /** 初回データ待ちの呼び出し側。chunk の到着で null、切断・期限切れで Error を渡す */
    firstDataWaiter: ((err: Error | null) => void) | null;
}

// 30 秒分の BS4K 相当 (約 4 MB/s)。詰まった枝だけに保持し、超過時はその枝を再接続させる。
const MAX_BRANCH_BUFFER_BYTES = 128 * 1024 * 1024;

export interface RecordingSourceLease {
    stream: internal.PassThrough;
    release(): void;
}

/** 録画間で上流を共有し、予約ごとに独立したストリーム枝を返す。 */
export default class RecordingSourceLeaseManager {
    private sources = new Map<string, SharedSource>();
    private openings = new Map<string, Promise<SharedSource>>();

    constructor(private log?: (message: string) => void) {}

    /**
     * channelId と compatibilityKey が一致する共有上流から予約用の枝を取得する。
     * firstDataTimeoutMs を渡すと、上流を開いた時点で初回データまで待ち、来なければ失敗にする
     * (来た chunk は最初の枝へ渡すため失わない)。省略時は従来どおり待たない。
     * @param channelId: apid.ChannelId
     * @param openSource: () => Promise<internal.Readable>
     * @param compatibilityKey: string priority / decode / backendId など共有条件のキー
     * @param firstDataTimeoutMs: number | null 接続から初回データまでの上限 (ms)
     * @param physicalChannel: { channelType: apid.ChannelType; channel: string } | undefined 全サービス録画で開いた物理チャンネル
     * @return Promise<RecordingSourceLease>
     */
    public async acquire(
        channelId: apid.ChannelId,
        openSource: () => Promise<internal.Readable>,
        compatibilityKey: string = '',
        details: { reserveId: number; priority: number } = { reserveId: -1, priority: 0 },
        firstDataTimeoutMs: number | null = null,
        retainSource?: (stream: internal.Readable) => void,
        physicalChannel?: { channelType: apid.ChannelType; channel: string },
    ): Promise<RecordingSourceLease> {
        // サービス単位のキーは従来どおり維持する。物理チャンネルを指定するのは
        // getChannelStream を実際に開く全サービス録画だけなので、フォールバックした
        // サービス単位ストリームは別のキーになる。
        const sourceKey =
            physicalChannel === undefined
                ? `${channelId}:${compatibilityKey}`
                : `ch:${physicalChannel.channelType}/${physicalChannel.channel}:${compatibilityKey}`;
        let source = this.sources.get(sourceKey);
        if (source === undefined || source.closed === true) {
            let opening = this.openings.get(sourceKey);
            if (opening === undefined) {
                opening = this.open(sourceKey, openSource, firstDataTimeoutMs, retainSource);
                this.openings.set(sourceKey, opening);
            }
            try {
                source = await opening;
            } finally {
                if (this.openings.get(sourceKey) === opening) this.openings.delete(sourceKey);
            }
        }

        if (source.closed === true || this.sources.get(sourceKey) !== source) {
            return this.acquire(
                channelId,
                openSource,
                compatibilityKey,
                details,
                firstDataTimeoutMs,
                retainSource,
                physicalChannel,
            );
        }

        const branch = new internal.PassThrough();
        source.branches.add(branch);
        branch.on('drain', () => {});
        // 初回データ確認中に溜めた chunk は最初の枝へ渡す (以後は枝へ直接流す)
        if (source.keepPending === true) {
            source.keepPending = false;
            const pending = source.pending;
            source.pending = [];
            for (const chunk of pending) branch.write(chunk);
        }
        this.log?.(
            `recording upstream lease ${source.branches.size === 1 ? 'created' : 'reused'}: ` +
                `channelId: ${channelId}, priority: ${details.priority}, ` +
                `references: ${source.branches.size}, ` +
                `reserveId: ${details.reserveId}`,
        );
        branch.once('error', error => {
            if (error.message === 'recording source branch buffer limit exceeded') {
                this.log?.(
                    `recording upstream branch buffer limit exceeded: reserveId: ${details.reserveId}, ` +
                        `writableLength: ${(error as Error & { writableLength?: number }).writableLength ?? branch.writableLength}`,
                );
            }
        });
        return this.createLease(source, branch, details);
    }

    private async open(
        sourceKey: string,
        openSource: () => Promise<internal.Readable>,
        firstDataTimeoutMs: number | null,
        retainSource?: (stream: internal.Readable) => void,
    ): Promise<SharedSource> {
        const startedAt = Date.now();
        const stream =
            firstDataTimeoutMs === null ? await openSource() : await this.openWithin(openSource, firstDataTimeoutMs);
        const branches = new Set<internal.PassThrough>();
        const onData = (chunk: Buffer): void => {
            if (source.keepPending === true && branches.size === 0) {
                source.pending.push(chunk);
                const waiter = source.firstDataWaiter;
                source.firstDataWaiter = null;
                waiter?.(null);
                return;
            }
            for (const branch of branches) {
                if (branch.destroyed) continue;
                if (branch.writableLength + chunk.length > MAX_BRANCH_BUFFER_BYTES) {
                    const error = new Error('recording source branch buffer limit exceeded') as Error & {
                        writableLength: number;
                    };
                    error.writableLength = branch.writableLength;
                    branch.destroy(error);
                } else {
                    branch.write(chunk);
                }
            }
        };
        const source: SharedSource = {
            sourceKey,
            stream,
            branches,
            closed: false,
            onData,
            keepPending: firstDataTimeoutMs !== null,
            pending: [],
            firstDataWaiter: null,
        };
        stream.on('data', onData);
        const finish = (error?: Error): void => {
            if (source.closed === true) return;
            source.closed = true;
            stream.removeListener('data', source.onData);
            if (this.sources.get(sourceKey) === source) this.sources.delete(sourceKey);
            const waiter = source.firstDataWaiter;
            source.firstDataWaiter = null;
            waiter?.(new Error('UpstreamClosedBeforeData'));
            for (const branch of source.branches) {
                if (branch.destroyed === false) {
                    if (error === undefined) branch.end();
                    else branch.destroy(error);
                }
            }
            source.branches.clear();
        };
        stream.once('end', () => finish());
        stream.once('close', () => finish());
        stream.once('error', error => finish(error instanceof Error ? error : new Error(String(error))));

        if (firstDataTimeoutMs !== null) {
            try {
                await this.waitFirstData(source, Math.max(0, firstDataTimeoutMs - (Date.now() - startedAt)));
            } catch (err: unknown) {
                // 初回データが来なかった上流は共有に登録せず閉じる (枝は無い)
                source.closed = true;
                stream.removeListener('data', onData);
                source.pending = [];
                if (stream.destroyed === false) stream.destroy();
                throw err;
            }
        }
        if (source.closed === false) retainSource?.(stream);
        this.sources.set(sourceKey, source);
        return source;
    }

    /**
     * 接続要求を期限付きで待つ。期限後に届いた stream は閉じる
     * @param openSource: () => Promise<internal.Readable>
     * @param timeoutMs: number
     * @return Promise<internal.Readable>
     */
    private async openWithin(
        openSource: () => Promise<internal.Readable>,
        timeoutMs: number,
    ): Promise<internal.Readable> {
        let timedOut = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const request = openSource();
        void request.then(
            stream => {
                if (timedOut === true && stream.destroyed === false) stream.destroy();
            },
            () => {},
        );
        try {
            return await Promise.race([
                request,
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => {
                        timedOut = true;
                        reject(new Error(`NoDataWithin${timeoutMs}ms`));
                    }, timeoutMs);
                }),
            ]);
        } finally {
            if (timer !== undefined) clearTimeout(timer);
        }
    }

    /**
     * 最初の chunk が届くまで待つ
     * @param source: SharedSource
     * @param timeoutMs: number
     * @return Promise<void>
     */
    private waitFirstData(source: SharedSource, timeoutMs: number): Promise<void> {
        if (source.pending.length > 0) return Promise.resolve();
        if (source.closed === true) return Promise.reject(new Error('UpstreamClosedBeforeData'));

        return new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
                if (source.firstDataWaiter === waiter) source.firstDataWaiter = null;
                reject(new Error(`NoDataWithin${timeoutMs}ms`));
            }, timeoutMs);
            const waiter = (err: Error | null): void => {
                clearTimeout(timer);
                if (err === null) resolve();
                else reject(err);
            };
            source.firstDataWaiter = waiter;
        });
    }

    private createLease(
        source: SharedSource,
        branch: internal.PassThrough,
        details: { reserveId: number; priority: number },
    ): RecordingSourceLease {
        let released = false;
        return {
            stream: branch,
            release: () => {
                if (released === true) return;
                released = true;
                this.release(source, branch, details);
            },
        };
    }

    private release(
        source: SharedSource,
        branch: internal.PassThrough,
        details: { reserveId: number; priority: number },
    ): void {
        if (source.branches.delete(branch) === false) return;
        if (branch.destroyed === false) branch.destroy();
        this.log?.(
            `recording upstream branch removed: sourceKey: ${source.sourceKey}, references: ${source.branches.size}, reserveId: ${details.reserveId}`,
        );
        if (source.branches.size !== 0 || source.closed === true) return;

        source.closed = true;
        source.stream.removeListener('data', source.onData);
        if (this.sources.get(source.sourceKey) === source) this.sources.delete(source.sourceKey);
        source.stream.destroy();
        this.log?.(
            `recording upstream closed: sourceKey: ${source.sourceKey}, references: 0, reserveId: ${details.reserveId}`,
        );
    }
}
