import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddExternalSeriesLink1794600000000 implements MigrationInterface {
    name = 'AddExternalSeriesLink1794600000000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(
            'CREATE TABLE `external_series_link` (`id` int NOT NULL AUTO_INCREMENT, `externalItemId` int NOT NULL, `seriesId` int NOT NULL, `episodeId` int NULL, `matchMethod` text NOT NULL, `confidence` double NOT NULL, `manualLock` tinyint NOT NULL DEFAULT 0, `sourceHash` varchar(64) NOT NULL, `createdAt` bigint NOT NULL, `updatedAt` bigint NOT NULL, UNIQUE INDEX `IDX_external_series_link_item` (`externalItemId`), INDEX `IDX_external_series_link_series` (`seriesId`), PRIMARY KEY (`id`)) ENGINE=InnoDB',
        );
        await q.query(
            'ALTER TABLE `external_series_link` ADD CONSTRAINT `FK_external_series_link_item` FOREIGN KEY (`externalItemId`) REFERENCES `external_item`(`id`) ON DELETE CASCADE ON UPDATE NO ACTION',
        );
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query('ALTER TABLE `external_series_link` DROP FOREIGN KEY `FK_external_series_link_item`');
        await q.query('DROP TABLE `external_series_link`');
    }
}
