'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const Database = require('better-sqlite3');
const { AddQueryIndexes1797600140000 } = require('../../dist/db/migrations/sqlite/1797600140000-AddQueryIndexes');

const indexes = db =>
    db
        .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'IDX\\_%' ESCAPE '\\' ORDER BY name",
        )
        .all()
        .map(row => row.name);

test('検索用の索引migrationは行を保持して追加と削除ができる', async () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE program (id INTEGER PRIMARY KEY, channelId INTEGER, startAt INTEGER, endAt INTEGER)');
    db.exec(
        'CREATE TABLE recorded (id INTEGER PRIMARY KEY, channelId INTEGER, startAt INTEGER, ruleId INTEGER, programId INTEGER, reserveId INTEGER, isRecording INTEGER)',
    );
    db.exec('INSERT INTO program VALUES (1, 10, 100, 200)');
    const migration = new AddQueryIndexes1797600140000();
    const runner = { query: async sql => db.exec(sql) };

    await migration.up(runner);
    assert.equal(indexes(db).length, 9);
    const plan = db
        .prepare('EXPLAIN QUERY PLAN SELECT * FROM recorded ORDER BY startAt DESC LIMIT 24')
        .all()
        .map(row => row.detail)
        .join(' ');
    assert.match(plan, /IDX_recorded_startAt/);
    await migration.down(runner);
    assert.deepEqual(indexes(db), []);
    assert.equal(db.prepare('SELECT count(*) AS n FROM program').get().n, 1);
    db.close();
});

test('MariaDB用の索引migrationは途中で失敗しても再実行できる', async () => {
    const {
        AddQueryIndexes1797600140000: Mysql,
    } = require('../../dist/db/migrations/mysql/1797600140000-AddQueryIndexes');
    const indices = new Map();
    let failAt = 3;
    const runner = {
        getTable: async table => ({ indices: [...(indices.get(table) ?? [])].map(name => ({ name })) }),
        query: async sql => {
            const [, verb, name, table] = /^(CREATE|DROP) INDEX `(\w+)` ON `(\w+)`/.exec(sql);
            if (--failAt === 0) throw new Error('interrupted');
            const set = indices.get(table) ?? indices.set(table, new Set()).get(table);
            if (verb === 'CREATE') {
                assert.equal(set.has(name), false, `duplicate ${name}`);
                set.add(name);
            } else {
                assert.equal(set.delete(name), true, `missing ${name}`);
            }
        },
    };
    const migration = new Mysql();
    const count = () => [...indices.values()].reduce((n, set) => n + set.size, 0);

    await assert.rejects(migration.up(runner), /interrupted/);
    await migration.up(runner);
    assert.equal(count(), 9);
    failAt = 3;
    await assert.rejects(migration.down(runner), /interrupted/);
    await migration.down(runner);
    assert.equal(count(), 0);
});
