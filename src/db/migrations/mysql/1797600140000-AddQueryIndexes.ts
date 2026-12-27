import { MigrationInterface, QueryRunner } from 'typeorm';

// 番組表・録画一覧などの検索と並び替えで全件走査になっていた列へ索引を追加する
const INDEXES: [name: string, table: string, columns: string[]][] = [
    ['IDX_program_startAt', 'program', ['startAt']],
    ['IDX_program_endAt', 'program', ['endAt']],
    ['IDX_program_channelId_endAt', 'program', ['channelId', 'endAt']],
    ['IDX_recorded_startAt', 'recorded', ['startAt']],
    ['IDX_recorded_channelId_startAt', 'recorded', ['channelId', 'startAt']],
    ['IDX_recorded_ruleId', 'recorded', ['ruleId']],
    ['IDX_recorded_programId', 'recorded', ['programId']],
    ['IDX_recorded_reserveId', 'recorded', ['reserveId']],
    ['IDX_recorded_isRecording', 'recorded', ['isRecording']],
];

const hasIndex = async (queryRunner: QueryRunner, table: string, name: string): Promise<boolean> =>
    (await queryRunner.getTable(table))?.indices.some(index => index.name === name) === true;

export class AddQueryIndexes1797600140000 implements MigrationInterface {
    name = 'AddQueryIndexes1797600140000';

    // MySQL / MariaDB は DDL を戻せないので、途中で失敗しても再実行できるように有無を確かめる
    public async up(queryRunner: QueryRunner): Promise<void> {
        for (const [name, table, columns] of INDEXES) {
            if (await hasIndex(queryRunner, table, name)) continue;
            await queryRunner.query(
                `CREATE INDEX \`${name}\` ON \`${table}\` (${columns.map(c => `\`${c}\``).join(', ')})`,
            );
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        for (const [name, table] of [...INDEXES].reverse()) {
            if (!(await hasIndex(queryRunner, table, name))) continue;
            await queryRunner.query(`DROP INDEX \`${name}\` ON \`${table}\``);
        }
    }
}
