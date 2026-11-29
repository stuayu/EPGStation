/* eslint-disable max-len */
import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddMediaTransfer1794500000000 implements MigrationInterface {
    name = 'AddMediaTransfer1794500000000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(
            `CREATE TABLE "media_transfer_job" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "deviceId" integer, "objectId" varchar(191), "resourceIndex" integer, "title" text NOT NULL, "mode" varchar(16) NOT NULL, "state" varchar(32) NOT NULL, "totalBytes" bigint, "transferredBytes" bigint NOT NULL DEFAULT (0), "outputPath" text, "sha256" varchar(64), "sidecarTransferId" varchar(128), "finalizeSent" boolean NOT NULL DEFAULT (0), "protectionBefore" text, "protectionAfter" text, "meta" text, "error" text, "recordedId" integer, "attempts" integer NOT NULL DEFAULT (1), "createdAt" bigint NOT NULL, "updatedAt" bigint NOT NULL, "startedAt" bigint, "finishedAt" bigint)`,
        );
        await q.query(`CREATE INDEX "IDX_media_transfer_job_state" ON "media_transfer_job" ("state")`);
        await q.query(
            `CREATE INDEX "IDX_media_transfer_job_device_object" ON "media_transfer_job" ("deviceId", "objectId")`,
        );
        await q.query(
            `CREATE TABLE "media_transfer_event" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "jobId" integer NOT NULL, "at" bigint NOT NULL, "state" varchar(32) NOT NULL, "message" text, CONSTRAINT "FK_6e3a704f852210dff9bddb8e32f" FOREIGN KEY ("jobId") REFERENCES "media_transfer_job" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`,
        );
        await q.query(`CREATE INDEX "IDX_media_transfer_event_job" ON "media_transfer_event" ("jobId", "id")`);
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query(`DROP INDEX "IDX_media_transfer_event_job"`);
        await q.query(`DROP TABLE "media_transfer_event"`);
        await q.query(`DROP INDEX "IDX_media_transfer_job_device_object"`);
        await q.query(`DROP INDEX "IDX_media_transfer_job_state"`);
        await q.query(`DROP TABLE "media_transfer_job"`);
    }
}
