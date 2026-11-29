import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddCapture1794300020000 implements MigrationInterface {
    name = 'AddCapture1794300020000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(
            "CREATE TABLE `capture` (`id` int NOT NULL AUTO_INCREMENT, `filePath` text NOT NULL, `sha256` varchar(64) NOT NULL, `width` int NULL, `height` int NULL, `size` bigint NOT NULL, `mimeType` varchar(32) NOT NULL, `capturedAt` bigint NOT NULL, `broadcastAt` bigint NULL, `networkId` int NULL, `serviceId` int NULL, `eventId` int NULL, `channelName` text NULL, `title` text NULL, `episodeTitle` text NULL, `seriesTitle` text NULL, `episodeNumber` int NULL, `recordedId` int NULL, `videoFileId` int NULL, `playbackPosition` float NULL, `isCaptionComposited` tinyint NOT NULL DEFAULT 0, `isCommentComposited` tinyint NOT NULL DEFAULT 0, `isSuperimposeComposited` tinyint NOT NULL DEFAULT 0, `captionText` text NULL, `favorite` tinyint NOT NULL DEFAULT 0, `source` varchar(16) NOT NULL DEFAULT 'import', `userId` int NULL, `createdAt` bigint NOT NULL, UNIQUE INDEX `IDX_capture_sha256` (`sha256`), INDEX `IDX_capture_user_captured` (`userId`, `capturedAt`), PRIMARY KEY (`id`)) ENGINE=InnoDB",
        );
        await q.query(
            'CREATE TABLE `capture_tag` (`id` int NOT NULL AUTO_INCREMENT, `captureId` int NOT NULL, `tag` varchar(64) NOT NULL, UNIQUE INDEX `IDX_capture_tag_unique` (`captureId`, `tag`), INDEX `IDX_capture_tag_tag` (`tag`), PRIMARY KEY (`id`)) ENGINE=InnoDB',
        );
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query('DROP INDEX `IDX_capture_tag_tag` ON `capture_tag`');
        await q.query('DROP INDEX `IDX_capture_tag_unique` ON `capture_tag`');
        await q.query('DROP TABLE `capture_tag`');
        await q.query('DROP INDEX `IDX_capture_user_captured` ON `capture`');
        await q.query('DROP INDEX `IDX_capture_sha256` ON `capture`');
        await q.query('DROP TABLE `capture`');
    }
}
