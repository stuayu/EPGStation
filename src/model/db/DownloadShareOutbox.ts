import type { DataSource } from 'typeorm';
import { changedRows } from './DownloadShareSql';
import { createNotificationEvent } from '../notification/NotificationRequest';
import {
    encodeShareNotice,
    notifiableReason,
    ShareNoticePlan,
    shareEventType,
} from '../notification/DownloadShareNotice';
import type { RevocationReason } from '../../util/DownloadSharePolicy';

/** Existing notification_queue is the transactional outbox. Only the winning revocation may
 * insert target intents. This transaction performs no HTTP, config loading, secret lookup or sleeps. */
export async function revokeAndQueue(
    ds: DataSource,
    id: string,
    revision: number,
    stateJson: string,
    recordedId: number,
    now: number,
    reason: RevocationReason,
    plan: ShareNoticePlan,
): Promise<boolean> {
    if (
        !Number.isSafeInteger(now) ||
        now < 0 ||
        !Number.isSafeInteger(recordedId) ||
        recordedId < 1 ||
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        revision >= Number.MAX_SAFE_INTEGER ||
        !notifiableReason(reason) ||
        !Array.isArray(plan.targets) ||
        !plan.targets.length ||
        plan.targets.length > 64 ||
        new Set(plan.targets.map(t => t.name)).size !== plan.targets.length ||
        plan.targets.some(
            t => typeof t.name !== 'string' || !t.name || t.name.length > 191 || !/^[a-f0-9]{64}$/u.test(t.fingerprint),
        )
    )
        throw Error('InvalidDownloadShareNotificationPlan');
    const event = createNotificationEvent(shareEventType, { shareId: id, recordedId, reason }, now);
    const rev =
        'UPDATE download_share SET stateJson=?,revision=revision+1,revokedAt=?,revokedReason=? WHERE id=? AND recordedId=? AND revision=? AND revokedAt IS NULL';
    const args = [stateJson, now, reason, id, recordedId, revision];
    const ins =
        "INSERT INTO notification_queue(targetName,eventType,payload,status,attempts,nextAttemptAt,createdAt,updatedAt) VALUES (?,?,?,'pending-share-v1',0,?,?,?)";
    const rows = plan.targets.map(t => [t.name, shareEventType, encodeShareNotice(event, t), now, now, now]);
    if (ds.options.type === 'better-sqlite3') {
        const db = (
            ds.driver as unknown as {
                databaseConnection: {
                    inTransaction: boolean;
                    prepare(sql: string): { run(...v: unknown[]): { changes: number } };
                    transaction(f: () => boolean): { immediate(): boolean };
                };
            }
        ).databaseConnection;
        if (db.inTransaction) throw Error('DownloadShareOutboxBusy');
        return db
            .transaction(() => {
                if (db.prepare(rev).run(...args).changes !== 1) return false;
                const insert = db.prepare(ins);
                for (const row of rows)
                    if (insert.run(...row).changes !== 1) throw Error('DownloadShareNotificationIntentUnconfirmed');
                return true;
            })
            .immediate();
    }
    if (ds.options.type !== 'mysql' && ds.options.type !== 'postgres') throw Error('DownloadShareOutboxUnsupported');
    return ds.transaction(async em => {
        if ((await changedRows(em, rev, args)) !== 1) return false;
        for (const row of rows)
            if ((await changedRows(em, ins, row)) !== 1) throw Error('DownloadShareNotificationIntentUnconfirmed');
        return true;
    });
}
