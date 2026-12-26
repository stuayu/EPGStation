import * as fs from 'node:fs';

interface LockDatabase {
    pragma(sql: string): unknown;
    exec(sql: string): unknown;
    close(): void;
}

/** Hold a SQLite write reservation on a dedicated local lock database for the
 * Operator lifetime. The OS releases the lock after process exit, including
 * forced termination. This covers cooperating Operators sharing this data
 * directory, not arbitrary other writers or distinct data directories. */
export class OperatorLock {
    private readonly db: LockDatabase;
    private closed = false;

    public constructor(file: string) {
        // Create without truncation, using a private mode. Never unlink or
        // replace the lock file: another Operator may already hold its inode.
        try {
            fs.closeSync(fs.openSync(file, 'wx', 0o600));
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        }
        const identity = fs.lstatSync(file);
        if (!identity.isFile() || identity.isSymbolicLink() || identity.nlink !== 1)
            throw new Error('OperatorLockNotRegular');
        // On POSIX the lock file must belong to the post-setuid Operator user.
        if (process.platform !== 'win32' && (identity.uid !== process.geteuid?.() || (identity.mode & 0o077) !== 0))
            throw new Error('OperatorLockNotPrivate');

        const Database = require('better-sqlite3') as new (name: string, options: object) => LockDatabase;
        this.db = new Database(file, { timeout: 250, fileMustExist: true });
        try {
            const mode = this.db.pragma('journal_mode = DELETE') as { journal_mode: string }[];
            if (mode.length !== 1 || mode[0].journal_mode.toLowerCase() !== 'delete')
                throw new Error('OperatorLockJournalMode');
            this.db.exec('BEGIN IMMEDIATE');
            const current = fs.lstatSync(file);
            if (
                !current.isFile() ||
                current.dev !== identity.dev ||
                current.ino !== identity.ino ||
                current.nlink !== 1
            )
                throw new Error('OperatorLockReplaced');
        } catch (err) {
            this.db.close();
            throw err;
        }
    }
    public close(): void {
        if (this.closed) return;
        this.db.close();
        this.closed = true;
    }
}

let lifetimeLock: OperatorLock | undefined;
/** Retain strongly for the process lifetime; do not release during asynchronous shutdown. */
export function acquireOperatorLock(file: string): void {
    if (lifetimeLock !== undefined) throw new Error('OperatorLockAlreadyAcquired');
    lifetimeLock = new OperatorLock(file);
}

const isContention = (err: unknown): boolean => (err as { code?: string }).code?.startsWith('SQLITE_BUSY') === true;

/**
 * 起動時のロック取得。別の Operator が実際に保持している場合だけ起動を止める
 * (二重に録画・削除しないため)。再起動の入れ替わりに備えて少し待つ。
 * ロックの仕組み自体が使えない場合は、警告して従来どおりロック無しで起動する。
 */
export async function acquireOperatorLockOrContinue(
    file: string,
    warn: (message: string) => void,
    waitMs = 15000,
): Promise<void> {
    const deadline = Date.now() + waitMs;
    for (;;) {
        try {
            acquireOperatorLock(file);
            return;
        } catch (err) {
            if (!isContention(err)) {
                warn(`operator lock unavailable; continue without it: ${String(err)}`);
                return;
            }
            if (Date.now() >= deadline) throw err;
            await new Promise(resolve => setTimeout(resolve, 500));
        }
    }
}
