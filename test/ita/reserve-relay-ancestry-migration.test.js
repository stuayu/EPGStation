'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { DataSource } = require('typeorm');
const Reserve = require('../../dist/db/entities/Reserve').default;
const { AddReserveRelayAncestry1797600000000: SQLiteMigration } = require('../../dist/db/migrations/sqlite/1797600000000-AddReserveRelayAncestry');
const { AddReserveRelayAncestry1797600000000: MySQLMigration } = require('../../dist/db/migrations/mysql/1797600000000-AddReserveRelayAncestry');
const { buildRelayAncestry } = require('../../dist/model/operator/recording/EventRelayAncestry');

test('SQLite migration preserves existing reservation on up/down/up', async t => {
    const ds = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
    await ds.initialize();
    t.after(() => ds.destroy());
    const runner = ds.createQueryRunner();
    t.after(() => runner.release());
    await runner.query('CREATE TABLE reserve (id INTEGER PRIMARY KEY, programId BIGINT)');
    await runner.query('INSERT INTO reserve (id, programId) VALUES (1, 200)');
    const migration = new SQLiteMigration();
    await migration.up(runner);
    assert.deepEqual(await runner.query('SELECT * FROM reserve'), [{ id: 1, programId: 200, relayAncestorProgramIds: null }]);
    await runner.query('UPDATE reserve SET relayAncestorProgramIds = ? WHERE id = 1', ['[100]']);
    assert.deepEqual(await runner.query('SELECT * FROM reserve'), [{ id: 1, programId: 200, relayAncestorProgramIds: '[100]' }]);
    await migration.down(runner);
    assert.deepEqual(await runner.query('SELECT * FROM reserve'), [{ id: 1, programId: 200 }]);
    await migration.up(runner);
    assert.deepEqual(await runner.query('SELECT * FROM reserve'), [{ id: 1, programId: 200, relayAncestorProgramIds: null }]);
});

test('MySQL migration uses same version and adds/drops only the nullable lineage column', async () => {
    assert.equal(MySQLMigration.name, SQLiteMigration.name);
    const sql = [];
    const runner = { query: async statement => { sql.push(statement); } };
    const migration = new MySQLMigration();
    await migration.up(runner);
    await migration.down(runner);
    assert.deepEqual(sql, [
        'ALTER TABLE `reserve` ADD `relayAncestorProgramIds` text NULL',
        'ALTER TABLE `reserve` DROP COLUMN `relayAncestorProgramIds`',
    ]);
});

test('lineage survives actual ORM persistence and reading', async t => {
    const ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [Reserve], synchronize: true });
    await ds.initialize();
    t.after(() => ds.destroy());
    const repo = ds.getRepository(Reserve);
    const saved = await repo.save({
        updateTime: 1, channelId: 10, channel: 'test', channelType: 'GR',
        startAt: 1000, endAt: 2000, programId: 300,
        isEventRelay: true, relayAncestorProgramIds: '[100,200]',
    });
    const row = await repo.findOneByOrFail({ id: saved.id });
    assert.equal(row.relayAncestorProgramIds, '[100,200]');
    assert.equal(buildRelayAncestry(row, 100), null);
    assert.equal(buildRelayAncestry(row, 400), '[100,200,300]');
});

test('PostgreSQL compatibility migration adds only the nullable lineage field', async () => {
    const {AddReserveRelayAncestry1797600000000: PostgresMigration}=require('../../dist/db/migrations/postgres/1797600000000-AddReserveRelayAncestry');
    const sql=[];
    const runner={query:async statement=>sql.push(statement)};
    assert.equal(PostgresMigration.name,SQLiteMigration.name);
    const m=new PostgresMigration();
    await m.up(runner);await m.down(runner);
    assert.deepEqual(sql,['ALTER TABLE "reserve" ADD COLUMN "relayAncestorProgramIds" text',
        'ALTER TABLE "reserve" DROP COLUMN "relayAncestorProgramIds"']);
});
