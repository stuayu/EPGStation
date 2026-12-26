import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddStorageRecoveryRepublishReceipt1797600060000 implements MigrationInterface {
    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            'CREATE TABLE `storage_recovery_republish_receipt` (`id` int NOT NULL AUTO_INCREMENT, `receiptId` int NOT NULL UNIQUE, `recordedId` int NOT NULL, `videoFileId` int NOT NULL, `verifiedAt` bigint NOT NULL, `originalEvidenceJson` text NOT NULL, `evidenceJson` text NOT NULL, PRIMARY KEY (`id`)) ENGINE=InnoDB',
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const rows = await queryRunner.query('SELECT COUNT(*) AS count FROM storage_recovery_republish_receipt');
        if (Number(rows[0]?.count) !== 0) throw new Error('StorageRecoveryRepublishHistoryExists');
        const states = await queryRunner.query(
            "SELECT COUNT(*) AS count FROM storage_recovery_receipt WHERE `reclaimState` = 'republished'",
        );
        if (Number(states[0]?.count) !== 0) throw new Error('StorageRecoveryRepublishStateExists');
        await queryRunner.query('DROP TABLE storage_recovery_republish_receipt');
    }
}
