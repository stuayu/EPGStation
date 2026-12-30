import { ensureTable, ensureIndex, tryEnsureTriggers, AUTO_ENCODE_TRIGGERS } from '../../MysqlSchema';
import { MigrationInterface, QueryRunner, Table, TableIndex } from 'typeorm';

export class AutoEncodeOutbox1797600130000 implements MigrationInterface {
    public async up(q: QueryRunner): Promise<void> {
        await ensureTable(
            q,
            new Table({
                name: 'auto_encode_outbox',
                engine: 'InnoDB',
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
        await ensureIndex(
            q,
            'auto_encode_outbox',
            new TableIndex({ name: 'auto_encode_dispatch', columnNames: ['owner', 'state', 'recordedId'] }),
        );
        await tryEnsureTriggers(q, AUTO_ENCODE_TRIGGERS);
    }
    public async down(q: QueryRunner): Promise<void> {
        if ((await q.query('SELECT 1 FROM auto_encode_outbox LIMIT 1')).length)
            throw Error('EncodeOutboxRequiresColdRollback');
        for (const table of ['recorded', 'video_file'])
            await q.query(`DROP TRIGGER IF EXISTS auto_encode_hold_${table}`);
        await q.dropTable('auto_encode_outbox');
    }
}
