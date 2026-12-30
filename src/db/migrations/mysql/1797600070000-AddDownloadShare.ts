import { ensureTable, ensureIndex } from '../../MysqlSchema';
import { MigrationInterface, QueryRunner, Table, TableIndex } from 'typeorm';

export class AddDownloadShare1797600070000 implements MigrationInterface {
    name = 'AddDownloadShare1797600070000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await ensureTable(
            queryRunner,
            new Table({
                name: 'download_share',
                columns: [
                    { name: 'id', type: 'varchar', length: '36', isPrimary: true },
                    { name: 'tokenHash', type: 'varchar', length: '64' },
                    { name: 'videoFileId', type: 'integer' },
                    { name: 'recordedId', type: 'integer' },
                    { name: 'createdBy', type: 'integer' },
                    { name: 'fileFingerprint', type: 'varchar', length: '64' },
                    { name: 'createdAt', type: 'bigint' },
                    { name: 'expiresAt', type: 'bigint' },
                    { name: 'limitsJson', type: 'text' },
                    { name: 'stateJson', type: 'text' },
                    { name: 'revision', type: 'bigint', default: 0 },
                    { name: 'revokedAt', type: 'bigint', isNullable: true },
                    { name: 'revokedReason', type: 'varchar', length: '32', isNullable: true },
                ],
            }),
        );
        await ensureIndex(
            queryRunner,
            'download_share',
            new TableIndex({
                name: 'IDX_download_share_tokenHash',
                columnNames: ['tokenHash'],
                isUnique: true,
            }),
        );
        await ensureIndex(
            queryRunner,
            'download_share',
            new TableIndex({
                name: 'IDX_download_share_recordedId',
                columnNames: ['recordedId'],
            }),
        );
        await ensureTable(
            queryRunner,
            new Table({
                name: 'download_share_control',
                columns: [
                    { name: 'id', type: 'integer', isPrimary: true },
                    { name: 'stopped', type: 'boolean' },
                ],
            }),
        );
        if (((await queryRunner.query('SELECT id FROM download_share_control WHERE id=1')) as unknown[]).length === 0) {
            await queryRunner.manager
                .createQueryBuilder()
                .insert()
                .into('download_share_control')
                .values({ id: 1, stopped: false })
                .execute();
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.dropTable('download_share_control');
        await queryRunner.dropTable('download_share');
    }
}
