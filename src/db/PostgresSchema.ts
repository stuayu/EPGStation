import * as fs from 'node:fs';
import * as path from 'node:path';
import { DefaultNamingStrategy, getMetadataArgsStorage, QueryRunner } from 'typeorm';

/**
 * PostgreSQL は引用符の無い識別子を小文字にする。アプリの生 SQL は camelCase の列名を引用符なしで
 * 書いているので、PostgreSQL では表と列の名前をすべて小文字で作り、どちらの書き方も同じ列を指すようにする。
 */
export class PostgresNamingStrategy extends DefaultNamingStrategy {
    public tableName(targetName: string, userSpecifiedName: string | undefined): string {
        return super.tableName(targetName, userSpecifiedName).toLowerCase();
    }

    public columnName(propertyName: string, customName: string, embeddedPrefixes: string[]): string {
        return super.columnName(propertyName, customName, embeddedPrefixes).toLowerCase();
    }

    public joinColumnName(relationName: string, referencedColumnName: string): string {
        return super.joinColumnName(relationName, referencedColumnName).toLowerCase();
    }

    public joinTableName(first: string, second: string, firstProperty: string, secondProperty: string): string {
        return super.joinTableName(first, second, firstProperty, secondProperty).toLowerCase();
    }

    public joinTableColumnName(tableName: string, propertyName: string, columnName?: string): string {
        return super.joinTableColumnName(tableName, propertyName, columnName).toLowerCase();
    }

    public joinTableInverseColumnName(tableName: string, propertyName: string, columnName?: string): string {
        return super.joinTableInverseColumnName(tableName, propertyName, columnName).toLowerCase();
    }
}

/**
 * エンティティ定義のうち、命名規則では直せない PostgreSQL 向けの差を吸収する。
 * DataSource の初期化より前に呼ぶ。SQLite / MySQL では呼ばない。
 * @param entityDirectory コンパイル済みエンティティのフォルダー
 */
export const preparePostgresEntities = (entityDirectory: string): void => {
    for (const name of fs.readdirSync(entityDirectory, { recursive: true, encoding: 'utf8' })) {
        if (name.endsWith('.js')) require(path.join(entityDirectory, name));
    }
    const metadata = getMetadataArgsStorage();
    // PostgreSQL に datetime 型は無い
    for (const column of metadata.columns) {
        if (column.options.type === 'datetime') column.options.type = 'timestamp';
    }
    // TypeORM は PostgreSQL の increment 列に指定した値を捨てる。復元で id が変わらないように
    // identity (指定があればその値、無ければ自動採番) にする
    for (const generation of metadata.generations) {
        // 型定義は readonly で identity を含まないが、TypeORM の実装はこの値を読んで扱う
        const args = generation as { strategy: string };
        if (args.strategy === 'increment') args.strategy = 'identity';
    }
    // JoinColumn で名前を指定した列は命名規則を通らない
    for (const join of metadata.joinColumns) {
        if (join.name !== undefined) join.name = join.name.toLowerCase();
    }
};

/**
 * id を指定して行を入れた後は identity の採番位置が追従しないので、次の自動採番が衝突しないように進める。
 * 復元などの一括投入で、コミットの前に呼ぶ。PostgreSQL 以外では何もしない。
 * @param runner 投入に使った QueryRunner
 */
export const syncIdentitySequences = async (runner: QueryRunner): Promise<void> => {
    if (runner.connection?.options.type !== 'postgres') return;
    for (const metadata of runner.connection.entityMetadatas) {
        for (const column of metadata.primaryColumns) {
            if ((column.generationStrategy as string | undefined) !== 'identity') continue;
            const table = runner.connection.driver.escape(metadata.tableName);
            const name = runner.connection.driver.escape(column.databaseName);
            const sequence = `pg_get_serial_sequence('${metadata.tableName}', '${column.databaseName}')`;
            // 行が無い表は HAVING で何もしない
            await runner.query(
                `SELECT setval(${sequence}, GREATEST(max(${name}), nextval(${sequence}))) FROM ${table} HAVING max(${name}) IS NOT NULL`,
            );
        }
    }
};
