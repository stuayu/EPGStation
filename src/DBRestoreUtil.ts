import type { DataSource, EntityManager, QueryRunner } from 'typeorm';
import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import type IDBOperator from './model/db/IDBOperator';
import { syncIdentitySequences } from './db/PostgresSchema';

export interface BackupDocument {
    [key: string]: unknown;
}

/** Reads all backup tables on one SQLite or InnoDB snapshot. */
export function readBackupSnapshot<T>(source: DataSource, read: (manager: EntityManager) => Promise<T>): Promise<T> {
    const isolation = source.options.type === 'mysql' ? 'REPEATABLE READ' : 'SERIALIZABLE';
    return source.transaction(isolation, read);
}

/**
 * バックアップに含まれない既存行が復元対象の ID を参照している場合は、誤紐付けを避けるため復元を拒否する。
 * @param counts テーブル名と該当行数
 */
export function assertNoUnbackedRestoreDependencies(counts: Array<[string, number]>): void {
    const populated = counts.filter(([, count]) => count > 0);
    if (populated.length === 0) return;
    const detail = populated.map(([table, count]) => `${table}=${count}`).join(', ');
    throw new Error(`restore target contains out-of-scope records that refer to replaced IDs: ${detail}`);
}

/**
 * 既存のバックアップを途中内容で置き換えないよう、同じディレクトリの一時ファイルから rename する。
 * @param filePath 出力先
 * @param contents 完成済みの内容
 */
export function writeFileAtomically(filePath: string, contents: string): void {
    const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    let descriptor: number | undefined;
    let ownsTempFile = false;
    try {
        descriptor = fs.openSync(tempPath, 'wx', 0o600);
        ownsTempFile = true;
        fs.writeFileSync(descriptor, contents, { encoding: 'utf-8' });
        fs.fsyncSync(descriptor);
        fs.closeSync(descriptor);
        descriptor = undefined;
        fs.renameSync(tempPath, filePath);
        ownsTempFile = false;
    } finally {
        if (descriptor !== undefined) fs.closeSync(descriptor);
        if (ownsTempFile) {
            try {
                fs.unlinkSync(tempPath);
            } catch {
                // Preserve the original write/rename failure. The file is ours and can be cleaned later.
            }
        }
    }
}

const REQUIRED_BACKUP_ARRAYS = [
    'ruleItems',
    'reserveItems',
    'recordedItems',
    'thumbnailItems',
    'videoFileItems',
    'dropLogFileItems',
    'recordedHistoryItems',
    'recordedTagItems',
] as const;

const OPTIONAL_BACKUP_ARRAYS = [
    'seriesItems',
    'seriesEpisodeItems',
    'seriesBroadcastItems',
    'recordedSeriesLinkItems',
    'seriesAliasItems',
    'seriesPendingMatchItems',
    'seriesChangeHistoryItems',
    'videoFileTsInfoItems',
    'watchHistoryItems',
    'recordedTagRelationItems',
] as const;

/**
 * バックアップ全体を復元開始前に検証する。
 * @param value JSON から読み込んだ値
 * @return 検証済みのバックアップ
 */
export function validateBackupDocument(value: unknown): BackupDocument {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('backup must be an object');
    }

    const backup = value as Record<string, unknown>;
    for (const key of [...REQUIRED_BACKUP_ARRAYS, ...OPTIONAL_BACKUP_ARRAYS]) {
        if (Object.prototype.hasOwnProperty.call(backup, key) === false) {
            if ((OPTIONAL_BACKUP_ARRAYS as readonly string[]).includes(key)) continue;
            throw new Error(`backup is missing ${key}`);
        }
        const rows = backup[key];
        if (Array.isArray(rows) === false) throw new Error(`${key} must be an array`);
        for (let index = 0; index < rows.length; index++) {
            const row = rows[index];
            if (row === null || typeof row !== 'object' || Array.isArray(row)) {
                throw new Error(`${key}[${index}] must be an object`);
            }
        }
    }

    if (Array.isArray(backup.ruleItems) === true) {
        for (let index = 0; index < backup.ruleItems.length; index++) {
            const row = backup.ruleItems[index] as Record<string, unknown>;
            if (row.searchOption === null || typeof row.searchOption !== 'object' || Array.isArray(row.searchOption)) {
                throw new Error(`ruleItems[${index}].searchOption must be an object`);
            }
        }
    }

    if (Array.isArray(backup.watchHistoryItems)) {
        for (const [index, row] of backup.watchHistoryItems.entries()) {
            if (row.userId !== null) throw new Error(`watchHistoryItems[${index}] must belong to the shared owner`);
        }
    }

    return backup;
}

/**
 * QueryRunner を共有する復元では外側の transaction を使い、単独呼び出しでは自分で transaction を作る。
 * @param operator DB 接続
 * @param sharedRunner 呼び出し元が開始した transaction
 * @param apply transaction 内の復元処理
 */
export async function withRestoreTransaction<T>(
    operator: IDBOperator,
    sharedRunner: QueryRunner | undefined,
    apply: (runner: QueryRunner) => Promise<T>,
): Promise<T> {
    if (sharedRunner !== undefined) return apply(sharedRunner);

    const connection = await operator.getConnection();
    const queryRunner = connection.createQueryRunner();
    try {
        await queryRunner.startTransaction();
        const result = await apply(queryRunner);
        await syncIdentitySequences(queryRunner);
        await queryRunner.commitTransaction();
        return result;
    } catch (error) {
        try {
            if (queryRunner.isTransactionActive) await queryRunner.rollbackTransaction();
        } catch (rollbackError) {
            const combined = new Error('restore and rollback failed', { cause: error });
            Object.assign(combined, { rollbackError });
            throw combined;
        }
        throw error;
    } finally {
        await queryRunner.release();
    }
}
