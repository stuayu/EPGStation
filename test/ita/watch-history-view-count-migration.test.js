'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { WatchHistoryViewCount1798700100000 } = require('../../dist/db/migrations/sqlite/1798700100000-WatchHistoryViewCount');

test('視聴完了回数の sqlite migration は完了行だけ 1 にし、up/down できる', async () => {
    const statements = [];
    const migration = new WatchHistoryViewCount1798700100000();
    const runner = {
        addColumn: async (table, column) => statements.push(`ALTER TABLE "${table}" ADD "${column.name}" integer NOT NULL DEFAULT 0`),
        dropColumn: async (table, column) => statements.push(`ALTER TABLE "${table}" DROP COLUMN "${column}"`),
        query: async sql => statements.push(sql),
    };
    await migration.up(runner);
    const up = statements.splice(0);
    await migration.down(runner);
    const down = statements.splice(0);
    const script = String.raw`
import json, sqlite3, sys
p=json.load(sys.stdin); db=sqlite3.connect(':memory:')
db.execute('CREATE TABLE watch_history (id integer primary key, status text not null default "unwatched")')
db.execute("INSERT INTO watch_history (id, status) VALUES (1, 'watched'), (2, 'watching')")
for sql in p['up']: db.execute(sql)
assert db.execute('SELECT id, viewCount FROM watch_history ORDER BY id').fetchall() == [(1, 1), (2, 0)]
for sql in p['down']: db.execute(sql)
assert [r[1] for r in db.execute('PRAGMA table_info(watch_history)')] == ['id', 'status']
`;
    const result = spawnSync('python3', ['-I', '-c', script], { input: JSON.stringify({ up, down }), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
});
