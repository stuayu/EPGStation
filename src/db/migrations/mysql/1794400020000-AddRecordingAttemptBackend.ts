import { MigrationInterface, QueryRunner } from 'typeorm';

/** 録画 attempt に、録画 stream を出した放送受信バックエンドと切替理由を記録する (既存行は null) */
export class AddRecordingAttemptBackend1794400020000 implements MigrationInterface {
    name = 'AddRecordingAttemptBackend1794400020000';

    public async up(q: QueryRunner): Promise<void> {
        await q.query('ALTER TABLE `recording_attempt` ADD `backendId` text NULL');
        await q.query('ALTER TABLE `recording_attempt` ADD `failoverReason` text NULL');
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.query('ALTER TABLE `recording_attempt` DROP COLUMN `failoverReason`');
        await q.query('ALTER TABLE `recording_attempt` DROP COLUMN `backendId`');
    }
}
