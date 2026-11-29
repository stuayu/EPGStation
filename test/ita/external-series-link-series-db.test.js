'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { DataSource } = require('typeorm');
const SeriesDB = require('../../dist/model/db/SeriesDB').default;
const root = path.join(__dirname, '../../dist/db');

async function withDB(fn) {
    const ds = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [path.join(root, 'entities/**/*.js')],
        migrations: [path.join(root, 'migrations/sqlite/*.js')],
    });
    await ds.initialize();
    try {
        await ds.runMigrations();
        await ds.query('PRAGMA foreign_keys = OFF');
        const db = new SeriesDB({ getConnection: async () => ds }, { getLogger: () => ({ system: { error() {} } }) });
        await fn(ds, db);
    } finally {
        await ds.destroy();
    }
}
async function makeSeries(db, title) {
    return db.createSeries({ title, normalizedTitle: title, preferredChannelId: null, createdAt: 1, updatedAt: 1 });
}
async function makeEpisode(db, seriesId, episodeNumber) {
    return db.createEpisode({
        seriesId,
        seasonNumber: 1,
        episodeNumber,
        episodeLabel: null,
        title: null,
        airedAt: null,
        createdAt: 1,
        updatedAt: 1,
    });
}
async function addLink(ds, item, series, episode, locked) {
    await ds.query(
        `INSERT INTO external_series_link (externalItemId, seriesId, episodeId, matchMethod, confidence, manualLock, sourceHash, createdAt, updatedAt) VALUES (?, ?, ?, 'title', 0.85, ?, 'hash', 1, 1)`,
        [item, series, episode, locked],
    );
}

test('シリーズ統合時に外部リンクと手動ロックを移し話数を対応付ける', async () =>
    withDB(async (ds, db) => {
        const from = await makeSeries(db, 'from');
        const to = await makeSeries(db, 'to');
        const sourceEp = await makeEpisode(db, from.id, 3);
        const targetEp = await makeEpisode(db, to.id, 3);
        await addLink(ds, 1, from.id, sourceEp.id, 1);
        await addLink(ds, 2, from.id, 99999, 0);
        await db.mergeSeries(from.id, to.id);
        const rows = await ds.query(
            'SELECT seriesId, episodeId, manualLock FROM external_series_link ORDER BY externalItemId',
        );
        assert.deepEqual(rows, [
            { seriesId: to.id, episodeId: targetEp.id, manualLock: 1 },
            { seriesId: to.id, episodeId: null, manualLock: 0 },
        ]);
    }));

test('シリーズ削除は手動ロックのある作品を保護し自動リンクを削除する', async () =>
    withDB(async (ds, db) => {
        const locked = await makeSeries(db, 'locked');
        const automatic = await makeSeries(db, 'automatic');
        await addLink(ds, 1, locked.id, null, 1);
        await addLink(ds, 2, automatic.id, null, 0);
        assert.equal(await db.deleteSeriesByIds([locked.id, automatic.id]), 1);
        assert.deepEqual(await ds.query('SELECT seriesId, manualLock FROM external_series_link'), [
            { seriesId: locked.id, manualLock: 1 },
        ]);
        assert.ok(await db.getSeries(locked.id));
        assert.equal(await db.getSeries(automatic.id), null);
    }));

test('シリーズと話数の全件リストアで外部リンクの参照切れを防ぐ', async () =>
    withDB(async (ds, db) => {
        const kept = await makeSeries(db, 'kept');
        const removed = await makeSeries(db, 'removed');
        const ep = await makeEpisode(db, kept.id, 1);
        await addLink(ds, 1, kept.id, ep.id, 1);
        await addLink(ds, 2, removed.id, null, 0);
        await db.restoreSeries([kept]);
        assert.deepEqual(await ds.query('SELECT seriesId FROM external_series_link'), []);
        await addLink(ds, 1, kept.id, ep.id, 1);
        await db.restoreEpisodes([]);
        assert.deepEqual(await ds.query('SELECT seriesId, episodeId, manualLock FROM external_series_link'), [
            { seriesId: kept.id, episodeId: null, manualLock: 1 },
        ]);
    }));
