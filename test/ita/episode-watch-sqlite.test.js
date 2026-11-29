'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DataSource } = require('typeorm');
const SeriesDB = require('../../dist/model/db/SeriesDB').default;
const SeriesBroadcastDB = require('../../dist/model/db/SeriesBroadcastDB').default;
const EpisodeWatchStateDB = require('../../dist/model/db/EpisodeWatchStateDB').default;
const EpisodeWatchApiModel = require('../../dist/model/api/series/EpisodeWatchApiModel').default;
const SeriesEpisodesApiModel = require('../../dist/model/api/series/SeriesEpisodesApiModel').default;
const VideoQualityInspectionDB = require('../../dist/model/db/VideoQualityInspectionDB').default;

const distDir = path.join(__dirname, '..', '..', 'dist');
const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error() {}, debug() {} } }) };

// 起動時の migrationsRun と同じ経路で、全マイグレーションを実 sqlite に流す
const createDataSource = database =>
    new DataSource({
        type: 'better-sqlite3',
        database,
        entities: [path.join(distDir, 'db', 'entities', '**', '*.js')],
        migrations: [path.join(distDir, 'db', 'migrations', 'sqlite', '*.js')],
        migrationsRun: false,
        synchronize: false,
        logging: false,
    });

async function hasTable(ds, name) {
    const rows = await ds.query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`, [name]);
    return rows.length > 0;
}

// recorded は NOT NULL 列が多いので、必須列へ型に応じた仮の値を入れて 1 行作る (series-broadcast-sqlite と同じ)
async function insertRecorded(ds, id, channelId, name, startAt) {
    const columns = await ds.query(`PRAGMA table_info("recorded")`);
    const values = { id, channelId, channelName: 'テスト局', name, startAt, endAt: startAt + 1800000 };
    const names = [];
    const params = [];
    for (const column of columns) {
        if (column.pk === 1) {
            names.push(`"${column.name}"`);
            params.push(id);
            continue;
        }
        if (Object.prototype.hasOwnProperty.call(values, column.name)) {
            names.push(`"${column.name}"`);
            params.push(values[column.name]);
            continue;
        }
        if (column.notnull === 1 && column.dflt_value === null) {
            names.push(`"${column.name}"`);
            params.push(/int|bigint|real|boolean|numeric/i.test(column.type) ? 0 : '');
        }
    }
    await ds.query(`INSERT INTO "recorded" (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`, params);
}

function link(recordedId, seriesId, episodeId, broadcastId, channelId) {
    return {
        recordedId,
        seriesId,
        channelId,
        episodeId,
        broadcastId,
        airType: 'first',
        matchMethod: 'syobocal',
        confidence: 0.98,
        manualLock: false,
        createdAt: 1,
        updatedAt: 1,
    };
}

async function insertWatch(ds, { videoFileId, recordedId, position, duration, status, updatedAt }) {
    await ds.query(
        'INSERT INTO watch_history (videoFileId, recordedId, userId, position, duration, status, updatedAt) VALUES (?, ?, NULL, ?, ?, ?, ?)',
        [videoFileId, recordedId, position, duration, status, updatedAt],
    );
}

test('episode_watch_state マイグレーションは全チェーンで適用・取り消し・再適用できる', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-episode-watch-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        assert.equal(await hasTable(ds, 'episode_watch_state'), true);
        // manual の既定値は 1 (手動設定の行は必ず true)
        await ds.query('INSERT INTO episode_watch_state (episodeId, userId, status, updatedAt) VALUES (1, NULL, ?, 1)', ['watched']);
        const [row] = await ds.query('SELECT manual FROM episode_watch_state');
        assert.equal(Number(row.manual), 1);

        // 後から追加されたマイグレーションも含め、対象が取り消されるまで新しい順に戻す
        while (await hasTable(ds, 'episode_watch_state')) {
            await ds.undoLastMigration();
        }
        assert.equal(await hasTable(ds, 'episode_watch_state'), false);

        await ds.runMigrations();
        assert.equal(await hasTable(ds, 'episode_watch_state'), true);
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('実 SQLite で話数の視聴状態 (集約・手動設定・利用者分離) が一貫して動く', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-episode-watch-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        const op = { getConnection: async () => ds };
        const seriesDB = new SeriesDB(op, logger);
        const broadcasts = new SeriesBroadcastDB(op);
        const episodeDB = new EpisodeWatchStateDB(op);
        const series = await seriesDB.createSeries({ title: '作品', normalizedTitle: '作品', preferredChannelId: 20, createdAt: 1, updatedAt: 1 });
        const ep = {};
        for (const n of [1, 2, 3]) {
            ep[n] = await seriesDB.createEpisode({ seriesId: series.id, seasonNumber: 1, episodeNumber: n, episodeLabel: `第${n}話`, title: `副題${n}`, airedAt: 1000, createdAt: 1, updatedAt: 1 });
        }
        // 第1話は同じ話数の 2 録画 (別局の TS と、エンコード済み)。第2話は録画あり・未視聴。第3話は録画なし
        await insertRecorded(ds, 1, 20, '録画1 (TS)', 1000);
        await insertRecorded(ds, 2, 21, '録画2 (別局)', 2000);
        await insertRecorded(ds, 3, 20, '録画3', 3000);
        const videoFiles = [
            [11, 1, 'ts', 'a.ts'],
            [21, 2, 'encoded', 'b.mp4'],
            [31, 3, 'ts', 'c.ts'],
        ];
        for (const [id, recordedId, type, filePath] of videoFiles) {
            fs.writeFileSync(path.join(dir, filePath), 'fixture');
            await ds.query('INSERT INTO video_file (id, parentDirectoryName, filePath, type, name, recordedId) VALUES (?, ?, ?, ?, ?, ?)', [id, 'test', filePath, type, filePath, recordedId]);
        }
        await seriesDB.saveLink(link(1, series.id, ep[1].id, null, 20));
        await seriesDB.saveLink(link(2, series.id, ep[1].id, null, 21));
        await seriesDB.saveLink(link(3, series.id, ep[2].id, null, 20));
        await insertWatch(ds, { videoFileId: 11, recordedId: 1, position: 300, duration: 1440, status: 'watching', updatedAt: 100 });
        await insertWatch(ds, { videoFileId: 21, recordedId: 2, position: 1400, duration: 1440, status: 'watched', updatedAt: 200 });

        const recorded = { get: async id => ({ id, name: `録画${id}` }) };
        const config = { getConfig: () => ({ featureFlags: {} }) };
        const watchModel = new EpisodeWatchApiModel(config, episodeDB, seriesDB, recorded);

        // 1) 別局の録画を見切れば、もう一方が視聴中でも話数は視聴済み (録画 2 が最大進捗)
        const before = await watchModel.getSeriesEpisodeWatch(series.id, null);
        const first = before.episodes.find(e => e.episodeId === ep[1].id);
        assert.equal(first.status, 'watched');
        assert.equal(first.autoStatus, 'watched');
        assert.equal(first.bestRecordedId, 2);
        assert.equal(before.episodes.find(e => e.episodeId === ep[2].id).status, 'unwatched');
        assert.equal(before.episodes.find(e => e.episodeId === ep[3].id).status, 'unwatched');

        // 2) 話数の一覧 (視聴状態のある話数だけ、更新の新しい順) とシリーズ名
        const list = await watchModel.listEpisodeWatch({ offset: 0, limit: 10, isHalfWidth: false }, null);
        assert.deepEqual(list.records.map(r => r.episodeId), [ep[1].id]);
        assert.equal(list.records[0].seriesTitle, '作品');
        assert.equal(list.records[0].recorded.name, '録画2');

        // 3) 手動で第2話を視聴済みにする → 同じ行へ書かれ、2 回目は未視聴へ上書きされる
        const set1 = await watchModel.setEpisodeWatch(ep[2].id, 'watched', null);
        assert.equal(set1.status, 'watched');
        assert.equal(set1.manual, true);
        const set2 = await watchModel.setEpisodeWatch(ep[2].id, 'unwatched', null);
        assert.equal(set2.status, 'unwatched');
        const rows = await ds.query('SELECT * FROM episode_watch_state WHERE episodeId = ?', [ep[2].id]);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].userId, null);

        // 4) 手動設定 (利用者 7) で第1話を未視聴に戻す。手動の方が新しいので未視聴が見える
        await new Promise(resolve => setTimeout(resolve, 5));
        await watchModel.setEpisodeWatch(ep[1].id, 'unwatched', 7);
        assert.equal((await watchModel.getSeriesEpisodeWatch(series.id, 7)).episodes.find(e => e.episodeId === ep[1].id).status, 'unwatched');
        // 共有枠 (null) と他の利用者は手動設定を見ない → ファイル履歴どおり視聴済み
        assert.equal((await watchModel.getSeriesEpisodeWatch(series.id, null)).episodes.find(e => e.episodeId === ep[1].id).status, 'watched');
        assert.equal((await watchModel.getSeriesEpisodeWatch(series.id, 8)).episodes.find(e => e.episodeId === ep[1].id).status, 'watched');

        // 5) 既存の話数一覧 (GET /series/{id}/episodes) の watchStatus も同じ関数で決まる
        const episodes = new SeriesEpisodesApiModel(
            config,
            seriesDB,
            broadcasts,
            { getFullFilePathFromVideoFile: file => path.join(dir, file.filePath) },
            { findByRecordedIds: async () => [], findAttemptsBySessionIds: async () => [] },
            episodeDB,
            new VideoQualityInspectionDB({ getConnection: async () => ds }),
        );
        const shared = await episodes.list(series.id, 0, 10, null);
        const statusOf = n => shared.episodes.find(e => e.episodeId === ep[n].id).watchStatus;
        assert.equal(statusOf(1), 'watched');
        assert.equal(statusOf(2), 'unwatched');
        // 録画の無い話数は話数一覧 (録画候補の一覧) に出ない
        assert.equal(shared.episodes.find(e => e.episodeId === ep[3].id), undefined);
        const asUser7 = await episodes.list(series.id, 0, 10, 7);
        assert.equal(asUser7.episodes.find(e => e.episodeId === ep[1].id).watchStatus, 'unwatched');
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('実 SQLite の IN 句は話数が 500 件を超えても分割して引ける', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-episode-watch-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        const episodeDB = new EpisodeWatchStateDB({ getConnection: async () => ds });
        const ids = Array.from({ length: 1200 }, (_, i) => i + 1);
        assert.deepEqual(await episodeDB.findEpisodesByIds(ids), []);
        assert.deepEqual(await episodeDB.findManualStates(null, ids), []);
        assert.deepEqual(await episodeDB.findSeriesTitles(ids), []);
        await episodeDB.upsertManual({ episodeId: 1100, userId: null, status: 'watched', now: 5 });
        const rows = await episodeDB.findManualStates(null, ids);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].episodeId, 1100);
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
