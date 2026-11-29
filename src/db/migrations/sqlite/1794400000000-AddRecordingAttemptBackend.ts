import { MigrationInterface, QueryRunner } from 'typeorm';

/** 録画 attempt に、録画 stream を出した放送受信バックエンドと切替理由を記録する (既存行は null) */
export class AddRecordingAttemptBackend1794400000000 implements MigrationInterface {
    name = 'AddRecordingAttemptBackend1794400000000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query('ALTER TABLE "recording_attempt" ADD COLUMN "backendId" text');
        await q.query('ALTER TABLE "recording_attempt" ADD COLUMN "failoverReason" text');
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query('ALTER TABLE "recording_attempt" DROP COLUMN "failoverReason"');
        await q.query('ALTER TABLE "recording_attempt" DROP COLUMN "backendId"');
    }
}
