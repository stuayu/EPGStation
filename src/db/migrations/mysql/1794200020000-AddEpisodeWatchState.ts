import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddEpisodeWatchState1794200020000 implements MigrationInterface {
    name = 'AddEpisodeWatchState1794200020000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(
            'CREATE TABLE `episode_watch_state` (`id` int NOT NULL AUTO_INCREMENT, `episodeId` int NOT NULL, `userId` int NULL, `status` text NOT NULL, `manual` tinyint NOT NULL DEFAULT 1, `updatedAt` bigint NOT NULL, UNIQUE INDEX `IDX_episode_watch_state_episode_user` (`episodeId`, `userId`), PRIMARY KEY (`id`)) ENGINE=InnoDB',
        );
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query('DROP TABLE `episode_watch_state`');
    }
}
