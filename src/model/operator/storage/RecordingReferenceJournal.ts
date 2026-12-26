import * as fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { ReferenceBootIdentity, validReferenceBootIdentity } from './ReferenceBootIdentity';

type Scope = number | null;
interface JournalRow {
    owner: string;
    token: string;
    scope: Scope;
    host: string | null;
    boot: string | null;
}
export interface ReferenceBootReview {
    eligible: number;
    remaining: number;
    recordedIds: number[];
    all: boolean;
    digest: string;
}
const hashPattern = /^[a-f0-9]{64}$/;
interface Statement {
    all(...args: unknown[]): unknown[];
    run(...args: unknown[]): { changes: number };
}
interface JournalDatabase {
    readonly inTransaction: boolean;
    pragma(sql: string): unknown;
    exec(sql: string): unknown;
    prepare(sql: string): Statement;
    close(): void;
}
export interface ReferenceJournal {
    load(): Scope[];
    grant(owner: string, token: string, scope: Scope): void;
    release(owner: string, token: string): void;
}

/** Separate local SQLite journal, irrespective of the application's DB dialect.
 * A committed grant precedes the IPC acknowledgement. Only its exact owner may
 * remove it after resource closure. All surviving rows become holds on restart. */
export class RecordingReferenceJournal implements ReferenceJournal {
    private readonly db: JournalDatabase;
    private readonly identity: fs.Stats;
    private markerIdentity: fs.Stats | undefined;
    private get markerFile(): string {
        return this.file + '.identity';
    }
    constructor(
        private readonly file: string,
        private readonly bootIdentity?: ReferenceBootIdentity,
    ) {
        if (bootIdentity !== undefined && !validReferenceBootIdentity(bootIdentity))
            throw new Error('RecordingReferenceBootIdentityInvalid');
        let markerExists = false;
        try {
            const stat = fs.lstatSync(this.markerFile);
            if (!stat.isFile() || stat.nlink !== 1) throw new Error('RecordingReferenceMarkerInvalid');
            markerExists = true;
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        }
        let existing = false;
        try {
            const stat = fs.lstatSync(file);
            if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
                throw new Error('RecordingReferenceJournalNotRegular');
            existing = true;
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        }
        if (markerExists && !existing) throw new Error('RecordingReferenceJournalMissing');
        // better-sqlite3 is already a required runtime dependency (also used by TypeORM).
        const Database = require('better-sqlite3') as new (name: string, options: object) => JournalDatabase;
        this.db = new Database(file, { timeout: 1000, fileMustExist: existing });
        try {
            this.db.pragma('journal_mode = DELETE');
            this.db.pragma('synchronous = EXTRA');
            if (process.platform === 'darwin') this.db.pragma('fullfsync = ON');
            if (!existing)
                this.db.exec(`CREATE TABLE IF NOT EXISTS recording_reference_v1 (
                owner TEXT NOT NULL, token TEXT NOT NULL, scope INTEGER,
                host TEXT, boot TEXT,
                PRIMARY KEY (owner, token),
                CHECK (scope IS NULL OR (typeof(scope) = 'integer' AND scope > 0))
            )`);
            // An existing database without this schema is not an empty journal.
            this.db.prepare('SELECT owner, token, scope FROM recording_reference_v1 LIMIT 1').all();
            this.identity = fs.lstatSync(file);
            this.assertIdentity();
            const check = this.db.pragma('quick_check(1)') as { quick_check: string }[];
            if (check.length !== 1 || check[0].quick_check !== 'ok')
                throw new Error('RecordingReferenceJournalCorrupt');
            this.ensurePairIdentity(markerExists);
            this.ensureBootColumns();
        } catch (err) {
            this.db.close();
            throw err;
        }
    }
    /** Pair database and sidecar identities. A missing/replaced half of an
     * initialized pair is unsafe. Both disappearing or restoring a matched
     * old pair is not detectable; trusted persistent storage is required. */
    private ensurePairIdentity(markerExists: boolean): void {
        const table = this.db
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='recording_reference_meta'")
            .all();
        const uuidPattern = /^[a-f0-9-]{36}$/;
        if ((table.length === 1) !== markerExists) throw new Error('RecordingReferenceIdentityPairMissing');
        if (!markerExists) {
            const id = randomUUID();
            this.db.exec('BEGIN IMMEDIATE');
            try {
                this.db.exec('CREATE TABLE recording_reference_meta (id TEXT NOT NULL PRIMARY KEY)');
                this.db.prepare('INSERT INTO recording_reference_meta (id) VALUES (?)').run(id);
                this.db.exec('COMMIT');
            } catch (err) {
                if (this.db.inTransaction) this.db.exec('ROLLBACK');
                throw err;
            }
            // Do not acknowledge grants before the marker itself is durable.
            const fd = fs.openSync(this.markerFile, 'wx', 0o600);
            try {
                fs.writeFileSync(fd, id + '\n', 'utf8');
                fs.fsyncSync(fd);
            } finally {
                fs.closeSync(fd);
            }
            if (process.platform !== 'win32') {
                const dir = fs.openSync(dirname(this.markerFile), 'r');
                try {
                    fs.fsyncSync(dir);
                } finally {
                    fs.closeSync(dir);
                }
            }
        }
        const rows = this.db.prepare('SELECT id FROM recording_reference_meta LIMIT 2').all() as { id: unknown }[];
        const before = fs.lstatSync(this.markerFile);
        if (
            !before.isFile() ||
            before.nlink !== 1 ||
            before.size !== 37 ||
            rows.length !== 1 ||
            typeof rows[0].id !== 'string' ||
            !uuidPattern.test(rows[0].id) ||
            fs.readFileSync(this.markerFile, 'utf8') !== rows[0].id + '\n'
        )
            throw new Error('RecordingReferenceMarkerMismatch');
        this.markerIdentity = before;
        this.assertIdentity();
    }
    /** Add nullable columns transactionally; never infer a legacy row's boot. */
    private ensureBootColumns(): void {
        const columns = this.db.pragma('table_info(recording_reference_v1)') as { name: string }[];
        const host = columns.some(column => column.name === 'host');
        const boot = columns.some(column => column.name === 'boot');
        if (host !== boot) throw new Error('RecordingReferenceJournalInvalidBootSchema');
        if (!host) {
            this.db.exec('BEGIN IMMEDIATE');
            try {
                this.db.exec('ALTER TABLE recording_reference_v1 ADD COLUMN host TEXT');
                this.db.exec('ALTER TABLE recording_reference_v1 ADD COLUMN boot TEXT');
                this.db.exec('COMMIT');
            } catch (err) {
                if (this.db.inTransaction) this.db.exec('ROLLBACK');
                throw err;
            }
        }
        this.db.prepare('SELECT host, boot FROM recording_reference_v1 LIMIT 1').all();
        this.assertIdentity();
    }
    private assertIdentity(): void {
        const stat = fs.lstatSync(this.file);
        if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== this.identity.dev || stat.ino !== this.identity.ino)
            throw new Error('RecordingReferenceJournalReplaced');
        if (this.markerIdentity !== undefined) {
            const marker = fs.lstatSync(this.markerFile);
            const before = this.markerIdentity;
            if (
                !marker.isFile() ||
                marker.nlink !== 1 ||
                marker.dev !== before.dev ||
                marker.ino !== before.ino ||
                marker.size !== before.size ||
                marker.mtimeMs !== before.mtimeMs ||
                marker.ctimeMs !== before.ctimeMs
            )
                throw new Error('RecordingReferenceMarkerReplaced');
        }
    }
    public load(): Scope[] {
        this.assertIdentity();
        const rows = this.db.prepare('SELECT DISTINCT scope FROM recording_reference_v1 LIMIT 4097').all() as {
            scope: unknown;
        }[];
        const scopes: Scope[] = [];
        for (const row of rows) {
            if (
                row.scope !== null &&
                (typeof row.scope !== 'number' || !Number.isSafeInteger(row.scope) || row.scope <= 0)
            )
                throw new Error('RecordingReferenceJournalInvalidScope');
            scopes.push(row.scope);
        }
        return scopes.length > 4096 ? [null] : scopes;
    }
    public grant(owner: string, token: string, scope: Scope): void {
        this.assertIdentity();
        const result = this.db
            .prepare(
                `INSERT INTO recording_reference_v1 (owner, token, scope, host, boot)
            SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM recording_reference_v1) < 16384`,
            )
            .run(owner, token, scope, this.bootIdentity?.host ?? null, this.bootIdentity?.boot ?? null);
        if (result.changes !== 1) throw new Error('RecordingReferenceJournalFull');
        this.assertIdentity();
    }
    public release(owner: string, token: string): void {
        this.assertIdentity();
        const result = this.db
            .prepare('DELETE FROM recording_reference_v1 WHERE owner = ? AND token = ?')
            .run(owner, token);
        if (result.changes !== 1) throw new Error('RecordingReferenceJournalGrantMissing');
        this.assertIdentity();
    }
    /** identity が undefined なら全行が対象 (停止を人が確認する強制解除)。 */
    private bootReview(identity?: ReferenceBootIdentity): { summary: ReferenceBootReview; rows: JournalRow[] } {
        if (identity !== undefined && !validReferenceBootIdentity(identity))
            throw new Error('RecordingReferenceBootIdentityInvalid');
        this.assertIdentity();
        const rows = this.db
            .prepare(
                'SELECT owner, token, scope, host, boot FROM recording_reference_v1 ' +
                    'ORDER BY owner COLLATE BINARY, token COLLATE BINARY LIMIT 16385',
            )
            .all() as JournalRow[];
        if (
            rows.length > 16384 ||
            rows.some(
                row =>
                    typeof row.owner !== 'string' ||
                    typeof row.token !== 'string' ||
                    row.owner.length === 0 ||
                    row.token.length === 0 ||
                    row.owner.length > 256 ||
                    row.token.length > 256 ||
                    (row.scope !== null && (!Number.isSafeInteger(row.scope) || row.scope <= 0)) ||
                    (row.host !== null && (typeof row.host !== 'string' || !hashPattern.test(row.host))) ||
                    (row.boot !== null && (typeof row.boot !== 'string' || !hashPattern.test(row.boot))) ||
                    (row.host === null) !== (row.boot === null),
            )
        )
            throw new Error('RecordingReferenceJournalInvalidRows');
        const eligible = rows.filter(
            row =>
                identity === undefined ||
                (row.host === identity.host && row.boot !== null && row.boot !== identity.boot),
        );
        const digest = createHash('sha256')
            .update(
                JSON.stringify([
                    'reference-boot-review-v1',
                    identity?.host ?? 'forced',
                    identity?.boot ?? 'forced',
                    rows,
                ]),
            )
            .digest('hex');
        const ids = [...new Set(eligible.map(row => row.scope).filter((scope): scope is number => scope !== null))];
        this.assertIdentity();
        return {
            summary: {
                eligible: eligible.length,
                remaining: rows.length - eligible.length,
                all: eligible.some(row => row.scope === null),
                recordedIds: ids.sort((a, b) => a - b),
                digest,
            },
            rows: eligible,
        };
    }
    /** Offline maintenance only: caller must hold the same process startup lock. */
    public reviewOlderBoot(identity: ReferenceBootIdentity): ReferenceBootReview {
        if (identity === undefined) throw new Error('RecordingReferenceBootIdentityInvalid');
        return this.bootReview(identity).summary;
    }
    public reviewAll(): ReferenceBootReview {
        return this.bootReview().summary;
    }
    /** Offline explicit release; compare exact whole-journal snapshot and remove
     * only matching known same-host older-boot records atomically. */
    public resolveOlderBoot(identity: ReferenceBootIdentity, digest: string): number {
        if (identity === undefined) throw new Error('RecordingReferenceBootIdentityInvalid');
        return this.resolve(digest, identity);
    }
    /** Offline forced release of every reviewed row, for platforms without boot identity. */
    public resolveAll(digest: string): number {
        return this.resolve(digest);
    }
    private resolve(digest: string, identity?: ReferenceBootIdentity): number {
        if (!hashPattern.test(digest)) throw new Error('RecordingReferenceReviewInvalidDigest');
        this.assertIdentity();
        this.db.exec('BEGIN IMMEDIATE');
        let count: number;
        try {
            const reviewed = this.bootReview(identity);
            if (reviewed.summary.digest !== digest || reviewed.rows.length === 0)
                throw new Error('RecordingReferenceReviewChanged');
            const remove = this.db.prepare(
                'DELETE FROM recording_reference_v1 ' +
                    'WHERE owner = ? AND token = ? AND scope IS ? AND host IS ? AND boot IS ?',
            );
            for (const row of reviewed.rows) {
                const result = remove.run(row.owner, row.token, row.scope, row.host, row.boot);
                if (result.changes !== 1) throw new Error('RecordingReferenceReviewChanged');
            }
            count = reviewed.rows.length;
            this.assertIdentity();
            this.db.exec('COMMIT');
        } catch (err) {
            if (this.db.inTransaction) this.db.exec('ROLLBACK');
            throw err;
        }
        return count;
    }
    public close(): void {
        this.db.close();
    }
}
