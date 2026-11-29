/* eslint-disable max-len */
import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddVideoQualityInspection1794800000000 implements MigrationInterface {
    name = 'AddVideoQualityInspection1794800000000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(
            `CREATE TABLE "video_quality_inspection" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "videoFileId" integer NOT NULL, "recordedId" integer NOT NULL, "state" varchar(32) NOT NULL DEFAULT ('pending'), "reason" varchar(32), "fileSize" bigint, "fileMtimeMs" bigint, "analysisVersion" integer NOT NULL DEFAULT (0), "summaryJson" text, "attemptCount" integer NOT NULL DEFAULT (0), "lastAttemptAt" bigint, "nextAttemptAt" bigint, "inspectedAt" bigint, "createdAt" bigint NOT NULL, "updatedAt" bigint NOT NULL)`,
        );
        await q.query(
            `CREATE UNIQUE INDEX "IDX_video_quality_inspection_video_file" ON "video_quality_inspection" ("videoFileId")`,
        );
        await q.query(
            `CREATE INDEX "IDX_video_quality_inspection_recorded" ON "video_quality_inspection" ("recordedId")`,
        );
        await q.query(
            `CREATE INDEX "IDX_video_quality_inspection_next" ON "video_quality_inspection" ("state", "nextAttemptAt")`,
        );
    }

    /**
     * 破壊的な down: 動画ファイルごとの検査結果 (要約・再試行時刻) は戻らなくなる。
     * 録画・動画ファイル本体と、シリーズ・録画の内容は変更しない
     */
    public async down(q: QueryRunner): Promise<void> {
        await q.query(`DROP INDEX "IDX_video_quality_inspection_next"`);
        await q.query(`DROP INDEX "IDX_video_quality_inspection_recorded"`);
        await q.query(`DROP INDEX "IDX_video_quality_inspection_video_file"`);
        await q.query(`DROP TABLE "video_quality_inspection"`);
    }
}
