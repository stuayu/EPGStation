import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddStorageRecoveryReviewedAt1797600050000 implements MigrationInterface {
    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('ALTER TABLE "storage_recovery_receipt" ADD COLUMN "reviewedAt" bigint NULL');
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const rows = await queryRunner.query(
            'SELECT COUNT(*) AS count FROM "storage_recovery_receipt" WHERE "reviewedAt" IS NOT NULL OR "reclaimState" IN (\'review-retained\', \'review-missing\')',
        );
        if (Number(rows[0]?.count) !== 0) throw new Error('StorageRecoveryReviewHistoryExists');
        await queryRunner.query('ALTER TABLE "storage_recovery_receipt" DROP COLUMN "reviewedAt"');
    }
}
