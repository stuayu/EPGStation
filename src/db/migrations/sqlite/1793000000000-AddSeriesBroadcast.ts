/* eslint-disable max-len */
import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSeriesBroadcast1793000000000 implements MigrationInterface {
    name = 'AddSeriesBroadcast1793000000000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(
            `CREATE TABLE "series_broadcast" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,"seriesId" integer NOT NULL,"episodeId" integer,"channelId" bigint NOT NULL,"startAt" bigint NOT NULL,"endAt" bigint,"syobocalPid" integer,"syobocalTid" integer,"syobocalChId" integer,"subTitle" text,"comment" text,"manualComment" text,"manualLock" boolean NOT NULL DEFAULT (0),"airType" text NOT NULL DEFAULT ('unknown'),"revision" integer,"externalUpdatedAt" bigint,"lastSyncedAt" bigint,"confidence" real NOT NULL DEFAULT (0),"source" text,"createdAt" bigint NOT NULL,"updatedAt" bigint NOT NULL)`,
        );
        await q.query(
            `CREATE UNIQUE INDEX "IDX_series_broadcast_channel_start" ON "series_broadcast" ("channelId","startAt")`,
        );
        await q.query(`CREATE INDEX "IDX_series_broadcast_series" ON "series_broadcast" ("seriesId")`);
        await q.query(`CREATE INDEX "IDX_series_broadcast_episode" ON "series_broadcast" ("episodeId")`);
        await q.query(`CREATE INDEX "IDX_series_broadcast_pid" ON "series_broadcast" ("syobocalPid")`);
        await q.query(`ALTER TABLE "recorded_series_link" ADD COLUMN "broadcastId" integer`);
        await q.query(`CREATE INDEX "IDX_recorded_series_link_broadcast" ON "recorded_series_link" ("broadcastId")`);
    }

    /**
     * 破壊的な down: series_broadcast テーブルを削除するため、放送回の内容 (放送回サブタイトル・放送回コメント・
     * 手動確定の放送回コメント) と録画と放送回の紐付け (recorded_series_link.broadcastId) は戻らなくなる。
     * 旧バージョンへ戻す前に必ず `npm run backup` でバックアップを取ること (復元は旧バックアップを戻す)。
     * 放送回の内容を保ったまま戻す経路は無い。
     */
    public async down(q: QueryRunner): Promise<void> {
        await q.query(`DROP INDEX "IDX_recorded_series_link_broadcast"`);
        await q.query(`ALTER TABLE "recorded_series_link" DROP COLUMN "broadcastId"`);
        await q.query(`DROP TABLE "series_broadcast"`);
    }
}
