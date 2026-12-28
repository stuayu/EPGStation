'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { DataSource } = require('typeorm');
const { RecordedServiceSelection1798600000000 } = require('../../dist/db/migrations/sqlite/1798600000000-RecordedServiceSelection');

test('録画済みサービス情報 migration は既存録画を通常録画のまま残し up/down できる', async () => {
    const statements = [];
    const migration = new RecordedServiceSelection1798600000000();
    const runner = {
        addColumn: async (table, column) => {
            const notNull = column.isNullable === true ? '' : ' NOT NULL';
            const defaultValue = column.default === false ? ' DEFAULT 0' : '';
            statements.push(`ALTER TABLE "${table}" ADD "${column.name}" ${column.type}${notNull}${defaultValue}`);
        },
        dropColumn: async (table, column) => statements.push(`ALTER TABLE "${table}" DROP COLUMN "${column}"`),
        query: async sql => {
            if (sql.startsWith('SELECT name, sql FROM sqlite_master')) return [];
            statements.push(sql);
            return [];
        },
    };
    await migration.up(runner);
    const up = statements.splice(0);
    await migration.down(runner);
    const down = statements.splice(0);
    const script = String.raw`
import json, sqlite3, sys
p=json.load(sys.stdin); db=sqlite3.connect(':memory:')
db.execute('CREATE TABLE recorded (id integer primary key, channelId integer not null)')
db.execute('INSERT INTO recorded VALUES (1, 1234)')
for sql in p['up']: db.execute(sql)
assert db.execute('SELECT recordAllServices, recordedServiceId FROM recorded WHERE id=1').fetchone() == (0, None)
db.execute('INSERT INTO recorded (id,channelId,recordAllServices,recordedServiceId) VALUES (2,1234,1,1024)')
assert db.execute('SELECT recordAllServices, recordedServiceId FROM recorded WHERE id=2').fetchone() == (1, 1024)
for sql in p['down']: db.execute(sql)
assert [r[1] for r in db.execute('PRAGMA table_info(recorded)')] == ['id','channelId']
`;
    const result = spawnSync('python3', ['-c', script], { input: JSON.stringify({ up, down }), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
});

test('sqlite metadata rollback preserves pre-existing recorded triggers', async () => {
    const ds = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
    await ds.initialize();
    try {
        await ds.query('CREATE TABLE recorded (id integer primary key, channelId integer not null)');
        await ds.query("CREATE TRIGGER auto_encode_hold_recorded BEFORE DELETE ON recorded BEGIN SELECT RAISE(ABORT,'held'); END");
        await ds.query('INSERT INTO recorded (id, channelId) VALUES (1, 1234)');
        const migration = new RecordedServiceSelection1798600000000();
        const runner = ds.createQueryRunner();
        await migration.up(runner);
        await migration.down(runner);
        const triggers = await ds.query("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'recorded'");
        assert.deepEqual(triggers.map(row => row.name), ['auto_encode_hold_recorded']);
        await assert.rejects(ds.query('DELETE FROM recorded WHERE id = 1'), /held/);
    } finally {
        await ds.destroy();
    }
});
