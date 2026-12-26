import { inject, injectable } from 'inversify';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import ILogger from '../../ILogger';
import ILoggerModel from '../../ILoggerModel';
import IEncodeQueueStoreModel, { StoredEncodeQueue } from './IEncodeQueueStoreModel';

const sha = (v: string | Buffer): string => createHash('sha256').update(v).digest('hex');
const fail = (): never => {
    throw new Error('EncodeLedgerNeedsReview');
};
const regular = (file: string): fs.Stats | null => {
    try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.nlink !== 1) return fail();
        return stat;
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
    }
};
interface Row {
    ids?: string;
    payloadHash?: string;
    name?: string;
    id: string;
    legacy: string;
    revision: number;
    data: string;
    digest: string;
}
interface Db {
    pragma(sql: string, options?: object): unknown;
    exec(sql: string): unknown;
    prepare(sql: string): { get(...p: unknown[]): Row; run(...p: unknown[]): { changes: number } };
    close(): void;
}
function syncDir(file: string): void {
    // SQLite performs its own native commit and directory flush. For the initial
    // marker Windows directory fsync isn't provided by Node; a lost half is held.
    if (process.platform === 'win32') return;
    const fd = fs.openSync(path.dirname(file), 'r');
    try {
        fs.fsyncSync(fd);
    } finally {
        fs.closeSync(fd);
    }
}

