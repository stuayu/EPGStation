import type { DataSource } from 'typeorm';
import { downloadShareDbClock } from './DownloadShareAdmission';
import { bindSql, changedRows, isNotStopped } from './DownloadShareSql';

export interface PaceSlot {
    granted: boolean;
    delayMs: number;
}
interface ShareRow {
    nextPaceMs: number | string;
    revokedAt: number | string | null;
    expiresAt: number | string;
}
interface ControlRow {
    nextPaceMs: number | string;
    stopped: number | string;
}

// Use the database clock *after* locking both scopes. A waiter observes the committed end but
// never extends the queue. Abandoned grants are charged; no transaction spans an HTTP write.
export async function reservePace(
    ds: DataSource,
    id: string,
    bytes: number,
    global: number,
    link: number,
): Promise<PaceSlot> {
    if (
        !/^[a-f0-9-]{36}$/u.test(id) ||
        !Number.isSafeInteger(bytes) ||
        bytes < 1 ||
        bytes > 1048576 ||
        ![global, link].every(v => Number.isSafeInteger(v) && v >= 0 && v <= 10000) ||
        !(global || link)
    ) {
        throw new Error('InvalidDownloadSharePace');
    }
    const validStamp = (v: unknown): boolean =>
        (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v))) &&
        Number.isSafeInteger(Number(v)) &&
        Number(v) >= 0;
    const decide = (control: ControlRow, share: ShareRow, now: number): PaceSlot => {
        if (
            !Number.isSafeInteger(now) ||
            now <= 0 ||
            !control ||
            !isNotStopped(control.stopped) ||
            !share ||
            share.revokedAt !== null ||
            !validStamp(share.expiresAt) ||
            Number(share.expiresAt) <= now
        )
            throw new Error('DownloadSharePaceUnavailable');
        if ((global && !validStamp(control.nextPaceMs)) || (link && !validStamp(share.nextPaceMs)))
            throw new Error('InvalidDownloadSharePaceState');
        const times = [global ? Number(control.nextPaceMs) : 0, link ? Number(share.nextPaceMs) : 0];
        if (times.some(v => !Number.isSafeInteger(v) || v < 0)) throw new Error('InvalidDownloadSharePaceState');
        const wait = Math.max(...times) - now;
        if (wait > 0) return { granted: false, delayMs: Math.min(wait, 250) };
        return { granted: true, delayMs: Math.max(span(global), span(link)) };
    };
    const span = (rate: number): number => (rate ? Math.ceil(bytes / (rate * 125)) : 0);
    const getControl = 'SELECT stopped,nextPaceMs AS "nextPaceMs" FROM download_share_control WHERE id=1';
    const getShare =
        'SELECT revokedAt AS "revokedAt",expiresAt AS "expiresAt",nextPaceMs AS "nextPaceMs" FROM download_share WHERE id=?';
    const putControl = 'UPDATE download_share_control SET nextPaceMs=? WHERE id=1';
    const putShare = 'UPDATE download_share SET nextPaceMs=? WHERE id=?';
    if (ds.options.type === 'better-sqlite3') {
        const db = (
            ds.driver as unknown as {
                databaseConnection: {
                    inTransaction: boolean;
                    prepare(sql: string): {
                        get(...values: unknown[]): unknown;
                        run(...values: unknown[]): { changes: number };
                    };
                    transaction(fn: () => PaceSlot): { immediate(): PaceSlot };
                };
            }
        ).databaseConnection;
        if (db.inTransaction) throw new Error('DownloadSharePaceBusy');
        return db
            .transaction(() => {
                const { now } = db
                    .prepare("SELECT CAST((julianday('now')-2440587.5)*86400000 AS INTEGER) AS now")
                    .get() as { now: number };
                const slot = decide(
                    db.prepare(getControl).get() as ControlRow,
                    db.prepare(getShare).get(id) as ShareRow,
                    now,
                );
                if (slot.granted) {
                    if (global && db.prepare(putControl).run(now + span(global)).changes !== 1)
                        throw new Error('DownloadSharePaceUnconfirmed');
                    if (link && db.prepare(putShare).run(now + span(link), id).changes !== 1)
                        throw new Error('DownloadSharePaceUnconfirmed');
                }
                return slot;
            })
            .immediate();
    }
    const driver = ds.options.type;
    if (driver !== 'mysql' && driver !== 'postgres') throw new Error('DownloadSharePaceUnsupported');
    return ds.transaction(async em => {
        const [control] = await em.query(getControl + ' FOR UPDATE');
        const [share] = await em.query(bindSql(driver, getShare) + ' FOR UPDATE', [id]);
        const [{ now: stamp }] = await em.query('SELECT ' + downloadShareDbClock(driver) + ' AS now');
        const now = Number(stamp),
            slot = decide(control, share, now);
        if (slot.granted) {
            if (global && (await changedRows(em, putControl, [now + span(global)])) !== 1)
                throw new Error('DownloadSharePaceUnconfirmed');
            if (link && (await changedRows(em, putShare, [now + span(link), id])) !== 1)
                throw new Error('DownloadSharePaceUnconfirmed');
        }
        return slot;
    });
}
