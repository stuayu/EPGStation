import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddStorageRecoveryReclaimState1797600020000 implements MigrationInterface {
    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            'ALTER TABLE "storage_recovery_receipt" ADD COLUMN "reclaimState" varchar(16) NOT NULL DEFAULT \'retained\'',
        );
        await queryRunner.query('ALTER TABLE "storage_recovery_receipt" ADD COLUMN "reclaimStartedAt" bigint NULL');
        await queryRunner.query('ALTER TABLE "storage_recovery_receipt" ADD COLUMN "reclaimedAt" bigint NULL');
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const rows = await queryRunner.query(
            'SELECT COUNT(*) AS count FROM "storage_recovery_receipt" WHERE "reclaimState" <> \'retained\'',
        );
        if (Number(rows[0]?.count) !== 0) throw new Error('StorageRecoveryReclaimHistoryExists');
        await queryRunner.query('ALTER TABLE "storage_recovery_receipt" DROP COLUMN "reclaimedAt"');
        await queryRunner.query('ALTER TABLE "storage_recovery_receipt" DROP COLUMN "reclaimStartedAt"');
        await queryRunner.query('ALTER TABLE "storage_recovery_receipt" DROP COLUMN "reclaimState"');
    }
}
