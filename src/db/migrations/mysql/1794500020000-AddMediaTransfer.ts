import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddMediaTransfer1794500020000 implements MigrationInterface {
    name = 'AddMediaTransfer1794500020000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(
            "CREATE TABLE `media_transfer_job` (`id` int NOT NULL AUTO_INCREMENT, `deviceId` int NULL, `objectId` varchar(191) NULL, `resourceIndex` int NULL, `title` text NOT NULL, `mode` varchar(16) NOT NULL, `state` varchar(32) NOT NULL, `totalBytes` bigint NULL, `transferredBytes` bigint NOT NULL DEFAULT 0, `outputPath` text NULL, `sha256` varchar(64) NULL, `sidecarTransferId` varchar(128) NULL, `finalizeSent` tinyint NOT NULL DEFAULT 0, `protectionBefore` text NULL, `protectionAfter` text NULL, `meta` text NULL, `error` text NULL, `recordedId` int NULL, `attempts` int NOT NULL DEFAULT 1, `createdAt` bigint NOT NULL, `updatedAt` bigint NOT NULL, `startedAt` bigint NULL, `finishedAt` bigint NULL, INDEX `IDX_media_transfer_job_state` (`state`), INDEX `IDX_media_transfer_job_device_object` (`deviceId`, `objectId`), PRIMARY KEY (`id`)) ENGINE=InnoDB",
        );
        await q.query(
            "CREATE TABLE `media_transfer_event` (`id` int NOT NULL AUTO_INCREMENT, `jobId` int NOT NULL, `at` bigint NOT NULL, `state` varchar(32) NOT NULL, `message` text NULL, INDEX `IDX_media_transfer_event_job` (`jobId`, `id`), PRIMARY KEY (`id`)) ENGINE=InnoDB",
        );
        await q.query(
            'ALTER TABLE `media_transfer_event` ADD CONSTRAINT `FK_6e3a704f852210dff9bddb8e32f` FOREIGN KEY (`jobId`) REFERENCES `media_transfer_job`(`id`) ON DELETE CASCADE ON UPDATE NO ACTION',
        );
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query('ALTER TABLE `media_transfer_event` DROP FOREIGN KEY `FK_6e3a704f852210dff9bddb8e32f`');
        await q.query('DROP TABLE `media_transfer_event`');
        await q.query('DROP TABLE `media_transfer_job`');
    }
}
