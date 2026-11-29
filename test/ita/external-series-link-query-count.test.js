'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { DataSource, MoreThan } = require('typeorm');
const entities = Object.fromEntries(
    [
        'ExternalDevice',
        'ExternalItem',
        'ExternalSeriesLink',
        'Series',
        'SeriesBroadcast',
        'SeriesEpisode',
        'Channel',
    ].map(name => [name, require(`../../dist/db/entities/${name}`).default]),
);
const Model = require('../../dist/model/dlna/series/ExternalSeriesLinkModel').default;
const Store = require('../../dist/model/db/ExternalSeriesLinkDB').default;

test('501件をページ単位で照会し再照合の同値書込みを避ける', async () => {
    let count = 0;
    const logger = {
        logQuery: () => count++,
        logQueryError() {},
        logQuerySlow() {},
        logSchemaBuild() {},
        logMigration() {},
        log() {},
    };
    const db = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: Object.values(entities),
        synchronize: true,
        logging: ['query'],
        logger,
    });
    await db.initialize();
    try {
        await db.query('PRAGMA foreign_keys = OFF');
        await db.query(
            "INSERT INTO series (id, title, normalizedTitle, createdAt, updatedAt) VALUES (1, '作品', '作品', 1, 1)",
        );
        await db.query(
            "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<501) INSERT INTO external_item (id, deviceId, objectId, parentId, kind, title, metadata, resources, durationSec, lastSeenSyncId, stale, updatedAt) SELECT x,1,CAST(x AS TEXT),'0','item','作品','{}','[]',60,1,0,1 FROM n",
        );
        const op = { getConnection: async () => db };
        const store = new Store(op);
        const model = new Model(op, store, { getLogger: () => ({ system: { warn() {} } }) });
        count = 0;
        // 修正前の処理と同じ SELECT / INSERT を実行し、同じ DB で基準値を測る。
        await db.getRepository(entities.Channel).find();
        let lastId = 0;
        for (;;) {
            const page = await db.getRepository(entities.ExternalItem).find({
                where: { deviceId: 1, kind: 'item', stale: false, id: MoreThan(lastId) },
                order: { id: 'ASC' },
                take: 500,
            });
            if (!page.length) break;
            for (const item of page) {
                lastId = item.id;
                await store.findByExternalItemId(item.id);
                const matches = await db.getRepository(entities.Series).find({ where: { normalizedTitle: '作品' } });
                await store.saveAuto(
                    {
                        externalItemId: item.id,
                        seriesId: matches[0].id,
                        episodeId: null,
                        matchMethod: 'title',
                        confidence: 0.85,
                        sourceHash: 'x',
                    },
                    1,
                );
            }
        }
        const before = count;
        await db.query('DELETE FROM external_series_link');
        count = 0;
        await model.linkDevice(1);
        const after = count;
        assert.equal(await db.getRepository(entities.ExternalSeriesLink).count(), 501);
        assert.ok(after < before / 2, `${before} -> ${after}`);
        count = 0;
        await model.linkDevice(1);
        assert.equal(await db.getRepository(entities.ExternalSeriesLink).count(), 501);
        console.log(`501件 SQL: 修正前 ${before}, 修正後 ${after}, 再照合 ${count - 1}`);
    } finally {
        await db.destroy();
    }
});
