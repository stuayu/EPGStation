import type { DataSource } from 'typeorm';
import { bindSql, changedRows, isNotStopped } from './DownloadShareSql';

export type ShareAdmission = 'granted' | 'retry' | 'full' | 'unavailable';
export function downloadShareDbClock(driver: string): string {
    if (driver === 'better-sqlite3') return "CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)";
    if (driver === 'mysql') return 'FLOOR(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000)';
    // CURRENT_TIMESTAMP はトランザクションの開始時刻で止まるので、文の実行時刻を使う
    if (driver === 'postgres') return 'FLOOR(EXTRACT(EPOCH FROM statement_timestamp())*1000)::bigint';
    throw new Error('DownloadShareDatabaseClockUnsupported');
}

const occupancyQuery = 'SELECT COALESCE(SUM(activeSlotCount),0) AS n FROM download_share WHERE activeSlotCount>0';
const count = (r: { n: number | string } | undefined): number => {
    const n = r?.n;
    if (
        !(typeof n === 'number' || (typeof n === 'string' && /^\d+$/u.test(n))) ||
        !Number.isSafeInteger(Number(n)) ||
        Number(n) < 0
    )
        throw new Error('InvalidDownloadShareOccupancy');
    return Number(n);
};
export async function sharedOccupancy(ds: DataSource): Promise<number> {
    return count((await ds.query(occupancyQuery))[0]);
}

/** The same locked singleton orders every GET admission and emergency stop. Concurrent owner
 * settlements only decrease occupancy. Active, revoked-but-unsettled and legacy sessions all
 * count. The generated indexed value tracks *all* CAS/settlement writers; no second ledger
 * can be orphaned by a crash. Never wait for HTTP, locks on remote files or probes in here. */
export async function compareAndAdmit(
    ds: DataSource,
    id: string,
    revision: number,
    stateJson: string,
    previous: number,
    maximum: number,
): Promise<ShareAdmission> {
    if (
        !Number.isSafeInteger(maximum) ||
        maximum < 1 ||
        maximum > 64 ||
        !Number.isSafeInteger(previous) ||
        previous < 0 ||
        previous >= 32 ||
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        revision >= Number.MAX_SAFE_INTEGER ||
        !/^[a-f0-9-]{36}$/u.test(id)
    )
        throw new Error('InvalidDownloadShareAdmission');
    const controlSql = 'SELECT stopped FROM download_share_control WHERE id=1';
    const shareSql =
        'SELECT revision,revokedAt AS "revokedAt",activeSlotCount AS "activeSlotCount" FROM download_share WHERE id=?';
    const updateSql =
        'UPDATE download_share SET revision=revision+1,stateJson=? WHERE id=? AND revision=? AND revokedAt IS NULL';
    type Slot = { revision: string | number; revokedAt: string | number | null; activeSlotCount: number };
    const check = (row: Slot | undefined): ShareAdmission => {
        if (!row || row.revokedAt !== null) return 'unavailable';
        if (Number(row.revision) !== revision) return 'retry';
        if (Number(row.activeSlotCount) !== previous) throw new Error('InvalidDownloadShareAdmissionState');
        return 'granted';
    };
    if (ds.options.type === 'better-sqlite3') {
        const db = (
            ds.driver as unknown as {
                databaseConnection: {
                    inTransaction: boolean;
                    prepare(sql: string): { get(...v: unknown[]): unknown; run(...v: unknown[]): { changes: number } };
                    transaction(f: () => ShareAdmission): { immediate(): ShareAdmission };
                };
            }
        ).databaseConnection;
        if (db.inTransaction) throw new Error('DownloadShareAdmissionBusy');
        return db
            .transaction(() => {
                const control = db.prepare(controlSql).get() as { stopped: number } | undefined;
                if (control?.stopped !== 0) return 'unavailable';
                const gate = check(db.prepare(shareSql).get(id) as Slot | undefined);
                if (gate !== 'granted') return gate;
                if (count(db.prepare(occupancyQuery).get() as { n: number }) >= maximum) return 'full';
                if (
                    db.prepare(updateSql).run(stateJson, id, revision).changes !== 1 ||
                    Number((db.prepare(shareSql).get(id) as Slot).activeSlotCount) !== previous + 1
                )
                    throw new Error('DownloadShareAdmissionUnconfirmed');
                return 'granted';
            })
            .immediate();
    }
    const driver = ds.options.type;
    if (driver !== 'mysql' && driver !== 'postgres') throw new Error('DownloadShareAdmissionUnsupported');
    return ds.transaction('READ COMMITTED', async em => {
        const [control] = await em.query(controlSql + ' FOR UPDATE');
        if (!control || !isNotStopped(control.stopped)) return 'unavailable';
        const share = bindSql(driver, shareSql);
        const gate = check((await em.query(share + ' FOR UPDATE', [id]))[0]);
        if (gate !== 'granted') return gate;
        if (count((await em.query(occupancyQuery))[0]) >= maximum) return 'full';
        if (
            (await changedRows(em, updateSql, [stateJson, id, revision])) !== 1 ||
            Number((await em.query(share, [id]))[0].activeSlotCount) !== previous + 1
        )
            throw new Error('DownloadShareAdmissionUnconfirmed');
        return 'granted';
    });
}
