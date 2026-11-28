import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSeriesBroadcast1793000020000 implements MigrationInterface {
    name = 'AddSeriesBroadcast1793000020000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(
            "CREATE TABLE `series_broadcast` (`id` int NOT NULL AUTO_INCREMENT, `seriesId` int NOT NULL, `episodeId` int NULL, `channelId` bigint NOT NULL, `startAt` bigint NOT NULL, `endAt` bigint NULL, `syobocalPid` int NULL, `syobocalTid` int NULL, `syobocalChId` int NULL, `subTitle` text NULL, `comment` text NULL, `manualComment` text NULL, `manualLock` tinyint NOT NULL DEFAULT 0, `airType` varchar(32) NOT NULL DEFAULT 'unknown', `revision` int NULL, `externalUpdatedAt` bigint NULL, `lastSyncedAt` bigint NULL, `confidence` double NOT NULL DEFAULT 0, `source` text NULL, `createdAt` bigint NOT NULL, `updatedAt` bigint NOT NULL, UNIQUE INDEX `IDX_series_broadcast_channel_start` (`channelId`, `startAt`), INDEX `IDX_series_broadcast_series` (`seriesId`), INDEX `IDX_series_broadcast_episode` (`episodeId`), INDEX `IDX_series_broadcast_pid` (`syobocalPid`), PRIMARY KEY (`id`)) ENGINE=InnoDB",
        );
        await q.query('ALTER TABLE `recorded_series_link` ADD `broadcastId` int NULL');
        await q.query('CREATE INDEX `IDX_recorded_series_link_broadcast` ON `recorded_series_link` (`broadcastId`)');
    }

    /**
     * 破壊的な down: series_broadcast テーブルを削除するため、放送回の内容 (放送回サブタイトル・放送回コメント・
     * 手動確定の放送回コメント) と録画と放送回の紐付け (recorded_series_link.broadcastId) は戻らなくなる。
     * 旧バージョンへ戻す前に必ず `npm run backup` でバックアップを取ること (復元は旧バックアップを戻す)。
     * 放送回の内容を保ったまま戻す経路は無い。
     */
    public async down(q: QueryRunner): Promise<void> {
        await q.query('DROP INDEX `IDX_recorded_series_link_broadcast` ON `recorded_series_link`');
        await q.query('ALTER TABLE `recorded_series_link` DROP COLUMN `broadcastId`');
        await q.query('DROP TABLE `series_broadcast`');
    }
}
