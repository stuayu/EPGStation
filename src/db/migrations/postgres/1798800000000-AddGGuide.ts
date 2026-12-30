import { MigrationInterface, QueryRunner, Table, TableColumn, TableForeignKey, TableIndex } from 'typeorm';

export class AddGGuide1798800000000 implements MigrationInterface {
    public async up(q: QueryRunner): Promise<void> {
        await q.addColumn(
            'program',
            new TableColumn({ name: 'source', type: 'character varying', length: '16', isNullable: true }),
        );
        const text = (name: string, length?: string, isNullable = false): TableColumn =>
            new TableColumn({ name, type: 'character varying', length, isNullable });
        await q.createTable(
            new Table({
                name: 'gguide_channel',
                columns: [
                    new TableColumn({ name: 'gcn', type: 'character varying', length: '32', isPrimary: true }),
                    new TableColumn({ name: 'networkid', type: 'integer' }),
                    new TableColumn({ name: 'serviceid', type: 'integer' }),
                    new TableColumn({ name: 'name', type: 'text' }),
                    text('threedigits', undefined, true),
                    text('maingcn', '32', true),
                    text('servicetype'),
                    text('type'),
                    new TableColumn({ name: 'adult', type: 'boolean' }),
                    new TableColumn({ name: 'shop', type: 'boolean' }),
                    new TableColumn({ name: 'is4k', type: 'boolean' }),
                    new TableColumn({ name: 'c4k', type: 'boolean' }),
                ],
            }),
        );
        await q.createTable(
            new Table({
                name: 'gguide_program',
                columns: [
                    new TableColumn({ name: 'programid', type: 'bigint', isPrimary: true }),
                    text('gcn', '32'),
                    text('eid', '64'),
                    new TableColumn({ name: 'channelid', type: 'bigint' }),
                    new TableColumn({ name: 'startat', type: 'bigint' }),
                ],
            }),
        );
        // 索引と外部キーの名前は TypeORM の命名規則に任せ、エンティティ定義と一致させる
        await q.createForeignKey(
            'gguide_program',
            new TableForeignKey({
                columnNames: ['programid'],
                referencedTableName: 'program',
                referencedColumnNames: ['id'],
                onDelete: 'CASCADE',
            }),
        );
        await q.createIndex(
            'gguide_program',
            new TableIndex({ columnNames: ['channelid', 'startat'], isUnique: true }),
        );
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.dropTable('gguide_program');
        await q.dropTable('gguide_channel');
        await q.query("DELETE FROM program WHERE source = 'gguide'");
        await q.dropColumn('program', 'source');
    }
}
