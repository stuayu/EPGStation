/* eslint-disable max-len */
import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddDlnaExternal1794000000000 implements MigrationInterface {
    name = 'AddDlnaExternal1794000000000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(
            `CREATE TABLE "external_device" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "udn" varchar(191) NOT NULL, "friendlyName" text NOT NULL, "manufacturer" text, "modelName" text, "modelNumber" text, "firmware" text, "location" text NOT NULL, "profile" varchar(64) NOT NULL, "capabilities" text NOT NULL, "online" boolean NOT NULL DEFAULT (0), "lastSeenAt" bigint, "lastSyncedAt" bigint, "createdAt" bigint NOT NULL, "updatedAt" bigint NOT NULL)`,
        );
        await q.query(`CREATE UNIQUE INDEX "IDX_external_device_udn" ON "external_device" ("udn")`);
        await q.query(
            `CREATE TABLE "external_item" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "deviceId" integer NOT NULL, "objectId" varchar(191) NOT NULL, "parentId" varchar(191) NOT NULL, "kind" varchar(16) NOT NULL, "title" text NOT NULL, "upnpClass" text, "metadata" text NOT NULL, "protection" text, "resources" text NOT NULL, "durationSec" integer, "startAt" bigint, "channelName" text, "lastSeenSyncId" bigint NOT NULL, "stale" boolean NOT NULL DEFAULT (0), "updatedAt" bigint NOT NULL, CONSTRAINT "FK_f48621ca05621faf6e3a86e33fb" FOREIGN KEY ("deviceId") REFERENCES "external_device" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`,
        );
        await q.query(
            `CREATE UNIQUE INDEX "IDX_external_item_device_object" ON "external_item" ("deviceId", "objectId")`,
        );
        await q.query(`CREATE INDEX "IDX_external_item_device_parent" ON "external_item" ("deviceId", "parentId")`);
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query(`DROP INDEX "IDX_external_item_device_parent"`);
        await q.query(`DROP INDEX "IDX_external_item_device_object"`);
        await q.query(`DROP TABLE "external_item"`);
        await q.query(`DROP INDEX "IDX_external_device_udn"`);
        await q.query(`DROP TABLE "external_device"`);
    }
}
