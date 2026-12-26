import { DOWNLOAD_SHARE_TRIGGERS, tryEnsureTriggers } from '../../MysqlSchema';
import { MigrationInterface, QueryRunner } from 'typeorm';

export class AtomicDownloadShareAudit1797600090000 implements MigrationInterface {
    name = 'AtomicDownloadShareAudit1797600090000';
    public async up(q: QueryRunner): Promise<void> {
        // 作れない環境では共有の発行時にもう一度試し、作れなければ発行しない。
        await tryEnsureTriggers(q, DOWNLOAD_SHARE_TRIGGERS);
    }
    public async down(q: QueryRunner): Promise<void> {
        await q.query('DROP TRIGGER IF EXISTS download_share_revoke_audit');
        await q.query('DROP TRIGGER IF EXISTS download_share_issue_audit');
        await q.query('DROP TRIGGER IF EXISTS download_share_issue_guard');
    }
}
