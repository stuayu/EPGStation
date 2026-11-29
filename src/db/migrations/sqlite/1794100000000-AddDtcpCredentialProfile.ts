/* eslint-disable max-len */
import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddDtcpCredentialProfile1794100000000 implements MigrationInterface {
    name = 'AddDtcpCredentialProfile1794100000000';

    async up(q: QueryRunner): Promise<void> {
        await q.query(
            `CREATE TABLE "dtcp_credential_profile" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "name" varchar(191) NOT NULL, "certificateEnc" text NOT NULL, "privateKeyEnc" text NOT NULL, "certificateFingerprint" varchar(16) NOT NULL, "deviceId" varchar(16) NOT NULL, "isActive" boolean NOT NULL DEFAULT (0), "createdAt" bigint NOT NULL, "updatedAt" bigint NOT NULL)`,
        );
        await q.query(
            'CREATE UNIQUE INDEX "UQ_dtcp_credential_active" ON "dtcp_credential_profile" ("isActive") WHERE "isActive" = 1',
        );
    }

    async down(q: QueryRunner): Promise<void> {
        await q.query(`DROP TABLE "dtcp_credential_profile"`);
    }
}
