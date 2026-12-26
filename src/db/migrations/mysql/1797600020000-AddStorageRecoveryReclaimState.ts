import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddStorageRecoveryReclaimState1797600020000 implements MigrationInterface {
    public async up(queryRunner: QueryRunner): Promise<void> {
        const columns: [string, string][] = [
            ['reclaimState', "varchar(16) NOT NULL DEFAULT 'retained'"],
            ['reclaimStartedAt', 'bigint NULL'],
            ['reclaimedAt', 'bigint NULL'],
        ];
        for (const [column, type] of columns) {
            if (await queryRunner.hasColumn('storage_recovery_receipt', column)) continue;
            await queryRunner.query(`ALTER TABLE \`storage_recovery_receipt\` ADD COLUMN \`${column}\` ${type}`);
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const rows = await queryRunner.query(
            "SELECT COUNT(*) AS count FROM `storage_recovery_receipt` WHERE `reclaimState` <> 'retained'",
        );
        if (Number(rows[0]?.count) !== 0) throw new Error('StorageRecoveryReclaimHistoryExists');
        await queryRunner.query('ALTER TABLE `storage_recovery_receipt` DROP COLUMN `reclaimedAt`');
        await queryRunner.query('ALTER TABLE `storage_recovery_receipt` DROP COLUMN `reclaimStartedAt`');
        await queryRunner.query('ALTER TABLE `storage_recovery_receipt` DROP COLUMN `reclaimState`');
    }
}
