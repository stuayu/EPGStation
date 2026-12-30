import { MigrationInterface, QueryRunner } from 'typeorm';

export class DownloadShareLoadPeers1797600120000 implements MigrationInterface {
    name = 'DownloadShareLoadPeers1797600120000';
    async up(q: QueryRunner): Promise<void> {
        await q.query(
            'CREATE TABLE download_share_load_peer (rosterEpoch VARCHAR(36) NOT NULL,memberId VARCHAR(32) NOT NULL,rosterHash VARCHAR(64) NOT NULL,ownerId VARCHAR(36) NOT NULL,loadState VARCHAR(12) NOT NULL,sampledAt BIGINT NOT NULL,PRIMARY KEY(rosterEpoch,memberId)) ENGINE=InnoDB',
        );
    }
    async down(q: QueryRunner): Promise<void> {
        const [c] = await q.query('SELECT stopped FROM download_share_control WHERE id=1');
        if (
            !c ||
            (Number(c.stopped) !== 1 && (await q.query('SELECT memberId FROM download_share_load_peer LIMIT 1')).length)
        )
            throw Error('StopDownloadSharingBeforeRollback');
        await q.query('DROP TABLE download_share_load_peer');
    }
}
