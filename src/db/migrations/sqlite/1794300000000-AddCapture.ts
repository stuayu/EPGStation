/* eslint-disable max-len */
import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddCapture1794300000000 implements MigrationInterface {
    name = 'AddCapture1794300000000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(
            `CREATE TABLE "capture" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,"filePath" text NOT NULL,"sha256" varchar(64) NOT NULL,"width" integer,"height" integer,"size" bigint NOT NULL,"mimeType" varchar(32) NOT NULL,"capturedAt" bigint NOT NULL,"broadcastAt" bigint,"networkId" integer,"serviceId" integer,"eventId" integer,"channelName" text,"title" text,"episodeTitle" text,"seriesTitle" text,"episodeNumber" integer,"recordedId" integer,"videoFileId" integer,"playbackPosition" float,"isCaptionComposited" boolean NOT NULL DEFAULT (0),"isCommentComposited" boolean NOT NULL DEFAULT (0),"isSuperimposeComposited" boolean NOT NULL DEFAULT (0),"captionText" text,"favorite" boolean NOT NULL DEFAULT (0),"source" varchar(16) NOT NULL DEFAULT ('import'),"userId" integer,"createdAt" bigint NOT NULL)`,
        );
        await q.query(`CREATE UNIQUE INDEX "IDX_capture_sha256" ON "capture" ("sha256")`);
        await q.query(`CREATE INDEX "IDX_capture_user_captured" ON "capture" ("userId","capturedAt")`);
        await q.query(
            `CREATE TABLE "capture_tag" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,"captureId" integer NOT NULL,"tag" varchar(64) NOT NULL)`,
        );
        await q.query(`CREATE UNIQUE INDEX "IDX_capture_tag_unique" ON "capture_tag" ("captureId","tag")`);
        await q.query(`CREATE INDEX "IDX_capture_tag_tag" ON "capture_tag" ("tag")`);
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query(`DROP INDEX "IDX_capture_tag_tag"`);
        await q.query(`DROP INDEX "IDX_capture_tag_unique"`);
        await q.query(`DROP TABLE "capture_tag"`);
        await q.query(`DROP INDEX "IDX_capture_user_captured"`);
        await q.query(`DROP INDEX "IDX_capture_sha256"`);
        await q.query(`DROP TABLE "capture"`);
    }
}
