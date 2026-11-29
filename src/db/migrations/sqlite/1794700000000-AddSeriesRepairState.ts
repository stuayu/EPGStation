/* eslint-disable max-len */
import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSeriesRepairState1794700000000 implements MigrationInterface {
    name = 'AddSeriesRepairState1794700000000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(
            `CREATE TABLE "series_repair_state" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "recordedId" integer NOT NULL, "state" varchar(32) NOT NULL DEFAULT ('pending'), "reason" varchar(32), "attemptCount" integer NOT NULL DEFAULT (0), "lastAttemptAt" bigint, "nextAttemptAt" bigint, "createdAt" bigint NOT NULL, "updatedAt" bigint NOT NULL)`,
        );
        await q.query(`CREATE UNIQUE INDEX "IDX_series_repair_state_recorded" ON "series_repair_state" ("recordedId")`);
        await q.query(
            `CREATE INDEX "IDX_series_repair_state_next" ON "series_repair_state" ("state", "nextAttemptAt")`,
        );
    }

    /**
     * 破壊的な down: 録画ごとの修復状態 (試行回数・次回試行時刻) は戻らなくなる。
     * 補完された話数・放送回の内容は残る (リンク側のデータは変更しない)
     */
    public async down(q: QueryRunner): Promise<void> {
        await q.query(`DROP INDEX "IDX_series_repair_state_next"`);
        await q.query(`DROP INDEX "IDX_series_repair_state_recorded"`);
        await q.query(`DROP TABLE "series_repair_state"`);
    }
}
