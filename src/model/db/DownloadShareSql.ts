import type { EntityManager } from 'typeorm';

/**
 * `?` を使った SQL を接続先の書き方にする。PostgreSQL は `$1` の形だけを受け付ける。
 * 定数の SQL にだけ使う (文字列中の `?` は区別しない)。
 */
export const bindSql = (driver: string, sql: string): string => {
    if (driver !== 'postgres') return sql;
    let index = 0;

    return sql.replace(/\?/g, () => `$${++index}`);
};

/** トランザクション内で書き込み、変わった行数を返す。結果の形はドライバーごとに違う */
export const changedRows = async (manager: EntityManager, sql: string, parameters: unknown[]): Promise<number> => {
    if (manager.connection.options.type !== 'postgres') return (await manager.query(sql, parameters)).affectedRows;
    const result = await manager.queryRunner!.query(bindSql('postgres', sql), parameters, true);

    return result.affected ?? 0;
};

/** 停止していないことの確認。boolean は SQLite / MySQL では 0、PostgreSQL では false で返る */
export const isNotStopped = (value: unknown): boolean => value === 0 || value === '0' || value === false;
