import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddDlnaExternal1794000020000 implements MigrationInterface {
    name = 'AddDlnaExternal1794000020000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(
            "CREATE TABLE `external_device` (`id` int NOT NULL AUTO_INCREMENT, `udn` varchar(191) NOT NULL, `friendlyName` text NOT NULL, `manufacturer` text NULL, `modelName` text NULL, `modelNumber` text NULL, `firmware` text NULL, `location` text NOT NULL, `profile` varchar(64) NOT NULL, `capabilities` text NOT NULL, `online` tinyint NOT NULL DEFAULT 0, `lastSeenAt` bigint NULL, `lastSyncedAt` bigint NULL, `createdAt` bigint NOT NULL, `updatedAt` bigint NOT NULL, UNIQUE INDEX `IDX_external_device_udn` (`udn`), PRIMARY KEY (`id`)) ENGINE=InnoDB",
        );
        await q.query(
            "CREATE TABLE `external_item` (`id` int NOT NULL AUTO_INCREMENT, `deviceId` int NOT NULL, `objectId` varchar(191) NOT NULL, `parentId` varchar(191) NOT NULL, `kind` varchar(16) NOT NULL, `title` text NOT NULL, `upnpClass` text NULL, `metadata` text NOT NULL, `protection` text NULL, `resources` text NOT NULL, `durationSec` int NULL, `startAt` bigint NULL, `channelName` text NULL, `lastSeenSyncId` bigint NOT NULL, `stale` tinyint NOT NULL DEFAULT 0, `updatedAt` bigint NOT NULL, UNIQUE INDEX `IDX_external_item_device_object` (`deviceId`, `objectId`), INDEX `IDX_external_item_device_parent` (`deviceId`, `parentId`), PRIMARY KEY (`id`)) ENGINE=InnoDB",
        );
        await q.query(
            'ALTER TABLE `external_item` ADD CONSTRAINT `FK_f48621ca05621faf6e3a86e33fb` FOREIGN KEY (`deviceId`) REFERENCES `external_device`(`id`) ON DELETE CASCADE ON UPDATE NO ACTION',
        );
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query('ALTER TABLE `external_item` DROP FOREIGN KEY `FK_f48621ca05621faf6e3a86e33fb`');
        await q.query('DROP TABLE `external_item`');
        await q.query('DROP TABLE `external_device`');
    }
}
