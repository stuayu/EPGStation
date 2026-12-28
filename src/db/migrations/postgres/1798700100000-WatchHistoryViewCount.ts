import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/**
 * 視聴履歴に「視聴完了回数」を持たせる。視聴履歴は録画ファイルごとに 1 行で、回数の元データが無かったため。
 * 既存の完了 (watched) 行は少なくとも 1 回は完了しているので 1 として数える (それ以前の回数は分からない)。
 * PostgreSQL の列名は小文字 (エンティティの databaseName と一致させる)。
 */
export class WatchHistoryViewCount1798700100000 implements MigrationInterface {
    public async up(q: QueryRunner): Promise<void> {
        await q.addColumn('watch_history', new TableColumn({ name: 'viewcount', type: 'integer', default: 0 }));
        await q.query(`UPDATE "watch_history" SET "viewcount" = 1 WHERE "status" = 'watched'`);
    }

    public async down(q: QueryRunner): Promise<void> {
        await q.dropColumn('watch_history', 'viewcount');
    }
}
