import { createHash } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { downloadShareDbClock } from './DownloadShareAdmission';
import { bindSql } from './DownloadShareSql';

export type ClusterState = 'busy' | 'idle' | 'unknown';
export interface ShareLoadRoster {
    epoch: string;
    member: string;
    members: string[];
}
export interface CheckedRoster extends ShareLoadRoster {
    hash: string;
}
const id = /^[a-z][a-z0-9_-]{0,31}$/u;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
export function checkRoster(
    raw: ShareLoadRoster | undefined,
    rates: { maxTotalMbps: number; maxTotalConcurrent: number; busyTotalMbps?: number },
): CheckedRoster | null {
    if (raw === undefined) return null;
    if (
        !raw ||
        typeof raw.epoch !== 'string' ||
        !uuid.test(raw.epoch) ||
        typeof raw.member !== 'string' ||
        !id.test(raw.member) ||
        !Array.isArray(raw.members) ||
        raw.members.length < 1 ||
        raw.members.length > 64 ||
        !raw.members.every(n => typeof n === 'string' && id.test(n)) ||
        new Set(raw.members).size !== raw.members.length ||
        !raw.members.includes(raw.member) ||
        !Number.isInteger(rates.busyTotalMbps) ||
        !(Number(rates.busyTotalMbps) > 0)
    )
        throw Error('InvalidDownloadShareLoadRoster');
    const members = [...raw.members].sort();
    const fingerprint = JSON.stringify([
        raw.epoch,
        members,
        rates.maxTotalMbps,
        rates.busyTotalMbps,
        rates.maxTotalConcurrent,
    ]);
    return {
        epoch: raw.epoch,
        member: raw.member,
        members,
        hash: createHash('sha256').update(fingerprint).digest('hex'),
    };
}
export async function loadClock(ds: DataSource): Promise<number> {
    const [{ stamp }] = await ds.query('SELECT ' + downloadShareDbClock(ds.options.type) + ' AS stamp');
    const v = Number(stamp);
    if (!Number.isSafeInteger(v) || v <= 0) throw Error('InvalidDownloadShareDBClock');
    return v;
}
// An existing owner is never stolen based on PID/time. A second incarnation under the same
// name permanently poisons that roster generation. Rotate the generation only after confirming
// old Services stopped. No names or credentials are exposed through the public download route.
export async function publishLoad(
    ds: DataSource,
    r: CheckedRoster,
    owner: string,
    state: ClusterState,
    stamp: number,
): Promise<void> {
    if (!uuid.test(owner) || !Number.isSafeInteger(stamp) || stamp <= 0 || !['unknown', 'busy', 'idle'].includes(state))
        throw Error('InvalidDownloadShareLoadReport');
    const values = [r.epoch, r.member, r.hash, owner, state, stamp];
    const sql =
        'INSERT INTO download_share_load_peer (rosterEpoch,memberId,rosterHash,ownerId,loadState,sampledAt) VALUES (?,?,?,?,?,?)';
    if (ds.options.type === 'better-sqlite3') {
        await ds.query(
            sql +
                " ON CONFLICT(rosterEpoch,memberId) DO UPDATE SET loadState=CASE WHEN ownerId=excluded.ownerId AND rosterHash=excluded.rosterHash AND loadState<>'conflict' THEN excluded.loadState ELSE 'conflict' END,sampledAt=excluded.sampledAt",
            values,
        );
        return;
    }
    if (ds.options.type === 'postgres') {
        // PostgreSQL は更新側で既存行の列を表名で指定する必要がある
        const peer = 'download_share_load_peer';
        const same = `${peer}.ownerId=excluded.ownerId AND ${peer}.rosterHash=excluded.rosterHash`;
        const next = `CASE WHEN ${same} AND ${peer}.loadState<>'conflict' THEN excluded.loadState ELSE 'conflict' END`;
        await ds.query(
            bindSql('postgres', sql) +
                ` ON CONFLICT(rosterEpoch,memberId) DO UPDATE SET loadState=${next},sampledAt=excluded.sampledAt`,
            values,
        );
        return;
    }
    if (ds.options.type !== 'mysql') throw Error('DownloadShareClusterUnsupported');
    await ds.query(
        sql +
            " ON DUPLICATE KEY UPDATE loadState=CASE WHEN ownerId=? AND rosterHash=? AND loadState<>'conflict' THEN ? ELSE 'conflict' END,sampledAt=?",
        [...values, owner, r.hash, state, stamp],
    );
}
export async function observeLoad(ds: DataSource, r: CheckedRoster): Promise<ClusterState> {
    // Server time and peer rows come from one statement. No cross-host wall-clock assumptions.
    const rows = await ds.query(
        bindSql(
            ds.options.type,
            'SELECT memberId AS "memberId",rosterHash AS "rosterHash",loadState AS "loadState",sampledAt AS "sampledAt",' +
                downloadShareDbClock(ds.options.type) +
                ' AS "dbNow" FROM download_share_load_peer WHERE rosterEpoch=? LIMIT 65',
        ),
        [r.epoch],
    );
    const expected = new Set(r.members);
    let busy = false,
        unknown = rows.length !== expected.size;
    for (const row of rows) {
        const delta = Number(row.dbNow) - Number(row.sampledAt);
        if (
            !expected.delete(row.memberId) ||
            row.rosterHash !== r.hash ||
            !Number.isSafeInteger(delta) ||
            delta < 0 ||
            delta > 3000
        ) {
            unknown = true;
            continue;
        }
        if (row.loadState === 'busy') busy = true;
        else if (row.loadState !== 'idle') unknown = true;
    }
    // Both unknown and busy apply the same conservative cap. Expose missing/ambiguous evidence as unknown.
    return unknown || expected.size ? 'unknown' : busy ? 'busy' : 'idle';
}
