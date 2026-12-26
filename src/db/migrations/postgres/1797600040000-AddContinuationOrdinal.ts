import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddContinuationOrdinal1797600040000 implements MigrationInterface {
    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            'ALTER TABLE "recording_continuation_index" ADD COLUMN "segmentNo" integer NOT NULL DEFAULT 2',
        );
        await queryRunner.query(
            'ALTER TABLE "recording_continuation_index" DROP CONSTRAINT "recording_continuation_index_pkey", ADD PRIMARY KEY ("recordedId","segmentNo")',
        );
    }
    public async down(queryRunner: QueryRunner): Promise<void> {
        const rows = await queryRunner.query(
            'SELECT COUNT(*) AS count FROM recording_continuation_index WHERE "segmentNo" <> 2',
        );
        if (Number(rows[0]?.count) !== 0) throw new Error('RecordingContinuationHistoryExists');
        await queryRunner.query(
            'ALTER TABLE "recording_continuation_index" DROP CONSTRAINT "recording_continuation_index_pkey", ADD PRIMARY KEY ("recordedId")',
        );
        await queryRunner.query('ALTER TABLE "recording_continuation_index" DROP COLUMN "segmentNo"');
    }
}
