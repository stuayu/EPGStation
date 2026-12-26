import { MigrationInterface, QueryRunner, Table, TableIndex } from 'typeorm';

export class AddDownloadShareAudit1797600080000 implements MigrationInterface {
    name = 'AddDownloadShareAudit1797600080000';
    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.createTable(
            new Table({
                name: 'download_share_audit',
                columns: [
                    {
                        name: 'id',
                        type: 'integer',
                        isPrimary: true,
                        isGenerated: true,
                        generationStrategy: 'increment',
                    },
                    { name: 'occurredAt', type: 'bigint' },
                    { name: 'event', type: 'varchar', length: '32' },
                    { name: 'shareId', type: 'varchar', length: '36', isNullable: true },
                    { name: 'recordedId', type: 'integer', isNullable: true },
                    { name: 'actorId', type: 'integer', isNullable: true },
                    { name: 'ipGroup', type: 'varchar', length: '64', isNullable: true },
                    { name: 'reason', type: 'varchar', length: '32', isNullable: true },
                    { name: 'status', type: 'integer', isNullable: true },
                    { name: 'bytes', type: 'bigint', default: 0 },
                ],
            }),
        );
        await queryRunner.createIndex(
            'download_share_audit',
            new TableIndex({
                name: 'IDX_download_share_audit_time',
                columnNames: ['occurredAt', 'id'],
            }),
        );
        await queryRunner.createIndex(
            'download_share_audit',
            new TableIndex({
                name: 'IDX_download_share_audit_share',
                columnNames: ['shareId', 'occurredAt', 'id'],
            }),
        );
    }
    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.dropTable('download_share_audit');
    }
}
