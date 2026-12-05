'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const {
    AddVideoFileImportStatus1794900000000,
} = require('../../dist/db/migrations/sqlite/1794900000000-AddVideoFileImportStatus');
const {
    AddVideoFileImportStatus1794900020000,
} = require('../../dist/db/migrations/mysql/1794900020000-AddVideoFileImportStatus');

test('sqlite migration adds importStatus / importStatusAt to video_file, keeps existing rows, and rolls back', async () => {
    const up = [];
    const down = [];
    const migration = new AddVideoFileImportStatus1794900000000();
    await migration.up({ query: async sql => up.push(sql) });
    await migration.down({ query: async sql => down.push(sql) });

    const python = String.raw`
import json, sqlite3, sys
payload=json.load(sys.stdin)
db=sqlite3.connect(':memory:')
# 既存の外部ファイル 1 件が入った旧版のテーブル
db.execute("CREATE TABLE video_file (id integer PRIMARY KEY NOT NULL, filePath text NOT NULL, isExternalFile boolean NOT NULL DEFAULT (0))")
db.execute("INSERT INTO video_file (id, filePath, isExternalFile) VALUES (1, 'a.ts', 1)")
for sql in payload['up']: db.execute(sql)
cols=[row[1] for row in db.execute("PRAGMA table_info('video_file')")]
assert 'importStatus' in cols and 'importStatusAt' in cols, cols
# 既存の行は、状態なし (正常) のまま残る
row=db.execute("SELECT filePath, importStatus, importStatusAt FROM video_file WHERE id = 1").fetchone()
assert row == ('a.ts', None, None), row
db.execute("UPDATE video_file SET importStatus = 'missing', importStatusAt = 1700000000000 WHERE id = 1")
assert db.execute("SELECT importStatus, importStatusAt FROM video_file WHERE id = 1").fetchone() == ('missing', 1700000000000)
for sql in payload['down']: db.execute(sql)
cols=[row[1] for row in db.execute("PRAGMA table_info('video_file')")]
assert 'importStatus' not in cols and 'importStatusAt' not in cols, cols
assert db.execute("SELECT filePath FROM video_file WHERE id = 1").fetchone() == ('a.ts',)
`;
    const result = spawnSync('python3', ['-c', python], { input: JSON.stringify({ up, down }), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
});

test('mysql migration adds nullable importStatus / importStatusAt and drops them on down', async () => {
    const up = [];
    const down = [];
    const migration = new AddVideoFileImportStatus1794900020000();
    await migration.up({ query: async sql => up.push(sql) });
    await migration.down({ query: async sql => down.push(sql) });

    assert.equal(up.length, 2);
    assert.match(up[0], /ALTER TABLE `video_file` ADD `importStatus` varchar\(16\) NULL/);
    assert.match(up[1], /ALTER TABLE `video_file` ADD `importStatusAt` bigint NULL/);
    assert.match(down[0], /DROP COLUMN `importStatusAt`/);
    assert.match(down[1], /DROP COLUMN `importStatus`/);
});
