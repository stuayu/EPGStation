import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddContinuationOrdinal1797600040000 implements MigrationInterface {
    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            'ALTER TABLE "recording_continuation_index" RENAME TO "recording_continuation_index_old"',
        );
        await queryRunner.query(
            'CREATE TABLE "recording_continuation_index" ("recordedId" integer NOT NULL, "segmentNo" integer NOT NULL, "sessionId" integer NOT NULL, "state" varchar(16) NOT NULL, "planJson" text NOT NULL, "identityJson" text NULL, "observedSize" bigint NULL, "updatedAt" bigint NOT NULL, PRIMARY KEY ("recordedId","segmentNo"))',
        );
        await queryRunner.query(
            'INSERT INTO "recording_continuation_index" ("recordedId","segmentNo","sessionId","state","planJson","identityJson","observedSize","updatedAt") SELECT "recordedId",2,"sessionId","state","planJson","identityJson","observedSize","updatedAt" FROM "recording_continuation_index_old"',
        );
        await queryRunner.query('DROP TABLE "recording_continuation_index_old"');
    }
    public async down(queryRunner: QueryRunner): Promise<void> {
        const rows = await queryRunner.query(
            'SELECT COUNT(*) AS count FROM recording_continuation_index WHERE "segmentNo" <> 2',
        );
        if (Number(rows[0]?.count) !== 0) throw new Error('RecordingContinuationHistoryExists');
        await queryRunner.query(
            'ALTER TABLE "recording_continuation_index" RENAME TO "recording_continuation_index_old"',
        );
        await queryRunner.query(
            'CREATE TABLE "recording_continuation_index" ("recordedId" integer PRIMARY KEY NOT NULL, "sessionId" integer NOT NULL, "state" varchar(16) NOT NULL, "planJson" text NOT NULL, "identityJson" text NULL, "observedSize" bigint NULL, "updatedAt" bigint NOT NULL)',
        );
        await queryRunner.query(
            'INSERT INTO "recording_continuation_index" ("recordedId","sessionId","state","planJson","identityJson","observedSize","updatedAt") SELECT "recordedId","sessionId","state","planJson","identityJson","observedSize","updatedAt" FROM "recording_continuation_index_old"',
        );
        await queryRunner.query('DROP TABLE "recording_continuation_index_old"');
    }
}
