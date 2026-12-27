import { inject, injectable } from 'inversify';
import { IsNull } from 'typeorm';
import DownloadShare from '../../db/entities/DownloadShare';
import DownloadShareControl from '../../db/entities/DownloadShareControl';
import { RevocationReason } from '../../util/DownloadSharePolicy';
import DownloadShareAudit from '../../db/entities/DownloadShareAudit';
import IDBOperator from './IDBOperator';
import IDownloadShareDB, { NewDownloadShare } from './IDownloadShareDB';
import { DOWNLOAD_SHARE_TRIGGERS, ensureTriggers } from '../../db/MysqlSchema';

import { sharedOccupancy, compareAndAdmit, downloadShareDbClock } from './DownloadShareAdmission';
import { CheckedRoster, ClusterState, loadClock, observeLoad, publishLoad } from './DownloadShareClusterLoad';
import { revokeAndQueue } from './DownloadShareOutbox';
import type { ShareNoticePlan } from '../notification/DownloadShareNotice';
import { reservePace } from './DownloadSharePacing';
import { bindSql } from './DownloadShareSql';

@injectable()
export default class DownloadShareDB implements IDownloadShareDB {
    constructor(@inject('IDBOperator') private readonly op: IDBOperator) {}

    async loadClock() {
        return loadClock(await this.op.getConnection());
    }
    async publishLoad(r: CheckedRoster, owner: string, state: ClusterState, stamp: number) {
        await publishLoad(await this.op.getConnection(), r, owner, state, stamp);
    }
    async observeLoad(r: CheckedRoster) {
        return observeLoad(await this.op.getConnection(), r);
    }

    async revokeAndQueue(
        id: string,
        revision: number,
        stateJson: string,
        recordedId: number,
        now: number,
        reason: RevocationReason,
        plan: ShareNoticePlan,
    ) {
        return revokeAndQueue(await this.op.getConnection(), id, revision, stateJson, recordedId, now, reason, plan);
    }

    async sharedOccupancy() {
        return sharedOccupancy(await this.op.getConnection());
    }

    async compareAndAdmit(id: string, revision: number, stateJson: string, previous: number, maximum: number) {
        return compareAndAdmit(await this.op.getConnection(), id, revision, stateJson, previous, maximum);
    }

    async reservePace(id: string, bytes: number, global: number, link: number) {
        return reservePace(await this.op.getConnection(), id, bytes, global, link);
    }

    private async repo() {
        return (await this.op.getConnection()).getRepository(DownloadShare);
    }

    async create(value: NewDownloadShare): Promise<void> {
        // 停止の確認と監査はトリガーが担う。用意できない DB では発行しない。
        const ds = await this.op.getConnection();
        if (ds.options.type === 'mysql') await ensureTriggers(ds, DOWNLOAD_SHARE_TRIGGERS);
        await (await this.repo()).insert({ ...value, revision: 0, revokedAt: null, revokedReason: null });
    }

    async findId(id: string): Promise<DownloadShare | null> {
        return (await this.repo()).findOneBy({ id });
    }

    async findHash(hash: string): Promise<DownloadShare | null> {
        return (await this.repo()).findOneBy({ tokenHash: hash });
    }

