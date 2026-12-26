import { MigrationInterface, QueryRunner } from 'typeorm';

/** PostgreSQL は録画共有を無効にしている。表の形だけを他の DB と揃える。 */
export class DownloadSharePacing1797600100000 implements MigrationInterface {
    name = 'DownloadSharePacing1797600100000';
    public async up(q: QueryRunner): Promise<void> {
        for (const table of ['download_share_control', 'download_share']) {
            await q.query(`ALTER TABLE "${table}" ADD COLUMN "nextPaceMs" bigint NOT NULL DEFAULT 0`);
        }
    }
    public async down(q: QueryRunner): Promise<void> {
        for (const table of ['download_share', 'download_share_control']) {
            await q.query(`ALTER TABLE "${table}" DROP COLUMN "nextPaceMs"`);
        }
    }
}
