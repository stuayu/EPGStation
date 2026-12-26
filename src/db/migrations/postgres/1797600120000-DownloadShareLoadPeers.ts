import { MigrationInterface, QueryRunner } from 'typeorm';

/** PostgreSQL は録画共有を無効にしている。表だけを作る。 */
export class DownloadShareLoadPeers1797600120000 implements MigrationInterface {
    name = 'DownloadShareLoadPeers1797600120000';
    public async up(q: QueryRunner): Promise<void> {
        await q.query(
            'CREATE TABLE "download_share_load_peer" ("rosterEpoch" varchar(36) NOT NULL, "memberId" varchar(32) NOT NULL, "rosterHash" varchar(64) NOT NULL, "ownerId" varchar(36) NOT NULL, "loadState" varchar(12) NOT NULL, "sampledAt" bigint NOT NULL, PRIMARY KEY ("rosterEpoch", "memberId"))',
        );
    }
    public async down(q: QueryRunner): Promise<void> {
        await q.query('DROP TABLE "download_share_load_peer"');
    }
}
