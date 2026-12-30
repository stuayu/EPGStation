import { MigrationInterface, QueryRunner, TableColumn, TableIndex } from 'typeorm';

export class SeriesEpisodeSyobocalTitleProof1797500070000 implements MigrationInterface {
    public async up(q: QueryRunner): Promise<void> {
        await q.addColumn(
            'series_episode',
            new TableColumn({
                name: 'titleSyobocalKey',
                type: 'varchar',
                length: '64',
                isNullable: true,
            }),
        );
        await q.createIndex(
            'series_episode',
            new TableIndex({
                name: 'IDX_series_episode_syobocal_title',
                columnNames: ['titleSyobocalKey'],
            }),
        );
    }
    public async down(q: QueryRunner): Promise<void> {
        await q.dropIndex('series_episode', 'IDX_series_episode_syobocal_title');
        await q.dropColumn('series_episode', 'titleSyobocalKey');
    }
}
