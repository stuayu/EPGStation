import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

export class RecordedServiceSelection1798600000000 implements MigrationInterface {
    public async up(q: QueryRunner): Promise<void> {
        await this.preserveRecordedTriggers(q, async () => {
            await q.addColumn(
                'recorded',
                new TableColumn({ name: 'recordAllServices', type: 'boolean', default: false }),
            );
            await q.addColumn(
                'recorded',
                new TableColumn({ name: 'recordedServiceId', type: 'integer', isNullable: true }),
            );
        });
    }

    public async down(q: QueryRunner): Promise<void> {
        await this.preserveRecordedTriggers(q, async () => {
            await q.dropColumn('recorded', 'recordedServiceId');
            await q.dropColumn('recorded', 'recordAllServices');
        });
    }

    private async preserveRecordedTriggers(q: QueryRunner, changeSchema: () => Promise<void>): Promise<void> {
        // SQLite の dropColumn は recorded を再構成し、既存 trigger も落とす。
        // addColumn も同様なので、auto_encode_hold_recorded などを前後で退避・復元する。
        const triggers = await q.query(
            "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'recorded' AND sql IS NOT NULL",
        );
        for (const trigger of triggers) {
            const name = String(trigger.name).replace(/"/gu, '""');
            await q.query(`DROP TRIGGER IF EXISTS "${name}"`);
        }
        try {
            await changeSchema();
        } finally {
            for (const trigger of triggers) {
                if (typeof trigger.sql === 'string') await q.query(trigger.sql);
            }
        }
    }
}
