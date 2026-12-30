import { DataSource, EntityTarget, ObjectLiteral } from 'typeorm';

/**
 * プロパティ名を実際の列名にする。orUpdate には列名をそのまま渡すので、
 * 列名を小文字にする PostgreSQL ではプロパティ名のままだと列が見つからない。
 */
export const databaseColumns = (
    connection: DataSource,
    entity: EntityTarget<ObjectLiteral>,
    propertyNames: string[],
): string[] => {
    // SQLite と MySQL はプロパティ名がそのまま列名
    if (connection.options?.type !== 'postgres') return propertyNames;
    const metadata = connection.getMetadata(entity);

    return propertyNames.map(name => metadata.findColumnWithPropertyName(name)?.databaseName ?? name);
};
