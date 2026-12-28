import * as path from 'path';
import * as apid from '../../../../api';
import { CaptionCue, quoteFtsPhrase } from './CaptionTextUtil';

interface Statement {
    run(...params: unknown[]): unknown;
    all(...params: unknown[]): Array<{ recordedId: number; positionMs: number; text: string }>;
}

interface CaptionDatabase {
    pragma(value: string): unknown;
    exec(value: string): void;
    prepare(value: string): Statement;
    transaction<T>(callback: () => T): () => T;
    close(): void;
}

const getDefaultCaptionIndexPath = (): string =>
    path.join(__dirname, '..', '..', '..', '..', 'data', 'caption-index.sqlite');

const openDatabase = (readOnly = false, filePath = getDefaultCaptionIndexPath()): CaptionDatabase => {
    const Database = require('better-sqlite3') as new (file: string, options: object) => CaptionDatabase;
    const db = new Database(filePath, {
        timeout: 1000,
        ...(readOnly === true ? { readonly: true, fileMustExist: true } : {}),
    });
    if (readOnly === true) return db;
    db.pragma('journal_mode = WAL');
    db.exec(`
        CREATE TABLE IF NOT EXISTS caption (recordedId INTEGER NOT NULL, positionMs INTEGER NOT NULL, text TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS caption_recordedId_positionMs ON caption(recordedId, positionMs);
        CREATE VIRTUAL TABLE IF NOT EXISTS caption_fts USING fts5(text, content='caption', content_rowid='rowid', tokenize='trigram');
        CREATE TRIGGER IF NOT EXISTS caption_ai AFTER INSERT ON caption BEGIN
            INSERT INTO caption_fts(rowid, text) VALUES (new.rowid, new.text);
        END;
        CREATE TRIGGER IF NOT EXISTS caption_ad AFTER DELETE ON caption BEGIN
            INSERT INTO caption_fts(caption_fts, rowid, text) VALUES('delete', old.rowid, old.text);
        END;
        CREATE TRIGGER IF NOT EXISTS caption_au AFTER UPDATE ON caption BEGIN
            INSERT INTO caption_fts(caption_fts, rowid, text) VALUES('delete', old.rowid, old.text);
            INSERT INTO caption_fts(rowid, text) VALUES (new.rowid, new.text);
        END;
    `);
    return db;
};

export const initializeCaptionIndexDB = (filePath?: string): void => {
    const db = openDatabase(false, filePath);
    db.close();
};

export const replaceCaptionCues = (recordedId: apid.RecordedId, cues: CaptionCue[], filePath?: string): void => {
    const db = openDatabase(false, filePath);
    try {
        db.transaction(() => {
            db.prepare('DELETE FROM caption WHERE recordedId = ?').run(recordedId);
            const insert = db.prepare('INSERT INTO caption(recordedId, positionMs, text) VALUES (?, ?, ?)');
            for (const cue of cues) insert.run(recordedId, cue.positionMs, cue.text);
        })();
    } finally {
        db.close();
    }
};

export const deleteCaptionCues = (recordedId: apid.RecordedId, filePath?: string): void => {
    const db = openDatabase(false, filePath);
    try {
        db.prepare('DELETE FROM caption WHERE recordedId = ?').run(recordedId);
    } finally {
        db.close();
    }
};

export const listCaptionRecordedIds = (filePath?: string): apid.RecordedId[] => {
    const db = openDatabase(true, filePath);
    try {
        return db
            .prepare('SELECT DISTINCT recordedId FROM caption ORDER BY recordedId')
            .all()
            .map(row => row.recordedId);
    } finally {
        db.close();
    }
};

export interface CaptionSearchFilter {
    recordedId?: apid.RecordedId;
    limit: number;
}

export const searchCaptionCues = (
    term: string,
    filter: CaptionSearchFilter,
    filePath?: string,
): Array<{
    recordedId: apid.RecordedId;
    positionMs: number;
    text: string;
}> => {
    const db = openDatabase(true, filePath);
    try {
        if (Array.from(term).length < 3) {
            if (typeof filter.recordedId === 'undefined') throw new Error('CaptionSearchNeedsRecordedFilter');
            return db
                .prepare(
                    'SELECT recordedId, positionMs, text FROM caption ' +
                        "WHERE recordedId = ? AND text LIKE ? ESCAPE '!' ORDER BY positionMs LIMIT ?",
                )
                .all(filter.recordedId, `%${term.replace(/[!%_]/g, '!$&')}%`, filter.limit) as any;
        }
        const sql =
            typeof filter.recordedId === 'number'
                ? 'SELECT c.recordedId, c.positionMs, c.text FROM caption_fts f ' +
                  'JOIN caption c ON c.rowid = f.rowid WHERE caption_fts MATCH ? ' +
                  'AND c.recordedId = ? ORDER BY c.positionMs LIMIT ?'
                : 'SELECT c.recordedId, c.positionMs, c.text FROM caption_fts f ' +
                  'JOIN caption c ON c.rowid = f.rowid WHERE caption_fts MATCH ? ' +
                  'ORDER BY c.recordedId, c.positionMs LIMIT ?';
        const stmt = db.prepare(sql);
        return (
            typeof filter.recordedId === 'number'
                ? stmt.all(quoteFtsPhrase(term), filter.recordedId, filter.limit)
                : stmt.all(quoteFtsPhrase(term), filter.limit)
        ) as any;
    } finally {
        db.close();
    }
};
