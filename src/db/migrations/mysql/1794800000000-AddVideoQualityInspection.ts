import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddVideoQualityInspection1794800000000 implements MigrationInterface {
    name = 'AddVideoQualityInspection1794800000000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(
            "CREATE TABLE `video_quality_inspection` (`id` int NOT NULL AUTO_INCREMENT, `videoFileId` int NOT NULL, `recordedId` int NOT NULL, `state` varchar(32) NOT NULL DEFAULT 'pending', `reason` varchar(32) NULL, `fileSize` bigint NULL, `fileMtimeMs` bigint NULL, `analysisVersion` int NOT NULL DEFAULT 0, `summaryJson` text NULL, `attemptCount` int NOT NULL DEFAULT 0, `lastAttemptAt` bigint NULL, `nextAttemptAt` bigint NULL, `inspectedAt` bigint NULL, `createdAt` bigint NOT NULL, `updatedAt` bigint NOT NULL, UNIQUE INDEX `IDX_video_quality_inspection_video_file` (`videoFileId`), INDEX `IDX_video_quality_inspection_recorded` (`recordedId`), INDEX `IDX_video_quality_inspection_next` (`state`, `nextAttemptAt`), PRIMARY KEY (`id`)) ENGINE=InnoDB",
        );
    }

    /**
     * 破壊的な down: 動画ファイルごとの検査結果 (要約・再試行時刻) は戻らなくなる。
     * 録画・動画ファイル本体と、シリーズ・録画の内容は変更しない
     */
    public async down(q: QueryRunner): Promise<void> {
        await q.query('DROP TABLE `video_quality_inspection`');
    }
}
