/* eslint-disable max-len */
import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddEpisodeWatchState1794200000000 implements MigrationInterface {
    name = 'AddEpisodeWatchState1794200000000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(
            `CREATE TABLE "episode_watch_state" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,"episodeId" integer NOT NULL,"userId" integer,"status" text NOT NULL,"manual" boolean NOT NULL DEFAULT (1),"updatedAt" bigint NOT NULL)`,
        );
        await q.query(
            `CREATE UNIQUE INDEX "IDX_episode_watch_state_episode_user" ON "episode_watch_state" ("episodeId","userId")`,
        );
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query(`DROP INDEX "IDX_episode_watch_state_episode_user"`);
        await q.query(`DROP TABLE "episode_watch_state"`);
    }
}
