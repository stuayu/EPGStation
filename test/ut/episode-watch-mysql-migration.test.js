'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const Migration =
    require('../../dist/db/migrations/mysql/1794900020000-UniqueEpisodeWatchOwner').UniqueEpisodeWatchOwner1794900020000;

function createRunner({ ownerKey = false, indexes = ['IDX_episode_watch_state_episode_user'] } = {}) {
    const columns = new Set(ownerKey ? ['ownerKey'] : []);
    const indexNames = new Set(indexes);
    const statements = [];
    return {
        statements,
        async hasColumn(_table, column) {
            return columns.has(column);
        },
        async getTable() {
            return { indices: [...indexNames].map(name => ({ name })) };
        },
        async query(sql) {
            statements.push(sql);
            if (/ADD COLUMN.*ownerKey/.test(sql)) columns.add('ownerKey');
            if (/DROP COLUMN.*ownerKey/.test(sql)) columns.delete('ownerKey');
            const dropIndex = /DROP INDEX \x60([^\x60]+)\x60/.exec(sql);
            if (dropIndex) indexNames.delete(dropIndex[1]);
            const createIndex = /CREATE UNIQUE INDEX \x60([^\x60]+)\x60/.exec(sql);
            if (createIndex) indexNames.add(createIndex[1]);
            return [];
        },
    };
}

test('MySQL migration deduplicates before unique index switch and resumes after implicit DDL commit', async () => {
    const migration = new Migration();
    const runner = createRunner({ ownerKey: true });
    await migration.up(runner);

    const ownerIndex = runner.statements.findIndex(sql =>
        /CREATE UNIQUE INDEX \x60IDX_episode_watch_state_episode_owner\x60/.test(sql),
    );
    const oldIndex = runner.statements.findIndex(sql =>
        /DROP INDEX \x60IDX_episode_watch_state_episode_user\x60/.test(sql),
    );
    assert.ok(runner.statements.some(sql => /DELETE older/.test(sql)));
    assert.ok(runner.statements.some(sql => /CAST\(.*userId.*AS CHAR\)/.test(sql)));
    assert.ok(ownerIndex >= 0);
    assert.ok(oldIndex > ownerIndex);
    assert.equal(
        runner.statements.some(sql => /ADD COLUMN.*ownerKey/.test(sql)),
        false,
    );
    assert.deepEqual([...new Set(runner.statements)], runner.statements);
});

test('MySQL migration down and subsequent up tolerate already-applied schema steps', async () => {
    const migration = new Migration();
    const runner = createRunner({ ownerKey: true, indexes: ['IDX_episode_watch_state_episode_owner'] });
    await migration.down(runner);
    assert.ok(runner.statements.some(sql => /DROP INDEX \x60IDX_episode_watch_state_episode_owner\x60/.test(sql)));
    assert.ok(runner.statements.some(sql => /DROP COLUMN \x60ownerKey\x60/.test(sql)));
    assert.ok(
        runner.statements.some(sql => /CREATE UNIQUE INDEX \x60IDX_episode_watch_state_episode_user\x60/.test(sql)),
    );

    runner.statements.length = 0;
    await migration.up(runner);
    assert.ok(runner.statements.some(sql => /ADD COLUMN.*ownerKey/.test(sql)));
    assert.ok(
        runner.statements.some(sql => /CREATE UNIQUE INDEX \x60IDX_episode_watch_state_episode_owner\x60/.test(sql)),
    );
});
