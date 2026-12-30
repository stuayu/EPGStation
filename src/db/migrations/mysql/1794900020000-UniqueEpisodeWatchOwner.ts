import { MigrationInterface, QueryRunner } from 'typeorm';

const TABLE = 'episode_watch_state';
const OLD_INDEX = 'IDX_episode_watch_state_episode_user';
const OWNER_INDEX = 'IDX_episode_watch_state_episode_owner';

async function hasIndex(queryRunner: QueryRunner, name: string): Promise<boolean> {
    return (await queryRunner.getTable(TABLE))?.indices.some(index => index.name === name) === true;
}

export class UniqueEpisodeWatchOwner1794900020000 implements MigrationInterface {
    name = 'UniqueEpisodeWatchOwner1794900020000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        // MySQL の DDL は暗黙 commit するため、途中終了から各変更を再試行できるようにする。
        if (!(await queryRunner.hasColumn(TABLE, 'ownerKey'))) {
            await queryRunner.query(
                "ALTER TABLE `episode_watch_state` ADD COLUMN `ownerKey` varchar(11) NOT NULL DEFAULT ''",
            );
        }
        await queryRunner.query(
            "UPDATE `episode_watch_state` SET `ownerKey` = CASE WHEN `userId` IS NULL THEN '' ELSE CAST(`userId` AS CHAR) END",
        );
        await queryRunner.query(
            'DELETE older FROM `episode_watch_state` AS older INNER JOIN `episode_watch_state` AS newer ON ' +
                'newer.`episodeId` = older.`episodeId` AND newer.`ownerKey` = older.`ownerKey` AND (' +
                'newer.`updatedAt` > older.`updatedAt` OR ' +
                '(newer.`updatedAt` = older.`updatedAt` AND newer.`id` > older.`id`))',
        );
        if (!(await hasIndex(queryRunner, OWNER_INDEX))) {
            await queryRunner.query(
                'CREATE UNIQUE INDEX `IDX_episode_watch_state_episode_owner` ON `episode_watch_state` (`episodeId`, `ownerKey`)',
            );
        }
        if (await hasIndex(queryRunner, OLD_INDEX)) {
            await queryRunner.query('DROP INDEX `IDX_episode_watch_state_episode_user` ON `episode_watch_state`');
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (!(await hasIndex(queryRunner, OLD_INDEX))) {
            await queryRunner.query(
                'CREATE UNIQUE INDEX `IDX_episode_watch_state_episode_user` ON `episode_watch_state` (`episodeId`, `userId`)',
            );
        }
        if (await hasIndex(queryRunner, OWNER_INDEX)) {
            await queryRunner.query('DROP INDEX `IDX_episode_watch_state_episode_owner` ON `episode_watch_state`');
        }
        if (await queryRunner.hasColumn(TABLE, 'ownerKey')) {
            await queryRunner.query('ALTER TABLE `episode_watch_state` DROP COLUMN `ownerKey`');
        }
    }
}
