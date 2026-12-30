import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

export class RecordedServiceSelection1798600000000 implements MigrationInterface {
    public async up(q: QueryRunner): Promise<void> {
        await q.addColumn('recorded', new TableColumn({ name: 'recordallservices', type: 'boolean', default: false }));
        await q.addColumn(
            'recorded',
            new TableColumn({ name: 'recordedserviceid', type: 'integer', isNullable: true }),
        );
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.dropColumn('recorded', 'recordedserviceid');
        await q.dropColumn('recorded', 'recordallservices');
    }
}