// Local disk only. No stale lock cleanup, no lease/PID/time-based replay.
// A CAS transaction prevents two Service generations claiming the same pending
// snapshot. A stale writer cannot replace a more recent successful claim.
@injectable()
export default class EncodeQueueStoreModel implements IEncodeQueueStoreModel {
    private filePath = path.join(__dirname, '..', '..', '..', '..', 'data', 'encodeQueue.json');
    private generation?: string;
    private receiptsEnabled = false;
    public armed(): boolean {
        return this.receiptsEnabled;
    }
    public identity(): string | null {
        return this.generation ?? null;
    }
    private fallbackMode?: boolean;
    /**
     * better-sqlite3 が使えない環境では台帳を使わず、別ファイルに保存してエンコードを続ける。
     * 台帳と旧形式のファイルには触れないので、復旧後は台帳がそのまま使える。
     */
    private useFallback(): boolean {
        if (this.fallbackMode === undefined) {
            try {
                const Database = require('better-sqlite3') as new (file: string) => { close(): void };
                new Database(':memory:').close();
                this.fallbackMode = false;
            } catch (err) {
                this.fallbackMode = true;
                this.log?.encode.warn(`encode queue ledger unavailable; use fallback file: ${String(err)}`);
            }
        }
        return this.fallbackMode;
    }
    private get fallbackFile(): string {
        return this.filePath.replace(/\.json$/, '.fallback.json');
    }
    private previous?: string;
    private revision?: number;
    private legacy?: string;
    private readonly log?: ILogger;
    constructor(@inject('ILoggerModel') logger: ILoggerModel) {
        this.log = logger?.getLogger?.();
    }
    private get file(): string {
        return this.filePath + '.v2.sqlite';
    }
    private get marker(): string {
        return this.file + '.identity';
    }
    private db(): Db {
        const Database = require('better-sqlite3') as new (file: string, options: object) => Db;
        const db = new Database(this.file, { fileMustExist: true, timeout: 50 });
        try {
            if (String(db.pragma('journal_mode', { simple: true })).toLowerCase() !== 'delete') return fail();
            db.pragma('synchronous = EXTRA');
            if (Number(db.pragma('synchronous', { simple: true })) !== 3) return fail();
            if (process.platform === 'darwin') db.pragma('fullfsync = ON');
            return db;
        } catch (err) {
            db.close();
            throw err;
        }
    }
    private legacyFile(): { original: string; idCnt: number } {
        const st = regular(this.filePath);
        if (!st) return { original: 'absent', idCnt: 1 };
        if (st.size > 64 * 1024 * 1024) return fail();
        const bytes = fs.readFileSync(this.filePath);
        const old = JSON.parse(bytes.toString('utf8'));
        if (
            old?.format !== undefined ||
            !Number.isSafeInteger(old?.idCnt) ||
            old.idCnt <= 0 ||
            old.idCnt >= Number.MAX_SAFE_INTEGER ||
            !Array.isArray(old.items) ||
            old.items.length !== 0
        )
            throw new Error('EncodeLegacyQueueNeedsReview');
        return { original: sha(bytes), idCnt: old.idCnt };
    }
    private initialize(original: string, idCnt: number): void {
        const id = randomUUID();
        // Exclusive creation. An interrupted initializer may leave a partial
        // pair; that pair must never get silently initialized again.
        fs.closeSync(fs.openSync(this.file, 'wx', 0o600));
        const db = this.db();
        try {
            const data = JSON.stringify({ format: 2, idCnt, items: [], claims: {} });
            db.exec('BEGIN IMMEDIATE');
            db.exec(
                'CREATE TABLE ledger(singleton INTEGER PRIMARY KEY CHECK(singleton=1),id TEXT NOT NULL,legacy TEXT NOT NULL,revision INTEGER NOT NULL,data TEXT NOT NULL,digest TEXT NOT NULL)',
            );
            db.prepare('INSERT INTO ledger VALUES(1,?,?,0,?,?)').run(id, original, data, sha(data));
            db.exec('COMMIT');
        } finally {
            db.close();
        }
        const fd = fs.openSync(this.marker, 'wx', 0o600);
        try {
            fs.writeFileSync(fd, id);
            fs.fsyncSync(fd);
        } finally {
            fs.closeSync(fd);
        }
        syncDir(this.marker);
    }
    private readMarker(): string {
        if (!regular(this.file) || !regular(this.marker)) return fail();
        const id = fs.readFileSync(this.marker, 'utf8');
        if (!/^[0-9a-f-]{36}$/.test(id)) return fail();
        return id;
    }
    public async load(): Promise<StoredEncodeQueue | null> {
        if (this.useFallback()) {
            if (!regular(this.fallbackFile)) return null;
            return JSON.parse(fs.readFileSync(this.fallbackFile, 'utf8')) as StoredEncodeQueue;
        }
        const old = this.legacyFile();
        const hasDb = !!regular(this.file),
            hasMarker = !!regular(this.marker);
        if (hasDb !== hasMarker) return fail();
        if (!hasDb) this.initialize(old.original, old.idCnt);
        const id = this.readMarker();
        const db = this.db();
        try {
            if (db.pragma('quick_check(1)', { simple: true }) !== 'ok') return fail();
            const row = db.prepare('SELECT * FROM ledger WHERE singleton=1').get();
            if (
                !row ||
                row.id !== id ||
                row.legacy !== old.original ||
                !Number.isSafeInteger(row.revision) ||
                row.revision < 0 ||
                sha(row.data) !== row.digest
            )
                return fail();
            const value = JSON.parse(row.data);
            const hasReceipts = !!db
                .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='auto_encode_receipt_v1'")
                .get();
            if (
                (value.receiptVersion === 1) !== hasReceipts ||
                (value.receiptVersion !== undefined && value.receiptVersion !== 1)
            )
                return fail();
            this.receiptsEnabled = hasReceipts;
            this.generation = id;
            this.revision = row.revision;
            this.legacy = old.original;
            this.previous = row.digest;
            return value;
        } finally {
            db.close();
        }
    }
    public lookup(delivery: string, digest: string): { ids: number[]; active: boolean } | null {
        if (this.readMarker() !== this.generation || this.legacyFile().original !== this.legacy) return fail();
        const db = this.db();
        try {
            db.exec('BEGIN');
            const base = db.prepare('SELECT * FROM ledger WHERE singleton=1').get();
            if (!base || base.id !== this.generation || base.legacy !== this.legacy || sha(base.data) !== base.digest)
                return fail();
            const queue = JSON.parse(base.data);
            const exists = !!db
                .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='auto_encode_receipt_v1'")
                .get();
            if (exists !== (queue.receiptVersion === 1)) return fail();
            if (!exists) return null;
            const row = db.prepare('SELECT ids,payloadHash FROM auto_encode_receipt_v1 WHERE delivery=?').get(delivery);
            if (!row) return null;
            if (row.payloadHash !== digest || !row.ids) return fail();
            const ids = JSON.parse(row.ids) as number[];
            if (
                !Array.isArray(ids) ||
                ids.length < 1 ||
                ids.length > 3 ||
                ids.some(i => !Number.isSafeInteger(i) || i <= 0)
            )
                return fail();
            return {
                ids,
                active:
                    queue.items.some((item: { encodeId: number }) => ids.includes(item.encodeId)) ||
                    ids.some(id => Object.hasOwn(queue.claims, id)),
            };
        } finally {
            db.close();
        }
    }
    public async save(
        queue: StoredEncodeQueue,
        receipt?: { delivery: string; digest: string; ids: number[] },
        arm = false,
    ): Promise<void> {
        if (this.useFallback()) {
            const temporary = this.fallbackFile + '.tmp';
            fs.writeFileSync(temporary, JSON.stringify(queue), { mode: 0o600 });
            fs.renameSync(temporary, this.fallbackFile);
            return;
        }
        if (
            this.readMarker() !== this.generation ||
            this.legacyFile().original !== this.legacy ||
            this.revision === undefined ||
            this.revision >= Number.MAX_SAFE_INTEGER
        )
            return fail();
        const data = JSON.stringify(this.receiptsEnabled || receipt || arm ? { ...queue, receiptVersion: 1 } : queue);
        if (Buffer.byteLength(data) > 32 * 1024 * 1024) return fail();
        const digest = sha(data);
        const db = this.db();
        try {
            db.exec('BEGIN IMMEDIATE');
            if (!this.receiptsEnabled && (receipt || arm))
                db.exec(`CREATE TABLE auto_encode_receipt_v1(delivery TEXT PRIMARY KEY,payloadHash TEXT NOT NULL,ids TEXT NOT NULL);
                    CREATE TRIGGER auto_encode_receipt_no_update BEFORE UPDATE ON auto_encode_receipt_v1 BEGIN SELECT RAISE(ABORT,'ImmutableAutoEncodeReceipt'); END;
                    CREATE TRIGGER auto_encode_receipt_no_delete BEFORE DELETE ON auto_encode_receipt_v1 BEGIN SELECT RAISE(ABORT,'ImmutableAutoEncodeReceipt'); END`);
            if (receipt) {
                db.prepare('INSERT INTO auto_encode_receipt_v1 VALUES(?,?,?)').run(
                    receipt.delivery,
                    receipt.digest,
                    JSON.stringify(receipt.ids),
                );
            }
            const result = db
                .prepare(
                    'UPDATE ledger SET revision=revision+1,data=?,digest=? WHERE singleton=1 AND id=? AND legacy=? AND revision=? AND digest=?',
                )
                .run(data, digest, this.generation, this.legacy, this.revision, this.previous);
            if (result.changes !== 1) throw new Error('EncodeLedgerStaleGeneration');
            db.exec('COMMIT');
            this.revision++;
            this.previous = digest;
            this.receiptsEnabled = this.receiptsEnabled || !!receipt || arm;
        } finally {
            db.close();
        }
    }
}
