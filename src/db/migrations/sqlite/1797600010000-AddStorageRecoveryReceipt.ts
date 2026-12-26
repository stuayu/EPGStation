import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddStorageRecoveryReceipt1797600010000 implements MigrationInterface {
    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            'CREATE TABLE "storage_recovery_receipt" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "videoFileId" integer NOT NULL UNIQUE, "recordedId" integer NOT NULL, "verifiedAt" bigint NOT NULL, "evidenceJson" text NOT NULL)',
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // 原本の証跡を自動的に破棄しない。
        const rows = await queryRunner.query('SELECT COUNT(*) AS count FROM storage_recovery_receipt');
        if (Number(rows[0]?.count) !== 0) throw new Error('StorageRecoveryReceiptsExist');
        await queryRunner.query('DROP TABLE storage_recovery_receipt');
    }
}
