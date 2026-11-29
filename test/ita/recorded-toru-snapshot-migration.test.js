'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { DataSource } = require('typeorm');
const { AddRecordedToruSnapshot1794700000000 } = require('../../dist/db/migrations/sqlite/1794700000000-AddRecordedToruSnapshot');
const { AddRecordedToruSnapshot1794700020000 } = require('../../dist/db/migrations/mysql/1794700020000-AddRecordedToruSnapshot');
const { AddRecordedToruSnapshot1794700010000 } = require('../../dist/db/migrations/postgres/1794700010000-AddRecordedToruSnapshot');

test('録画トル数の MySQL migration は nullable 列を追加・削除する', async () => {
    const statements = [];
    const migration = new AddRecordedToruSnapshot1794700020000();
    const runner = { query: async sql => statements.push(sql) };
    await migration.up(runner);
    assert.equal(statements.length, 3);
    assert.match(statements[0], /ADD `toruCount` int NULL/);
    assert.match(statements[2], /ADD `toruCapturedAt` bigint NULL/);
    statements.length = 0;
    await migration.down(runner);
    assert.equal(statements.length, 3);
    assert.match(statements[0], /DROP COLUMN `toruCapturedAt`/);
});

test('録画トル数の PostgreSQL migration は対応する nullable 列 SQL を発行する', async () => {
    const statements = [];
    const migration = new AddRecordedToruSnapshot1794700010000();
    const runner = { query: async sql => statements.push(sql) };
    await migration.up(runner);
    assert.deepEqual(statements, [
        'ALTER TABLE "recorded" ADD COLUMN "toruCount" integer',
        'ALTER TABLE "recorded" ADD COLUMN "toruHighlightBase" integer',
        'ALTER TABLE "recorded" ADD COLUMN "toruCapturedAt" bigint',
    ]);
    statements.length = 0;
    await migration.down(runner);
    assert.deepEqual(statements, [
        'ALTER TABLE "recorded" DROP COLUMN "toruCapturedAt"',
        'ALTER TABLE "recorded" DROP COLUMN "toruHighlightBase"',
        'ALTER TABLE "recorded" DROP COLUMN "toruCount"',
    ]);
});

test('録画トル数 SQLite migration は既存行を null のまま保ち、up/down/up できる', async () => {
    const source = await new DataSource({ type: 'better-sqlite3', database: ':memory:' }).initialize();
    const runner = source.createQueryRunner();
    const migration = new AddRecordedToruSnapshot1794700000000();
    try {
        await runner.query('CREATE TABLE recorded (id integer PRIMARY KEY, name text)');
        await runner.query("INSERT INTO recorded (id, name) VALUES (1, 'old')");
        await migration.up(runner);
        let columns = await runner.query('PRAGMA table_info(recorded)');
        assert.deepEqual(columns.filter(c => c.name.startsWith('toru')).map(c => c.name), ['toruCount', 'toruHighlightBase', 'toruCapturedAt']);
        assert.equal((await runner.query('SELECT toruCount, toruHighlightBase, toruCapturedAt FROM recorded WHERE id = 1'))[0].toruCount, null);
        await runner.query('INSERT INTO recorded (id, name, toruCount, toruHighlightBase, toruCapturedAt) VALUES (2, \'zero\', 0, 0, 123)');
        assert.equal((await runner.query('SELECT toruCount FROM recorded WHERE id = 2'))[0].toruCount, 0);
        await migration.down(runner);
        columns = await runner.query('PRAGMA table_info(recorded)');
        assert.equal(columns.some(c => c.name.startsWith('toru')), false);
        await migration.up(runner);
    } finally {
        await runner.release();
        await source.destroy();
    }
});
