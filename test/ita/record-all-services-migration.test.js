'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { RecordAllServices1798500000000 } = require('../../dist/db/migrations/sqlite/1798500000000-RecordAllServices');

test('全サービス録画の sqlite migration は既存予約とルールを false で保ち up/down できる', async () => {
    const statements = [];
    const migration = new RecordAllServices1798500000000();
    const runner = {
        addColumn: async (table, column) => statements.push(`ALTER TABLE "${table}" ADD "${column.name}" ${column.type} NOT NULL DEFAULT 0`),
        dropColumn: async (table, column) => statements.push(`ALTER TABLE "${table}" DROP COLUMN "${column}"`),
    };
    await migration.up(runner);
    const up = statements.splice(0);
    await migration.down(runner);
    const down = statements.splice(0);
    const script = String.raw`
import json, sqlite3, sys
p=json.load(sys.stdin); db=sqlite3.connect(':memory:')
db.execute('CREATE TABLE reserve (id integer primary key)'); db.execute('CREATE TABLE rule (id integer primary key)')
db.execute('INSERT INTO reserve VALUES (1)'); db.execute('INSERT INTO rule VALUES (2)')
for sql in p['up']: db.execute(sql)
assert db.execute('SELECT recordAllServices FROM reserve').fetchone() == (0,)
assert db.execute('SELECT recordAllServices FROM rule').fetchone() == (0,)
for sql in p['down']: db.execute(sql)
assert [r[1] for r in db.execute('PRAGMA table_info(reserve)')] == ['id']
assert [r[1] for r in db.execute('PRAGMA table_info(rule)')] == ['id']
`;
    const result = spawnSync('python3', ['-c', script], { input: JSON.stringify({ up, down }), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
});
