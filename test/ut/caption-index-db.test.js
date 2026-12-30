'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
    deleteCaptionCues,
    hasCaptionSource,
    initializeCaptionIndexDB,
    replaceCaptionCues,
    replaceCaptionSource,
    sampleCaptionCues,
    searchCaptionCues,
} = require('../../dist/model/recorded/caption/CaptionIndexDB');

test('字幕索引は trigram 検索・短語 LIKE・録画単位削除を扱う', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-c3-caption-'));
    const file = path.join(dir, 'caption-index.sqlite');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    initializeCaptionIndexDB(file);
    replaceCaptionCues(
        11,
        [
            { positionMs: 1000, text: '銀河鉄道の夜です' },
            { positionMs: 2000, text: 'A" OR * はただの字幕です' },
        ],
        file,
    );
    replaceCaptionCues(12, [{ positionMs: 500, text: '銀河鉄道が走る' }], file);
    replaceCaptionSource(11, 'transcription', [{ positionMs: 1250, text: '銀河鉄道の音声' }], file);
    replaceCaptionSource(11, 'ocr', [{ positionMs: 1500, text: '銀河鉄道のテロップ' }], file);

    assert.deepEqual(sampleCaptionCues(11, 100, 10, file), [
        { positionMs: 1000, text: '銀河鉄道の夜です' },
        { positionMs: 2000, text: 'A" OR * はただの字幕です' },
    ]);
    assert.deepEqual(sampleCaptionCues(12, 3, 10, file), [{ positionMs: 500, text: '銀河鉄' }]);
    assert.deepEqual(sampleCaptionCues(99, 100, 10, file), []);

    assert.deepEqual(searchCaptionCues('銀河鉄', { limit: 10 }, file), [
        { recordedId: 11, positionMs: 1000, text: '銀河鉄道の夜です', source: 'subtitle' },
        { recordedId: 11, positionMs: 1250, text: '銀河鉄道の音声', source: 'transcription' },
        { recordedId: 11, positionMs: 1500, text: '銀河鉄道のテロップ', source: 'ocr' },
        { recordedId: 12, positionMs: 500, text: '銀河鉄道が走る', source: 'subtitle' },
    ]);
    assert.deepEqual(searchCaptionCues('夜', { recordedId: 11, limit: 10 }, file), [
        { recordedId: 11, positionMs: 1000, text: '銀河鉄道の夜です', source: 'subtitle' },
    ]);
    assert.deepEqual(searchCaptionCues('" OR *', { limit: 10 }, file), [
        { recordedId: 11, positionMs: 2000, text: 'A" OR * はただの字幕です', source: 'subtitle' },
    ]);
    assert.equal(hasCaptionSource(11, 'subtitle', file), true);
    assert.equal(hasCaptionSource(11, 'transcription', file), true);
    assert.equal(hasCaptionSource(11, 'ocr', file), true);
    assert.equal(hasCaptionSource(99, 'ocr', file), false);

    // C3 再索引は字幕だけを置き換え、D1 / D2 の行を残す。
    replaceCaptionCues(11, [{ positionMs: 10, text: '新しい字幕' }], file);
    assert.equal(hasCaptionSource(11, 'transcription', file), true);
    assert.equal(hasCaptionSource(11, 'ocr', file), true);

    deleteCaptionCues(11, file);
    assert.deepEqual(searchCaptionCues('銀河鉄', { limit: 10 }, file), [
        { recordedId: 12, positionMs: 500, text: '銀河鉄道が走る', source: 'subtitle' },
    ]);
});

test('既存 caption-index.sqlite の行は subtitle 由来として後方互換移行される', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-c3-caption-legacy-'));
    const file = path.join(dir, 'caption-index.sqlite');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const Database = require('better-sqlite3');
    const db = new Database(file);
    db.exec(`
        CREATE TABLE caption (recordedId INTEGER NOT NULL, positionMs INTEGER NOT NULL, text TEXT NOT NULL);
        CREATE INDEX caption_recordedId_positionMs ON caption(recordedId, positionMs);
        CREATE VIRTUAL TABLE caption_fts USING fts5(text, content='caption', content_rowid='rowid', tokenize='trigram');
        CREATE TRIGGER caption_ai AFTER INSERT ON caption BEGIN
            INSERT INTO caption_fts(rowid, text) VALUES (new.rowid, new.text);
        END;
        CREATE TRIGGER caption_ad AFTER DELETE ON caption BEGIN
            INSERT INTO caption_fts(caption_fts, rowid, text) VALUES('delete', old.rowid, old.text);
        END;
        CREATE TRIGGER caption_au AFTER UPDATE ON caption BEGIN
            INSERT INTO caption_fts(caption_fts, rowid, text) VALUES('delete', old.rowid, old.text);
            INSERT INTO caption_fts(rowid, text) VALUES (new.rowid, new.text);
        END;
        INSERT INTO caption(recordedId, positionMs, text) VALUES (21, 900, '旧字幕の検索語');
    `);
    db.close();

    initializeCaptionIndexDB(file);
    assert.deepEqual(searchCaptionCues('検索語', { limit: 10 }, file), [
        { recordedId: 21, positionMs: 900, text: '旧字幕の検索語', source: 'subtitle' },
    ]);
});
