import * as fs from 'fs';
import * as stream from 'stream';

/** 録画ファイルへの単一書き込み経路を保持する。 */
export default class RecordingSink {
    public readonly passThrough: stream.PassThrough;
    private readonly file: fs.WriteStream;
    private finished: Promise<void> | null = null;
    private bytesWritten = 0;
    private failure: Error | null = null;

    constructor(file: fs.WriteStream, passThrough: stream.PassThrough) {
        this.file = file;
        this.passThrough = passThrough;
        // finish() より前に発生したエラーも保持する。
        this.file.on('error', err => {
            this.failure ??= err;
        });
        this.passThrough.on('error', err => {
            this.failure ??= err;
        });
        this.passThrough.pipe(this.file);
    }

    public write(data: Buffer): boolean {
        // destroy(error) exposes the original cause before it emits 'error'. A TS packet
        // arriving in that interval must not replace a disk error with a generic close.
        const cause = this.failure ?? this.file.errored ?? this.passThrough.errored;
        if (cause instanceof Error) throw cause;
        if (this.file.destroyed || this.passThrough.destroyed || this.passThrough.writableEnded) {
            throw new Error('RecordingSinkClosed');
        }
        if (data.length === 0) return true;
        const accepted = this.passThrough.write(data);
        this.bytesWritten += data.length;
        return accepted && !this.file.writableNeedDrain;
    }

    public isBackpressured(): boolean {
        return this.passThrough.writableNeedDrain || this.file.writableNeedDrain;
    }

    public addDrainListener(listener: () => void): void {
        this.passThrough.on('drain', listener);
        this.file.on('drain', listener);
    }

    public removeDrainListener(listener: () => void): void {
        this.passThrough.removeListener('drain', listener);
        this.file.removeListener('drain', listener);
    }

    /** 受け付けたTSの位置。物理的な永続化の保証ではない。 */
    public getBytesWritten(): number {
        return this.bytesWritten;
    }

    /** 障害時の未確定バッファは再送しない。実closeが確認できた場合だけ次の保存先を開く。 */
    public async abortAndWaitClose(timeoutMs = 10000): Promise<void> {
        this.passThrough.unpipe();
        this.passThrough.destroy();
        if (this.file.closed) return;
        await new Promise<void>((resolve, reject) => {
            const close = (): void => {
                clearTimeout(timer);
                resolve();
            };
            const timer = setTimeout(() => {
                this.file.removeListener('close', close);
                reject(new Error('RecordingSinkCloseUnconfirmed'));
            }, timeoutMs);
            this.file.once('close', close);
            this.file.destroy();
        });
    }

    public async waitForClose(timeoutMs = 10000): Promise<void> {
        if (this.file.closed) {
            if (this.failure !== null) throw this.failure;
            return;
        }
        await new Promise<void>((resolve, reject) => {
            const close = (): void => {
                clearTimeout(timer);
                if (this.failure !== null) reject(this.failure);
                else resolve();
            };
            const timer = setTimeout(() => {
                this.file.removeListener('close', close);
                reject(new Error('RecordingSinkCloseUnconfirmed'));
            }, timeoutMs);
            this.file.once('close', close);
        });
    }

    /**
     * 既に発生したエラー・finish前のcloseも失敗として扱う。
     * strict でなければ、時間内に終わらないだけでは失敗にせず、書込みは続けさせる。
     */
    public async finish(timeoutMs: number = 10_000, strict: boolean = true): Promise<void> {
        if (this.finished !== null) return this.finished;
        this.finished = new Promise<void>((resolve, reject) => {
            if (this.failure !== null) {
                reject(this.failure);
                return;
            }
            // fs.WriteStreamはfinish後のflush/closeでも失敗する。モック等の一般Writableはfinish契約を維持。
            const requireClose = this.file instanceof fs.WriteStream;
            if (this.file.writableFinished && (!requireClose || this.file.closed)) {
                resolve();
                return;
            }
            if (!this.file.writableFinished && (this.file.closed || this.file.destroyed)) {
                reject(new Error('RecordingSinkPrematureClose'));
                return;
            }
            const cleanup = (): void => {
                clearTimeout(timeout);
                this.file.removeListener('finish', onFinish);
                this.file.removeListener('error', onError);
                this.file.removeListener('close', onClose);
                this.passThrough.removeListener('error', onError);
            };
            const onError = (err: Error): void => {
                this.failure ??= err;
                cleanup();
                reject(err);
            };
            const succeed = (): void => {
                cleanup();
                if (this.failure === null) resolve();
                else reject(this.failure);
            };
            const onFinish = (): void => {
                if (!requireClose || this.file.closed) succeed();
            };
            const onClose = (): void => {
                if (this.file.writableFinished) succeed();
                else onError(this.failure ?? new Error('RecordingSinkPrematureClose'));
            };
            const timeout = setTimeout(() => {
                if (!strict) {
                    succeed();
                    return;
                }
                onError(new Error('RecordingSinkFinishTimeout'));
                this.passThrough.unpipe(this.file);
                this.passThrough.destroy();
                this.file.destroy();
            }, timeoutMs);
            this.file.once('finish', onFinish);
            this.file.once('error', onError);
            this.file.once('close', onClose);
            this.passThrough.once('error', onError);
            if (!this.passThrough.writableEnded) this.passThrough.end();
        });
        return this.finished;
    }
}
