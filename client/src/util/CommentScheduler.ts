/** 表示予定時刻は注入した時計と同じ単位 (ミリ秒) で渡す。 */
export interface CommentPlaybackState {
    paused: boolean;
    waiting: boolean;
    stalled: boolean;
}

export interface CommentSchedulerStats {
    received: number;
    rendered: number;
    muted: number;
    duplicated: number;
    queued: number;
    expired: number;
    failed: number;
}

export interface CommentSchedulerOptions<T> {
    isMuted?: (comment: T) => boolean;
    getId?: (comment: T) => string | number | null | undefined;
    now?: () => number;
    maxQueue?: number;
    expiryMs?: number;
}

/** DOM やプレイヤーに依存しない、表示時刻順の有界キュー。 */
export class CommentScheduler<T> {
    private readonly options: CommentSchedulerOptions<T>;
    private readonly maxQueue: number;
    private readonly expiryMs: number;
    private readonly now: () => number;
    private queue: Array<{ comment: T; displayAt: number }> = [];
    private readonly seen = new Set<string | number>();
    private wasStopped = false;
    private stats: CommentSchedulerStats = { received: 0, rendered: 0, muted: 0, duplicated: 0, queued: 0, expired: 0, failed: 0 };

    constructor(options: CommentSchedulerOptions<T> = {}) {
        this.options = options;
        this.maxQueue = Math.max(1, Math.floor(options.maxQueue ?? 300));
        this.expiryMs = Math.max(0, options.expiryMs ?? 4000);
        this.now = options.now ?? Date.now;
    }

    /** コメントを登録する。ID が無いコメントは重複判定しない。 */
    public enqueue(comment: T, displayAt: number = this.now()): boolean {
        this.stats.received++;
        if (this.options.isMuted?.(comment) === true) {
            this.stats.muted++;
            return false;
        }
        const id = this.options.getId?.(comment) ?? (comment as { id?: string | number } | null)?.id;
        if (id !== null && typeof id !== 'undefined') {
            if (this.seen.has(id)) {
                this.stats.duplicated++;
                return false;
            }
            this.seen.add(id);
            // ID 履歴も上限を設け、長時間再生時に増え続けないようにする。
            if (this.seen.size > this.maxQueue * 10) this.seen.delete(this.seen.values().next().value as string | number);
        }
        if (this.queue.length >= this.maxQueue) {
            this.queue.shift();
            this.stats.expired++;
        }
        this.queue.push({ comment, displayAt });
        return true;
    }

    /** 停止中は取り出さず、再開時は期限内であっても滞留分を最新 1 件に絞る。 */
    public tick(now: number, playbackState: CommentPlaybackState): T[] {
        if (playbackState.paused || playbackState.waiting || playbackState.stalled) {
            this.wasStopped = true;
            return [];
        }
        const due: Array<{ comment: T; displayAt: number }> = [];
        const pending: Array<{ comment: T; displayAt: number }> = [];
        for (const entry of this.queue) {
            if (now - entry.displayAt > this.expiryMs) this.stats.expired++;
            else if (entry.displayAt <= now && this.options.isMuted?.(entry.comment) === true) this.stats.muted++;
            else if (entry.displayAt <= now) due.push(entry);
            else pending.push(entry);
        }
        this.queue = pending;
        due.sort((a, b) => a.displayAt - b.displayAt);
        if (this.wasStopped && due.length > 1) {
            this.stats.expired += due.length - 1;
            due.splice(0, due.length - 1);
        }
        this.wasStopped = false;
        return due.map(entry => entry.comment);
    }

    /** 描画アダプターの実行結果を記録する。 */
    public recordResult(success: boolean): void {
        if (success) this.stats.rendered++;
        else this.stats.failed++;
    }

    /** シークや遅延の変更時に保留と ID 履歴を破棄する。統計は維持する。 */
    public reset(): void {
        this.stats.expired += this.queue.length;
        this.queue = [];
        this.seen.clear();
        this.wasStopped = false;
    }

    public getStats(): CommentSchedulerStats {
        return { ...this.stats, queued: this.queue.length };
    }
}
