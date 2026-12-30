import { MigrationInterface, QueryRunner, Table, TableIndex } from 'typeorm';

export class AutoEncodeOutbox1797600130000 implements MigrationInterface {
    public async up(q: QueryRunner): Promise<void> {
        await q.createTable(
            new Table({
                name: 'auto_encode_outbox',
                columns: [
                    { name: 'recordedId', type: 'integer', isPrimary: true },
                    { name: 'delivery', type: 'varchar', length: '36', isUnique: true },
                    { name: 'owner', type: 'varchar', length: '36', isNullable: true },
                    { name: 'ledger', type: 'varchar', length: '36', isNullable: true },
                    { name: 'state', type: 'varchar', length: '12' },
                    { name: 'reviewRecord', type: 'varchar', length: '90', isNullable: true },
                    { name: 'digest', type: 'varchar', length: '64' },
                    { name: 'payload', type: 'text' },
                    { name: 'acceptedIds', type: 'text', isNullable: true },
                ],
            }),
        );
        await q.createIndex(
            'auto_encode_outbox',
            new TableIndex({ name: 'auto_encode_dispatch', columnNames: ['owner', 'state', 'recordedId'] }),
        );
        for (const [table, column] of [
            ['recorded', 'id'],
            ['video_file', 'recordedId'],
        ]) {
            await q.query(`CREATE TRIGGER auto_encode_hold_${table} BEFORE DELETE ON ${table}
                WHEN EXISTS(SELECT 1 FROM auto_encode_outbox WHERE recordedId=OLD.${column} AND state<>'retired'${
                    table === 'video_file' ? " AND json_extract(payload,'$.sourceId')=OLD.id" : ''
                })
                BEGIN SELECT RAISE(ABORT,'AutoEncodeSourceHeld'); END`);
        }
    }
    public async down(q: QueryRunner): Promise<void> {
        if ((await q.query('SELECT 1 FROM auto_encode_outbox LIMIT 1')).length)
            throw Error('EncodeOutboxRequiresColdRollback');
        for (const table of ['recorded', 'video_file']) await q.query(`DROP TRIGGER auto_encode_hold_${table}`);
        await q.dropTable('auto_encode_outbox');
    }
}
