/**
 * Copyright (c) 2014 Jimb Esser
 * Released under the MIT license
 * http://opensource.org/licenses/mit-license.php
 *
 * https://github.com/Jimbly/node-tail-stream を元にした録画追従reader。
 */
import * as fs from 'node:fs';
import { Readable, ReadableOptions } from 'node:stream';

export interface TailStreamOption extends ReadableOptions {
    start?: number;
    shouldKeepWaiting?: () => boolean | Promise<boolean>;
    maxIdleMs?: number;
}

export const shouldWaitForTailGrowth = (shouldKeepWaiting: boolean, idleMs: number, maxIdleMs: number): boolean =>
    shouldKeepWaiting && idleMs < maxIdleMs;

class TailStream extends Readable {
    private offset: number;
    private handle: fs.promises.FileHandle | null = null;
    private pending: Promise<Buffer | null> | null = null;
    private pollTimer: NodeJS.Timeout | null = null;
    private wakePoll: (() => void) | null = null;
    private cancelPermission: (() => void) | null = null;
    private idleStartedAt: number | null = null;
    private readonly keepWaiting: () => boolean | Promise<boolean>;
    private readonly maxIdleMs: number;

    constructor(
        private readonly filename: string,
        option: TailStreamOption,
    ) {
        // closeは実FileHandle解放後に発行する。参照リースはこのcloseを待つ。
        super({ ...option, autoDestroy: true, emitClose: true });
        this.offset = option.start ?? 0;
        this.keepWaiting = option.shouldKeepWaiting ?? (() => false);
        this.maxIdleMs = option.maxIdleMs ?? 60000;
    }

    private async waitForGrowth(): Promise<boolean> {
        const start = this.idleStartedAt ?? (this.idleStartedAt = Date.now());
        const remaining = this.maxIdleMs - (Date.now() - start);
        if (this.destroyed || remaining <= 0) return false;
        // DB状態問い合わせは読み取りfdを保持する理由にしない。destroy/上限で待機を解除する。
        let deadline: NodeJS.Timeout | undefined;
        const permission = new Promise<boolean>(resolve => {
            this.cancelPermission = () => resolve(false);
            deadline = setTimeout(() => resolve(false), remaining);
        });
        let allowed: boolean;
        try {
            allowed = await Promise.race([Promise.resolve().then(() => this.keepWaiting()), permission]);
        } finally {
            if (deadline !== undefined) clearTimeout(deadline);
            this.cancelPermission = null;
        }
        if (this.destroyed || !shouldWaitForTailGrowth(allowed, Date.now() - start, this.maxIdleMs)) return false;
        await new Promise<void>(resolve => {
            this.wakePoll = resolve;
            this.pollTimer = setTimeout(
                () => {
                    this.pollTimer = null;
                    this.wakePoll = null;
                    resolve();
                },
                Math.min(1000, Math.max(1, this.maxIdleMs - (Date.now() - start))),
            );
        });
        return !this.destroyed;
    }

    private async readNext(size: number): Promise<Buffer | null> {
        while (!this.destroyed) {
            if (this.handle === null) {
                try {
                    this.handle = await fs.promises.open(this.filename, 'r');
                } catch (err) {
                    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
                    if (!(await this.waitForGrowth())) throw err;
                    continue;
                }
            }
            if (this.destroyed) return null;
            // パスの再statではなく開いたinodeを観測する。
            const stat = await this.handle.stat();
            if (!stat.isFile()) throw new Error('TailSourceNotRegularFile');
            if (stat.size < this.offset) throw new Error('TailSourceTruncated');
            const count = Math.min(size, stat.size - this.offset);
            if (count > 0) {
                const buffer = Buffer.allocUnsafe(count);
                const { bytesRead } = await this.handle.read(buffer, 0, count, this.offset);
                if (bytesRead > 0) {
                    this.offset += bytesRead;
                    this.idleStartedAt = null;
                    return buffer.subarray(0, bytesRead);
                }
            }
            if (!(await this.waitForGrowth())) return null;
        }
        return null;
    }

    public override _read(size: number): void {
        if (this.pending !== null || this.destroyed) return;
        const pending = this.readNext(size);
        this.pending = pending;
        void pending.then(
            chunk => {
                if (this.pending === pending) this.pending = null;
                if (!this.destroyed) this.push(chunk);
            },
            err => {
                if (this.pending === pending) this.pending = null;
                this.destroy(err instanceof Error ? err : new Error(String(err)));
            },
        );
    }

    public override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
        if (this.pollTimer !== null) clearTimeout(this.pollTimer);
        this.pollTimer = null;
        this.wakePoll?.();
        this.wakePoll = null;
        this.cancelPermission?.();
        // open/read中なら完了まで待つ。destroy後に返ってきたfdも必ず閉じる。
        void (async () => {
            await this.pending?.catch(() => undefined);
            const handle = this.handle;
            this.handle = null;
            if (handle !== null) await handle.close();
        })().then(
            () => callback(error),
            err => callback(error ?? (err instanceof Error ? err : new Error(String(err)))),
        );
    }
}

export const createReadStream = (path: string, option: TailStreamOption): TailStream => new TailStream(path, option);
