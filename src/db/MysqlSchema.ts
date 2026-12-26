import { QueryRunner, Table, TableIndex } from 'typeorm';

/**
 * MySQL / MariaDB は DDL をトランザクションで戻せないため、migration は
 * 途中で失敗しても再実行できるように書く。そのための共通処理。
 */
type Queryable = { query(sql: string, parameters?: unknown[]): Promise<unknown> };
export type MysqlTrigger = { name: string; sql: string };

// TRIGGER 権限が無い、または binlog 有効で SUPER / log_bin_trust_function_creators が無い場合の errno
const TRIGGER_UNAVAILABLE = [1044, 1142, 1227, 1419];

export const DOWNLOAD_SHARE_TRIGGERS: MysqlTrigger[] = [
    {
        name: 'download_share_issue_guard',
        // Lock the singleton control row so a concurrent stop and issuance are ordered.
        sql: `CREATE TRIGGER download_share_issue_guard BEFORE INSERT ON download_share FOR EACH ROW
            BEGIN
                DECLARE sharingStopped BOOLEAN DEFAULT TRUE;
                SELECT stopped INTO sharingStopped FROM download_share_control WHERE id = 1 FOR UPDATE;
                IF sharingStopped IS NULL OR sharingStopped <> FALSE THEN
                    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'DownloadShareStopped';
                END IF;
            END`,
    },
    {
        name: 'download_share_issue_audit',
        sql: `CREATE TRIGGER download_share_issue_audit AFTER INSERT ON download_share FOR EACH ROW
            INSERT INTO download_share_audit (occurredAt,event,shareId,recordedId,actorId,bytes)
            VALUES (NEW.createdAt,'issued',NEW.id,NEW.recordedId,NEW.createdBy,0)`,
    },
    {
        name: 'download_share_revoke_audit',
        sql: `CREATE TRIGGER download_share_revoke_audit AFTER UPDATE ON download_share FOR EACH ROW
            BEGIN
                IF OLD.revokedAt IS NULL AND NEW.revokedAt IS NOT NULL THEN
                    INSERT INTO download_share_audit (occurredAt,event,shareId,recordedId,reason,bytes)
                    VALUES (NEW.revokedAt,CASE WHEN NEW.revokedReason = 'manual' THEN 'revoked' ELSE 'autoRevoked' END,
                        NEW.id,NEW.recordedId,NEW.revokedReason,0);
                END IF;
            END`,
    },
];

export const AUTO_ENCODE_TRIGGERS: MysqlTrigger[] = [
    ['recorded', 'id'],
    ['video_file', 'recordedId'],
].map(([table, column]) => ({
    name: `auto_encode_hold_${table}`,
    sql: `CREATE TRIGGER auto_encode_hold_${table} BEFORE DELETE ON ${table} FOR EACH ROW
                BEGIN
                    IF EXISTS(SELECT 1 FROM auto_encode_outbox WHERE recordedId=OLD.${column} AND state<>'retired'${
                        table === 'video_file' ? " AND JSON_EXTRACT(payload,'$.sourceId')=OLD.id" : ''
                    }) THEN
                        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='AutoEncodeSourceHeld';
                    END IF;
                END`,
}));

/** 無いトリガーだけを作る。作れない場合は投げる。 */
export async function ensureTriggers(db: Queryable, triggers: MysqlTrigger[]): Promise<void> {
    for (const trigger of triggers) {
        const found = (await db.query(
            'SELECT 1 FROM information_schema.triggers WHERE trigger_schema=DATABASE() AND trigger_name=?',
            [trigger.name],
        )) as unknown[];
        if (found.length === 0) await db.query(trigger.sql);
    }
}

/** migration 用。権限や binlog の設定で作れないだけなら、起動を止めずに続ける。 */
export async function tryEnsureTriggers(db: Queryable, triggers: MysqlTrigger[]): Promise<void> {
    try {
        await ensureTriggers(db, triggers);
    } catch (err) {
        const errno =
            (err as { errno?: number }).errno ?? (err as { driverError?: { errno?: number } }).driverError?.errno;
        if (errno === undefined || !TRIGGER_UNAVAILABLE.includes(errno)) throw err;
        console.warn(`triggers not created (errno ${errno}); see doc/conf-manual.md`);
    }
}

export async function ensureTable(q: QueryRunner, table: Table): Promise<void> {
    await q.createTable(table, true);
}

export async function ensureIndex(q: QueryRunner, table: string, index: TableIndex): Promise<void> {
    if ((await q.getTable(table))?.indices.some(item => item.name === index.name)) return;
    await q.createIndex(table, index);
}
