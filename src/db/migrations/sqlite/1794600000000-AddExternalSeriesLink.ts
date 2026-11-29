/* eslint-disable max-len */
import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddExternalSeriesLink1794600000000 implements MigrationInterface {
    name = 'AddExternalSeriesLink1794600000000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query(
            `CREATE TABLE "external_series_link" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "externalItemId" integer NOT NULL, "seriesId" integer NOT NULL, "episodeId" integer, "matchMethod" text NOT NULL, "confidence" real NOT NULL, "manualLock" boolean NOT NULL DEFAULT (0), "sourceHash" varchar(64) NOT NULL, "createdAt" bigint NOT NULL, "updatedAt" bigint NOT NULL, CONSTRAINT "FK_external_series_link_item" FOREIGN KEY ("externalItemId") REFERENCES "external_item" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`,
        );
        await q.query(
            `CREATE UNIQUE INDEX "IDX_external_series_link_item" ON "external_series_link" ("externalItemId")`,
        );
        await q.query(`CREATE INDEX "IDX_external_series_link_series" ON "external_series_link" ("seriesId")`);
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query(`DROP INDEX "IDX_external_series_link_series"`);
        await q.query(`DROP INDEX "IDX_external_series_link_item"`);
        await q.query(`DROP TABLE "external_series_link"`);
    }
}
