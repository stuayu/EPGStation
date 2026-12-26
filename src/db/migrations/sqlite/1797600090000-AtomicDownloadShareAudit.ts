import { MigrationInterface, QueryRunner } from 'typeorm';

/** Critical audit events are part of the same database statement as the state transition. */
export class AtomicDownloadShareAudit1797600090000 implements MigrationInterface {
    name = 'AtomicDownloadShareAudit1797600090000';
    public async up(q: QueryRunner): Promise<void> {
        await q.query(`CREATE TRIGGER download_share_issue_guard BEFORE INSERT ON download_share
            WHEN NOT EXISTS (SELECT 1 FROM download_share_control WHERE id = 1 AND stopped = 0)
            BEGIN SELECT RAISE(ABORT, 'DownloadShareStopped'); END`);
        await q.query(`CREATE TRIGGER download_share_issue_audit AFTER INSERT ON download_share
            BEGIN INSERT INTO download_share_audit (occurredAt,event,shareId,recordedId,actorId,bytes)
            VALUES (NEW.createdAt,'issued',NEW.id,NEW.recordedId,NEW.createdBy,0); END`);
        await q.query(`CREATE TRIGGER download_share_revoke_audit AFTER UPDATE ON download_share
            WHEN OLD.revokedAt IS NULL AND NEW.revokedAt IS NOT NULL
            BEGIN INSERT INTO download_share_audit (occurredAt,event,shareId,recordedId,reason,bytes)
            VALUES (NEW.revokedAt,CASE WHEN NEW.revokedReason = 'manual' THEN 'revoked' ELSE 'autoRevoked' END,
                NEW.id,NEW.recordedId,NEW.revokedReason,0); END`);
    }
    public async down(q: QueryRunner): Promise<void> {
        await q.query('DROP TRIGGER IF EXISTS download_share_revoke_audit');
        await q.query('DROP TRIGGER IF EXISTS download_share_issue_audit');
        await q.query('DROP TRIGGER IF EXISTS download_share_issue_guard');
    }
}
