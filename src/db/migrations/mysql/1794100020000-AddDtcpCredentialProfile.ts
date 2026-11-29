import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddDtcpCredentialProfile1794100020000 implements MigrationInterface {
    name = 'AddDtcpCredentialProfile1794100020000';

    async up(q: QueryRunner): Promise<void> {
        await q.query(
            'CREATE TABLE `dtcp_credential_profile` (`id` int NOT NULL AUTO_INCREMENT, `name` varchar(191) NOT NULL, `certificateEnc` text NOT NULL, `privateKeyEnc` text NOT NULL, `certificateFingerprint` varchar(16) NOT NULL, `deviceId` varchar(16) NOT NULL, `isActive` tinyint NOT NULL DEFAULT 0, `createdAt` bigint NOT NULL, `updatedAt` bigint NOT NULL, PRIMARY KEY (`id`)) ENGINE=InnoDB',
        );
        await q.query(
            'ALTER TABLE `dtcp_credential_profile` ADD COLUMN `activeUnique` tinyint GENERATED ALWAYS AS (CASE WHEN `isActive` = 1 THEN 1 ELSE NULL END) STORED, ADD UNIQUE INDEX `UQ_dtcp_credential_active` (`activeUnique`)',
        );
    }

    async down(q: QueryRunner): Promise<void> {
        await q.query('DROP TABLE `dtcp_credential_profile`');
    }
}
