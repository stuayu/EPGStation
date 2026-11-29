'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const {
    AddExternalSeriesLink1794600000000,
} = require('../../dist/db/migrations/sqlite/1794600000000-AddExternalSeriesLink');

test('外部録画リンクの一意制約と削除連鎖を維持し up/down/up できる', async () => {
    const db = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
    await db.initialize();
    const q = db.createQueryRunner();
    const migration = new AddExternalSeriesLink1794600000000();
    try {
        await q.query('PRAGMA foreign_keys = ON');
        await q.query('CREATE TABLE external_item (id integer PRIMARY KEY)');
        await migration.up(q);
        await q.query('INSERT INTO external_item (id) VALUES (1)');
        const insert = `INSERT INTO external_series_link (externalItemId, seriesId, matchMethod, confidence, manualLock, sourceHash, createdAt, updatedAt) VALUES (1, 2, 'title', 0.85, 0, '${'a'.repeat(64)}', 1, 1)`;
        await q.query(insert);
        await assert.rejects(q.query(insert));
        await assert.rejects(
            q.query(
                `INSERT INTO external_series_link (externalItemId, seriesId, matchMethod, confidence, manualLock, sourceHash, createdAt, updatedAt) VALUES (999, 2, 'title', 0.85, 0, 'x', 1, 1)`,
            ),
        );
        await q.query('DELETE FROM external_item WHERE id = 1');
        assert.equal((await q.query('SELECT count(*) AS count FROM external_series_link'))[0].count, 0);
        await migration.down(q);
        await migration.up(q);
        assert.equal((await q.query('SELECT count(*) AS count FROM external_series_link'))[0].count, 0);
    } finally {
        await q.release();
        await db.destroy();
    }
});

test('DB 層は自動リンクの作成と更新を行い手動ロックを維持する', async () => {
    const ExternalSeriesLink = require('../../dist/db/entities/ExternalSeriesLink').default;
    const ExternalItem = require('../../dist/db/entities/ExternalItem').default;
    const ExternalDevice = require('../../dist/db/entities/ExternalDevice').default;
    const ExternalSeriesLinkDB = require('../../dist/model/db/ExternalSeriesLinkDB').default;
    const db = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [ExternalSeriesLink, ExternalItem, ExternalDevice],
    });
    await db.initialize();
    const q = db.createQueryRunner();
    try {
        await q.query('PRAGMA foreign_keys = ON');
        await q.query('CREATE TABLE external_item (id integer PRIMARY KEY)');
        await new AddExternalSeriesLink1794600000000().up(q);
        await q.query('INSERT INTO external_item (id) VALUES (1)');
        const store = new ExternalSeriesLinkDB({ getConnection: async () => db });
        const value = {
            externalItemId: 1,
            seriesId: 2,
            episodeId: null,
            matchMethod: 'title',
            confidence: 0.85,
            sourceHash: 'a'.repeat(64),
        };
        assert.equal(await store.findByExternalItemId(1), null);
        await store.saveAuto(value, 10);
        await store.saveAuto({ ...value, seriesId: 3 }, 20);
        let link = await store.findByExternalItemId(1);
        assert.equal(link.seriesId, 3);
        assert.equal(link.createdAt, 10);
        assert.equal(link.updatedAt, 20);
        await q.query('UPDATE external_series_link SET manualLock = 1 WHERE externalItemId = 1');
        await store.saveAuto({ ...value, seriesId: 4 }, 30);
        await store.deleteAuto(1);
        link = await store.findByExternalItemId(1);
        assert.equal(link.seriesId, 3);
        assert.equal(link.updatedAt, 20);
        await q.query('UPDATE external_series_link SET manualLock = 0 WHERE externalItemId = 1');
        await store.deleteAuto(1);
        assert.equal(await store.findByExternalItemId(1), null);
        await assert.rejects(store.saveAuto({ ...value, externalItemId: 999 }, 40));
    } finally {
        await q.release();
        await db.destroy();
    }
});
