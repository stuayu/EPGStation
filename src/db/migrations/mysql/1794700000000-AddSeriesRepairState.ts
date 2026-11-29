import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSeriesRepairState1794700000000 implements MigrationInterface {
    name = 'AddSeriesRepairState1794700000000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(
            "CREATE TABLE `series_repair_state` (`id` int NOT NULL AUTO_INCREMENT, `recordedId` int NOT NULL, `state` varchar(32) NOT NULL DEFAULT 'pending', `reason` varchar(32) NULL, `attemptCount` int NOT NULL DEFAULT 0, `lastAttemptAt` bigint NULL, `nextAttemptAt` bigint NULL, `createdAt` bigint NOT NULL, `updatedAt` bigint NOT NULL, UNIQUE INDEX `IDX_series_repair_state_recorded` (`recordedId`), INDEX `IDX_series_repair_state_next` (`state`, `nextAttemptAt`), PRIMARY KEY (`id`)) ENGINE=InnoDB",
        );
    }

    /**
     * 破壊的な down: 録画ごとの修復状態 (試行回数・次回試行時刻) は戻らなくなる。
     * 補完された話数・放送回の内容は残る (リンク側のデータは変更しない)
     */
    public async down(q: QueryRunner): Promise<void> {
        await q.query('DROP TABLE `series_repair_state`');
    }
}
