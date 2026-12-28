import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

export class RecordAllServices1797600150000 implements MigrationInterface {
    public async up(q: QueryRunner): Promise<void> {
        await q.addColumn('reserve', new TableColumn({ name: 'recordAllServices', type: 'boolean', default: false }));
        await q.addColumn('rule', new TableColumn({ name: 'recordAllServices', type: 'boolean', default: false }));
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.dropColumn('rule', 'recordAllServices');
        await q.dropColumn('reserve', 'recordAllServices');
    }
}
