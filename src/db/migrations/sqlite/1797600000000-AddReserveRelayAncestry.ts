import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddReserveRelayAncestry1797600000000 implements MigrationInterface {
    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('ALTER TABLE "reserve" ADD COLUMN "relayAncestorProgramIds" text');
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('ALTER TABLE "reserve" DROP COLUMN "relayAncestorProgramIds"');
    }
}
