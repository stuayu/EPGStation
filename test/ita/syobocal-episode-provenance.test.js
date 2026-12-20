'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { DataSource } = require('typeorm');
const Series = require('../../dist/db/entities/Series').default;
const Episode = require('../../dist/db/entities/SeriesEpisode').default;
const Broadcast = require('../../dist/db/entities/SeriesBroadcast').default;
const Link = require('../../dist/db/entities/RecordedSeriesLink').default;
const SourceTitle = require('../../dist/db/entities/SyobocalTitle').default;
const SourceAlias = require('../../dist/db/entities/SyobocalTitleAlias').default;
const SourceEpisode = require('../../dist/db/entities/SyobocalTitleEpisode').default;
const SeriesDB = require('../../dist/model/db/SeriesDB').default;
const DictionaryDB = require('../../dist/model/db/SyobocalTitleDB').default;
const { SeriesEpisodeSyobocalTitleProof1797500070000: Migration } =
    require('../../dist/db/migrations/sqlite/1797500070000-SeriesEpisodeSyobocalTitleProof');

test('late subtitle changes follow proven copies without overwriting manual or legacy titles', async () => {
    const db = await new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [Series, Episode, Broadcast, Link, SourceTitle, SourceAlias, SourceEpisode],
        migrations: [Migration],
    }).initialize();
    try {
        await db.synchronize();
        const runner = db.createQueryRunner();
        await runner.dropIndex('series_episode', 'IDX_series_episode_syobocal_title');
        await runner.dropColumn('series_episode', 'titleSyobocalKey');
        const work = await db.getRepository(Series).save({ title: '合成番組1', normalizedTitle: 'fixture1', syobocalTid: 765, createdAt: 1, updatedAt: 1 });
        const legacy = await db.getRepository(Series).save({ title: '合成番組2', normalizedTitle: 'fixture2', syobocalTid: 765, createdAt: 1, updatedAt: 1 });
        await runner.query('INSERT INTO series_episode (seriesId, seasonNumber, episodeNumber, title, createdAt, updatedAt) VALUES (?,?,?,?,?,?)',
            [legacy.id, 1, 1, '仮題', 1, 1]);
        await runner.release();
        assert.equal((await db.runMigrations()).length, 1);

        const app = new SeriesDB({ getConnection: async () => db }, { getLogger: () => ({}) });
        const dictionary = new DictionaryDB({ getConnection: async () => db });
        const ep = await app.createEpisode({
            seriesId: work.id, seasonNumber: 1, episodeNumber: 1, episodeLabel: '#1',
            title: null, airedAt: null, createdAt: 1, updatedAt: 1,
        });
        const fixtures = (subTitle, lastUpdate, updatedAt) => [{
            title: { tid: 765, title: '合成番組', lookupKey: 'fixture', shortTitle: null, titleYomi: null,
                titleEn: null, cat: null, firstYear: null, firstMonth: null, totalEpisodes: 1, lastUpdate, updatedAt },
            aliases: [],
            episodes: [{ tid: 765, episodeNumber: 1, subTitle, lookupKey: subTitle }],
        }];
        const proof = 'v1:765:1:1';
        await dictionary.bulkUpsert(fixtures('仮題', '2026-01-01 00:00:01', 1));
        await app.fillEpisodeMetadata(ep.id, { title: '仮題', titleSyobocalKey: proof }, 2);
        assert.equal((await app.findEpisodeById(ep.id)).titleSyobocalKey, proof);
        assert.equal((await app.findEpisode(legacy.id, 1, 1)).titleSyobocalKey, null);

        await db.query("CREATE TRIGGER reject_title BEFORE UPDATE ON series_episode WHEN NEW.title = '失敗用' BEGIN SELECT RAISE(ABORT,'fixture rejection'); END");
        await assert.rejects(dictionary.bulkUpsert(fixtures('失敗用', '2026-01-01 00:00:03', 3)), /fixture rejection/);
        assert.equal((await dictionary.listEpisodes(765))[0].subTitle, '仮題');
        assert.equal((await app.findEpisodeById(ep.id)).title, '仮題');
        await db.query('DROP TRIGGER reject_title');

        await dictionary.bulkUpsert(fixtures('確定題', '2026-01-01 00:00:03', 3));
        assert.equal((await app.findEpisodeById(ep.id)).title, '確定題');
        await dictionary.bulkUpsert(fixtures('旧応答', '2026-01-01 00:00:02', 4));
        await dictionary.bulkUpsert(fixtures('   ', '2026-01-01 00:00:04', 5));
        assert.equal((await app.findEpisodeById(ep.id)).title, '確定題');
        assert.equal((await app.findEpisode(legacy.id, 1, 1)).title, '仮題');
        await db.getRepository(Link).save({
            recordedId: 10, seriesId: work.id, episodeId: ep.id, channelId: 1, broadcastId: null,
            matchMethod: 'manual', manualLock: true, createdAt: 1, updatedAt: 1,
        });
        await dictionary.bulkUpsert(fixtures('再訂正', '2026-01-01 00:00:05', 6));
        assert.equal((await app.findEpisodeById(ep.id)).title, '確定題');
        await db.undoLastMigration();
        assert.equal((await db.query('SELECT title FROM series_episode WHERE id = ?', [ep.id]))[0].title, '確定題');
    } finally {
        await db.destroy();
    }
});

// The normal parser keeps the first number when there are several. That is not source proof.
test('automatic source proof only accepts unambiguous single episodes', () => {
    const { hasOneExplicitEpisode } = require('../../dist/model/series/SyobocalEpisodeTitleProof');
    for (const title of ['架空の番組 ＃１', '架空の番組 第1話', 'Sample Episode 1']) {
        assert.equal(hasOneExplicitEpisode(title), true, title);
    }
    for (const title of ['架空の番組 #1 #2', '架空の番組 第1・2話', '架空の番組 #1〜2', '特別編 #1', '架空の番組']) {
        assert.equal(hasOneExplicitEpisode(title), false, title);
    }
});