    async list(limit: number, offset: number): Promise<DownloadShare[]> {
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0)
            throw new Error('InvalidDownloadSharePagination');
        return (await this.repo()).find({ order: { createdAt: 'DESC', id: 'ASC' }, take: limit, skip: offset });
    }

    async compareAndSwap(
        id: string,
        revision: number,
        stateJson: string,
        revocation: { at: number; reason: RevocationReason } | null,
    ): Promise<boolean> {
        if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) {
            throw new Error('InvalidDownloadShareRevision');
        }
        if (revocation?.reason === 'expired') {
            // Skew at any one Service cannot irreversibly retire another Service's live transfer.
            const ds = await this.op.getConnection();
            const clock = downloadShareDbClock(ds.options.type);
            const result = await ds
                .getRepository(DownloadShare)
                .createQueryBuilder()
                .update()
                .set({ stateJson, revision: revision + 1, revokedAt: () => clock, revokedReason: 'expired' })
                .where('id = :id AND revision = :revision AND revokedAt IS NULL AND expiresAt <= ' + clock, {
                    id,
                    revision,
                })
                .execute();
            return result.affected === 1;
        }
        const update = {
            stateJson,
            revision: revision + 1,
            ...(revocation === null
                ? {}
                : {
                      revokedAt: revocation.at,
                      revokedReason: revocation.reason,
                  }),
        };
        const result = await (await this.repo()).update({ id, revision, revokedAt: IsNull() }, update);
        return result.affected === 1;
    }

    /** A successful stop/resume includes the control update, link revocations (and their
     * triggers), and the authenticated operator's audit record in one commit. */
    async changeControl(
        action: 'stop' | 'resume',
        actorId: number,
        now: number,
        forceRevoke: boolean,
    ): Promise<number> {
        if (
            (action !== 'stop' && action !== 'resume') ||
            !Number.isSafeInteger(actorId) ||
            actorId < 1 ||
            !Number.isSafeInteger(now) ||
            now < 0
        )
            throw new Error('InvalidDownloadShareControl');
        const ds = await this.op.getConnection();
        if (ds.options.type === 'better-sqlite3') {
            // TypeORM shares one underlying SQLite connection. Do not yield inside the
            // transaction or join an unrelated transaction already active on that connection.
            const db = (
                ds.driver as unknown as {
                    databaseConnection: {
                        inTransaction: boolean;
                        prepare(sql: string): {
                            get(...args: unknown[]): { stopped?: number } | undefined;
                            run(...args: unknown[]): { changes: number };
                        };
                        transaction(fn: () => number): { immediate(): number };
                    };
                }
            ).databaseConnection;
            if (db.inTransaction) throw new Error('DownloadShareControlBusy');
            return db
                .transaction(() => {
                    const row = db.prepare('SELECT stopped FROM download_share_control WHERE id=1').get();
                    if (!row || (row.stopped !== 0 && row.stopped !== 1))
                        throw new Error('DownloadShareControlMissing');
                    const revoke = action === 'stop' || row.stopped === 1 || forceRevoke;
                    const count = revoke
                        ? db
                              .prepare(
                                  "UPDATE download_share SET revokedAt=?, revokedReason='manual', revision=revision+1 WHERE revokedAt IS NULL",
                              )
                              .run(now).changes
                        : 0;
                    db.prepare('UPDATE download_share_control SET stopped=? WHERE id=1').run(action === 'stop' ? 1 : 0);
                    db.prepare('INSERT INTO download_share_audit(occurredAt,event,actorId,bytes) VALUES (?,?,?,0)').run(
                        now,
                        action,
                        actorId,
                    );
                    return count;
                })
                .immediate();
        }
        if (ds.options.type !== 'mysql' && ds.options.type !== 'postgres')
            throw new Error('DownloadShareControlUnsupported');
        return ds.transaction('READ COMMITTED', async em => {
            // The issuance trigger takes this same record lock. Do not use an
            // idempotent UPDATE's affectedRows to decide whether the singleton exists.
            const control = em.getRepository(DownloadShareControl);
            const row = await control.findOne({ where: { id: 1 }, lock: { mode: 'pessimistic_write' } });
            if (!row || typeof row.stopped !== 'boolean') throw new Error('DownloadShareControlMissing');
            let count = 0;
            if (action === 'stop' || row.stopped || forceRevoke) {
                const updated = await em
                    .getRepository(DownloadShare)
                    .update(
                        { revokedAt: IsNull() },
                        { revokedAt: now, revokedReason: 'manual', revision: () => 'revision + 1' },
                    );
                if (updated.affected == null) throw new Error('DownloadShareControlUnconfirmed');
                count = updated.affected;
            }
            await control.update({ id: 1 }, { stopped: action === 'stop' });
            await em.getRepository(DownloadShareAudit).insert({ occurredAt: now, event: action, actorId, bytes: 0 });
            return count;
        });
    }

    async isActive(id: string, now: number): Promise<boolean> {
        if (!Number.isSafeInteger(now) || now < 0) return false;
        const ds = await this.op.getConnection();
        const rows = await ds.query(
            bindSql(
                ds.options.type,
                'SELECT 1 AS live FROM download_share s JOIN download_share_control c ON c.id=1 ' +
                    'WHERE s.id=? AND c.stopped=FALSE AND s.revokedAt IS NULL AND s.expiresAt>? AND s.expiresAt>' +
                    downloadShareDbClock(ds.options.type),
            ),
            [id, now],
        );
        return rows.length === 1;
    }

    async isStopped(): Promise<boolean> {
        const repo = (await this.op.getConnection()).getRepository(DownloadShareControl);
        const row = await repo.findOneBy({ id: 1 });
        return row?.stopped !== false;
    }

    async setStopped(stopped: boolean): Promise<void> {
        const repo = (await this.op.getConnection()).getRepository(DownloadShareControl);
        const result = await repo.update({ id: 1 }, { stopped });
        if (result.affected !== 1) throw new Error('DownloadShareControlMissing');
    }

    /** Only for settling a previously reserved transfer. Never modifies revocation fields. */
    async cleanupState(id: string, revision: number, stateJson: string): Promise<boolean> {
        if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER)
            throw new Error('InvalidDownloadShareRevision');
        const result = await (await this.repo()).update({ id, revision }, { stateJson, revision: revision + 1 });
        return result.affected === 1;
    }

    private async revokeWhere(criteria: { id?: string; recordedId?: number }, now: number): Promise<number> {
        // revokedAt は NULL のときだけ更新。古い CAS は revokedAt 条件によって必ず失敗する。
        const result = await (
            await this.repo()
        ).update(
            { ...criteria, revokedAt: IsNull() },
            {
                revokedAt: now,
                revokedReason: 'manual',
                revision: () => 'revision + 1',
            },
        );
        return result.affected ?? 0;
    }

    async revoke(id: string, now: number): Promise<number> {
        return this.revokeWhere({ id }, now);
    }

    async revokeRecorded(recordedId: number, now: number): Promise<number> {
        return this.revokeWhere({ recordedId }, now);
    }

    async revokeAll(now: number): Promise<number> {
        return this.revokeWhere({}, now);
    }
}
