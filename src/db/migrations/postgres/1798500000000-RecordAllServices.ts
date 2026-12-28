import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

export class RecordAllServices1798500000000 implements MigrationInterface {
    public async up(q: QueryRunner): Promise<void> {
        await q.addColumn('reserve', new TableColumn({ name: 'recordallservices', type: 'boolean', default: false }));
        await q.addColumn('rule', new TableColumn({ name: 'recordallservices', type: 'boolean', default: false }));
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.dropColumn('rule', 'recordallservices');
        await q.dropColumn('reserve', 'recordallservices');
    }
}
