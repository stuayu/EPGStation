'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { DataSource } = require('typeorm');
const EpisodeWatchState = require('../../dist/db/entities/EpisodeWatchState').default;
const EpisodeWatchStateDB = require('../../dist/model/db/EpisodeWatchStateDB').default;

test('実 SQLite の並行匿名 upsert は話数ごとに共有行を1件だけ残す', async () => {
    const ds = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [EpisodeWatchState],
        synchronize: true,
        logging: false,
    });
    await ds.initialize();
    try {
        const db = new EpisodeWatchStateDB({ getConnection: async () => ds });
        await Promise.all([
            db.upsertManual({ episodeId: 50, userId: null, status: 'watched', now: 100 }),
            db.upsertManual({ episodeId: 50, userId: null, status: 'unwatched', now: 200 }),
            db.upsertManual({ episodeId: 50, userId: 7, status: 'watched', now: 150 }),
            db.upsertManual({ episodeId: 50, userId: 8, status: 'unwatched', now: 175 }),
        ]);

        const rows = await ds
            .getRepository(EpisodeWatchState)
            .find({ where: { episodeId: 50 }, order: { userId: 'ASC' } });
        assert.equal(rows.length, 3);
        assert.deepEqual(
            rows.map(row => [row.userId, row.ownerKey]),
            [
                [null, ''],
                [7, '7'],
                [8, '8'],
            ],
        );
        assert.ok(rows.every(row => row.manual === true));
        const anonymous = rows[0];
        assert.equal(anonymous.updatedAt === 100 || anonymous.updatedAt === 200, true);
        assert.equal(anonymous.status, anonymous.updatedAt === 100 ? 'watched' : 'unwatched');
    } finally {
        await ds.destroy();
    }
});

test('SQLite migration keeps the newest anonymous row, preserves per-user rows, and survives down/up', async () => {
    const Migration =
        require('../../dist/db/migrations/sqlite/1794900000000-UniqueEpisodeWatchOwner').UniqueEpisodeWatchOwner1794900000000;
    const ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', logging: false });
    await ds.initialize();
    const migration = new Migration();
    const queryRunner = ds.createQueryRunner();
    try {
        await queryRunner.query(
            'CREATE TABLE episode_watch_state (id INTEGER PRIMARY KEY AUTOINCREMENT, episodeId INTEGER NOT NULL, userId INTEGER NULL, status TEXT NOT NULL, manual BOOLEAN NOT NULL DEFAULT 1, updatedAt BIGINT NOT NULL)',
        );
        await queryRunner.query(
            'CREATE UNIQUE INDEX IDX_episode_watch_state_episode_user ON episode_watch_state (episodeId, userId)',
        );
        await queryRunner.query(
            'INSERT INTO episode_watch_state (id, episodeId, userId, status, updatedAt) VALUES (1, 50, NULL, ?, 100), (2, 50, NULL, ?, 200), (3, 50, NULL, ?, 200), (4, 50, 7, ?, 100), (5, 50, 8, ?, 100)',
            ['watched', 'unwatched', 'watched', 'unwatched', 'watched'],
        );

        await migration.up(queryRunner);
        let rows = await queryRunner.query(
            'SELECT id, userId, ownerKey, status, updatedAt FROM episode_watch_state WHERE episodeId = 50 ORDER BY id',
        );
        assert.deepEqual(
            rows.map(row => [row.id, row.userId, row.ownerKey, row.status]),
            [
                [3, null, '', 'watched'],
                [4, 7, '7', 'unwatched'],
                [5, 8, '8', 'watched'],
            ],
        );

        await migration.down(queryRunner);
        let columns = await queryRunner.query('PRAGMA table_info(episode_watch_state)');
        assert.equal(
            columns.some(column => column.name === 'ownerKey'),
            false,
        );
        await queryRunner.query(
            'INSERT INTO episode_watch_state (episodeId, userId, status, updatedAt) VALUES (50, NULL, ?, 300)',
            ['unwatched'],
        );
        await migration.up(queryRunner);
        rows = await queryRunner.query(
            'SELECT userId, ownerKey, status, updatedAt FROM episode_watch_state WHERE episodeId = 50 ORDER BY userId, updatedAt',
        );
        assert.deepEqual(
            rows.map(row => [row.userId, row.ownerKey, row.status, row.updatedAt]),
            [
                [null, '', 'unwatched', 300],
                [7, '7', 'unwatched', 100],
                [8, '8', 'watched', 100],
            ],
        );
    } finally {
        await queryRunner.release();
        await ds.destroy();
    }
});
