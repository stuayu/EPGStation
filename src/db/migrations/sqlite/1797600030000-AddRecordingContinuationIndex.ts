import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRecordingContinuationIndex1797600030000 implements MigrationInterface {
    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            'CREATE TABLE "recording_continuation_index" ("recordedId" integer PRIMARY KEY NOT NULL, "sessionId" integer NOT NULL, "state" varchar(16) NOT NULL, "planJson" text NOT NULL, "identityJson" text NULL, "observedSize" bigint NULL, "updatedAt" bigint NOT NULL)',
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const rows = await queryRunner.query('SELECT COUNT(*) AS count FROM recording_continuation_index');
        if (Number(rows[0]?.count) !== 0) throw new Error('RecordingContinuationIndexExists');
        await queryRunner.query('DROP TABLE recording_continuation_index');
    }
}
