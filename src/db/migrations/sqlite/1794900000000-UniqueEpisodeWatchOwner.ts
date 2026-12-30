import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * NULL の一意制約差を解消し、匿名重複は更新日時・IDの降順で最新を残す。
 */
export class UniqueEpisodeWatchOwner1794900000000 implements MigrationInterface {
    name = 'UniqueEpisodeWatchOwner1794900000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        const table = 'episode_watch_state';
        const oldIndex = 'IDX_episode_watch_state_episode_user';
        const newIndex = 'IDX_episode_watch_state_episode_owner';
        const hasIndex = async (name: string): Promise<boolean> =>
            (await queryRunner.getTable(table))?.indices.some(index => index.name === name) === true;

        if (!(await queryRunner.hasColumn(table, 'ownerKey'))) {
            await queryRunner.query(
                'ALTER TABLE "episode_watch_state" ADD COLUMN "ownerKey" varchar(11) NOT NULL DEFAULT \'\'',
            );
        }
        await queryRunner.query(
            'UPDATE "episode_watch_state" SET "ownerKey" = CASE WHEN "userId" IS NULL THEN \'\' ELSE CAST("userId" AS TEXT) END',
        );
        await queryRunner.query(
            'DELETE FROM "episode_watch_state" WHERE "id" IN (' +
                'SELECT older."id" FROM "episode_watch_state" AS older ' +
                'INNER JOIN "episode_watch_state" AS newer ' +
                'ON newer."episodeId" = older."episodeId" AND newer."ownerKey" = older."ownerKey" ' +
                'AND (newer."updatedAt" > older."updatedAt" OR ' +
                '(newer."updatedAt" = older."updatedAt" AND newer."id" > older."id")))',
        );
        if (!(await hasIndex(newIndex))) {
            await queryRunner.query(
                'CREATE UNIQUE INDEX "IDX_episode_watch_state_episode_owner" ON "episode_watch_state" ("episodeId", "ownerKey")',
            );
        }
        if (await hasIndex(oldIndex)) {
            await queryRunner.query('DROP INDEX "IDX_episode_watch_state_episode_user"');
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const table = 'episode_watch_state';
        const oldIndex = 'IDX_episode_watch_state_episode_user';
        const newIndex = 'IDX_episode_watch_state_episode_owner';
        const hasIndex = async (name: string): Promise<boolean> =>
            (await queryRunner.getTable(table))?.indices.some(index => index.name === name) === true;
        if (await hasIndex(newIndex)) {
            await queryRunner.query('DROP INDEX "IDX_episode_watch_state_episode_owner"');
        }
        if (await queryRunner.hasColumn(table, 'ownerKey')) {
            await queryRunner.query('ALTER TABLE "episode_watch_state" DROP COLUMN "ownerKey"');
        }
        if (!(await hasIndex(oldIndex))) {
            await queryRunner.query(
                'CREATE UNIQUE INDEX "IDX_episode_watch_state_episode_user" ON "episode_watch_state" ("episodeId", "userId")',
            );
        }
    }
}
