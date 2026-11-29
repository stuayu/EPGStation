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
const VideoQualityInspectionDB = require('../../dist/model/db/VideoQualityInspectionDB').default;

const distDir = path.join(__dirname, '..', '..', 'dist');
const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error() {}, debug() {} } }) };

// 実ファイルの sqlite に全マイグレーションを流し、エンティティ定義と実スキーマの両方で検証する
// (起動時の migrationsRun と同じ経路)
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

async function hasColumn(ds, table, column) {
    const rows = await ds.query(`PRAGMA table_info("${table}")`);
    return rows.some(row => row.name === column);
}

// recorded は NOT NULL 列が多いので、必須列へ型に応じた仮の値を入れて 1 行作る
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

function link(recordedId, seriesId, episodeId, broadcastId, channelId = 20) {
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

test('series broadcast migration runs in the full sqlite chain and can be reverted and re-applied', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-series-broadcast-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        assert.equal(await hasTable(ds, 'series_broadcast'), true);
        assert.equal(await hasColumn(ds, 'recorded_series_link', 'broadcastId'), true);

        // 後続のマイグレーションを含めて放送回の追加まで戻し、再適用できること
        while (await hasTable(ds, 'series_broadcast')) {
            await ds.undoLastMigration();
        }
        assert.equal(await hasTable(ds, 'series_broadcast'), false);
        assert.equal(await hasColumn(ds, 'recorded_series_link', 'broadcastId'), false);

        await ds.runMigrations();
        assert.equal(await hasTable(ds, 'series_broadcast'), true);
        assert.equal(await hasColumn(ds, 'recorded_series_link', 'broadcastId'), true);
        assert.equal(await hasColumn(ds, 'recording_attempt', 'backendId'), true);
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('broadcast rows are upserted per station and start time, respect manual locks, and feed the recorded list', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-series-broadcast-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        const op = { getConnection: async () => ds };
        const seriesDB = new SeriesDB(op, logger);
        const broadcastDB = new SeriesBroadcastDB(op);

        const series = await seriesDB.createSeries({
            title: '作品名',
            normalizedTitle: '作品名',
            preferredChannelId: 20,
            createdAt: 1,
            updatedAt: 1,
        });
        const episode = await seriesDB.createEpisode({
            seriesId: series.id,
            seasonNumber: 1,
            episodeNumber: 5,
            episodeLabel: '第5話',
            title: null,
            airedAt: 1000,
            createdAt: 1,
            updatedAt: 1,
        });
        await insertRecorded(ds, 1, 20, '作品名 第5話', 1000);
        await insertRecorded(ds, 2, 30, '作品名 第5話', 2000);

        // 局 20 の放送回 (定刻放送)
        const draft = {
            seriesId: series.id,
            episodeId: episode.id,
            channelId: 20,
            startAt: 1000,
            endAt: 1800000,
            syobocalPid: 777,
            syobocalTid: 100,
            syobocalChId: 19,
            subTitle: 'サブタイトル',
            comment: '定刻放送',
            airType: 'first',
            revision: 2,
            externalUpdatedAt: 5000,
            confidence: 0.98,
        };
        const created = await broadcastDB.upsertFromSyobocal(draft, 10);
        assert.ok(created.id > 0);
        assert.equal(created.comment, '定刻放送');
        await seriesDB.saveLink(link(1, series.id, episode.id, created.id, 20));

        // 同じ放送回の再取得は行を増やさず、内容だけ更新する
        const updated = await broadcastDB.upsertFromSyobocal({ ...draft, comment: '30分繰り下げ' }, 20);
        assert.equal(updated.id, created.id);
        assert.equal((await broadcastDB.findById(created.id)).comment, '30分繰り下げ');
        assert.equal((await broadcastDB.findById(created.id)).lastSyncedAt, 20);

        // 同じ話数でも局が違えば別の放送回 (コメントは局ごとに分かれる)
        const other = await broadcastDB.upsertFromSyobocal(
            { ...draft, channelId: 30, startAt: 2000, comment: '別局のコメント', syobocalChId: 30 },
            30,
        );
        assert.notEqual(other.id, created.id);
        await seriesDB.saveLink(link(2, series.id, episode.id, other.id, 30));

        // 同じ (局, 開始時刻) の一意制約は DB 側でも効く
        await assert.rejects(() =>
            ds.query(
                `INSERT INTO "series_broadcast" ("seriesId","channelId","startAt","createdAt","updatedAt") VALUES (?, 20, 1000, 1, 1)`,
                [series.id],
            ),
        );

        // 録画一覧は放送回のコメントを録画ごとに返す
        const rows = await seriesDB.listRecorded(series.id);
        const byId = new Map(rows.map(row => [row.recordedId, row]));
        assert.equal(byId.get(1).broadcastId, created.id);
        assert.equal(byId.get(1).broadcastComment, '30分繰り下げ');
        assert.equal(byId.get(2).broadcastId, other.id);
        assert.equal(byId.get(2).broadcastComment, '別局のコメント');

        // 手動確定した放送回は同期で内容が変わらず、手動コメントが表示に使われる
        await ds.query(`UPDATE "series_broadcast" SET "manualLock" = 1, "manualComment" = ? WHERE id = ?`, [
            '手動のメモ',
            created.id,
        ]);
        const locked = await broadcastDB.upsertFromSyobocal({ ...draft, comment: '放送予定の変更' }, 40);
        assert.equal(locked.comment, '30分繰り下げ');
        assert.equal((await seriesDB.listRecorded(series.id)).find(row => row.recordedId === 1).broadcastComment, '手動のメモ');

        // 別シリーズへマージすると放送回も移り、話数の参照は移行先の話数へ張り替わる
        const target = await seriesDB.createSeries({
            title: '移行先',
            normalizedTitle: '移行先',
            preferredChannelId: 20,
            createdAt: 1,
            updatedAt: 1,
        });
        const moved = await seriesDB.mergeSeries(series.id, target.id);
        assert.equal(moved, 2);
        const movedBroadcast = await broadcastDB.findById(created.id);
        assert.equal(movedBroadcast.seriesId, target.id);
        const movedEpisode = await seriesDB.findEpisodeById(movedBroadcast.episodeId);
        assert.equal(movedEpisode.seriesId, target.id);
        assert.equal(movedEpisode.episodeNumber, 5);

        // 割当を分割すると放送回の紐付けは外れる (放送回そのものは他の録画が使うかもしれないので残す)
        const split = await seriesDB.splitSeries(target.id, [1], '分割先');
        const afterSplit = await seriesDB.findLink(1);
        assert.equal(afterSplit.seriesId, split.id);
        assert.equal(afterSplit.broadcastId, null);
        assert.ok(await broadcastDB.findById(created.id));

        // シリーズ削除で、そのシリーズの放送回も消える
        const orphan = await seriesDB.createSeries({
            title: '空のシリーズ',
            normalizedTitle: '空のシリーズ',
            preferredChannelId: null,
            createdAt: 1,
            updatedAt: 1,
        });
        await broadcastDB.upsertFromSyobocal({ ...draft, seriesId: orphan.id, episodeId: null, channelId: 40, startAt: 3000 }, 50);
        assert.equal(await seriesDB.deleteSeriesByIds([orphan.id]), 1);
        const remain = await broadcastDB.findAll();
        assert.equal(remain.some(row => row.seriesId === orphan.id), false);

        // バックアップ / リストア (旧バックアップは放送回を持たない)
        const backup = await broadcastDB.findAll();
        assert.ok(backup.length >= 2);
        await broadcastDB.restore([]);
        assert.deepEqual(await broadcastDB.findAll(), []);
        await broadcastDB.restore(backup);
        assert.equal((await broadcastDB.findAll()).length, backup.length);
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('実 SQLite の話数 API は複数録画と放送回をページ単位で返す', async () => {
    const Model = require('../../dist/model/api/series/SeriesEpisodesApiModel').default;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-episodes-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        const op = { getConnection: async () => ds };
        const db = new SeriesDB(op, logger);
        const broadcasts = new SeriesBroadcastDB(op);
        const series = await db.createSeries({ title: '作品', normalizedTitle: '作品', preferredChannelId: 20, createdAt: 1, updatedAt: 1 });
        const episode = await db.createEpisode({ seriesId: series.id, seasonNumber: 1, episodeNumber: 1, episodeLabel: '第1話', title: '副題', airedAt: 1000, createdAt: 1, updatedAt: 1 });
        const broadcast = await broadcasts.upsertFromSyobocal({ seriesId: series.id, episodeId: episode.id, channelId: 20, startAt: 1000, endAt: 2000, comment: '延長', airType: 'first', confidence: 0.9 }, 10);
        for (const id of [1, 2, 3]) {
            await insertRecorded(ds, id, 20, `録画${id}`, id * 1000);
            fs.writeFileSync(path.join(dir, `${id}.ts`), 'fixture');
            await ds.query('INSERT INTO video_file (id, parentDirectoryName, filePath, type, name, recordedId) VALUES (?, ?, ?, ?, ?, ?)', [id, 'test', `${id}.ts`, 'ts', `${id}.ts`, id]);
            await db.saveLink(link(id, series.id, id === 3 ? null : episode.id, id === 1 ? broadcast.id : null));
        }
        const model = new Model({ getConfig: () => ({}) }, db, broadcasts, { getFullFilePathFromVideoFile: file => path.join(dir, file.filePath) }, { findByRecordedIds: async () => [] }, new EpisodeWatchStateDB(op), new VideoQualityInspectionDB(op));
        const first = await model.list(series.id, 0, 1);
        assert.equal(first.total, 2);
        assert.equal(first.episodes[0].number, 1);
        assert.equal(first.episodes[0].broadcasts.length, 2);
        assert.equal(first.episodes[0].broadcasts.find(b => b.broadcastId === broadcast.id).broadcastComment, '延長');
        assert.equal(first.episodes[0].broadcasts.find(b => b.broadcastId === null).recordings[0].recordedId, 2);
        assert.equal((await model.list(series.id, 1, 1)).episodes[0].episodeId, null);
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('同一放送回の別話数競合は手動リンクを保護し、自動リンクは整合して付け替える', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-broadcast-conflict-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        const op = { getConnection: async () => ds };
        const db = new SeriesDB(op, logger);
        const broadcasts = new SeriesBroadcastDB(op);
        const series = await db.createSeries({ title: '作品', normalizedTitle: '作品', preferredChannelId: 20, createdAt: 1, updatedAt: 1 });
        const episode = async number => db.createEpisode({ seriesId: series.id, seasonNumber: 1, episodeNumber: number, episodeLabel: null, title: null, airedAt: 1000, createdAt: 1, updatedAt: 1 });
        const a = await episode(1);
        const b = await episode(2);
        await insertRecorded(ds, 1, 20, '録画1', 1000);
        await insertRecorded(ds, 2, 20, '録画2', 1000);
        const draft = { seriesId: series.id, episodeId: a.id, channelId: 20, startAt: 1000, endAt: 2000, airType: 'first', confidence: 1 };
        const first = await broadcasts.saveLinkWithBroadcast({ ...link(1, series.id, a.id, null), manualLock: true }, draft, 10);
        const history = await db.addHistory({ recordedId: 1, action: 'assign', previous: first, createdAt: 11 });
        assert.equal((await db.getHistory(history.id)).previousMatchMethod, `${first.matchMethod}:${first.broadcastId}`);
        await assert.rejects(() => broadcasts.saveLinkWithBroadcast({ ...link(null, series.id, a.id, null), channelId: null }, { ...draft, comment: '保存されない' }, 15));
        assert.equal((await broadcasts.findById(first.broadcastId)).comment, null);
        const second = await broadcasts.saveLinkWithBroadcast(link(2, series.id, b.id, null), { ...draft, episodeId: b.id }, 20);
        assert.equal(second.broadcastId, null);
        assert.equal((await broadcasts.findById(first.broadcastId)).episodeId, a.id);
        assert.equal((await db.findLink(1)).broadcastId, first.broadcastId);
        await ds.query('UPDATE recorded_series_link SET manualLock = 0 WHERE recordedId = 1');
        const updated = await broadcasts.saveLinkWithBroadcast(link(2, series.id, b.id, null), { ...draft, episodeId: b.id }, 30);
        assert.equal(updated.broadcastId, first.broadcastId);
        assert.equal((await broadcasts.findById(first.broadcastId)).episodeId, b.id);
        assert.equal((await db.findLink(1)).broadcastId, null);

        const other = await db.createSeries({ title: '別作品', normalizedTitle: '別作品', preferredChannelId: 20, createdAt: 1, updatedAt: 1 });
        const otherEpisode = await db.createEpisode({ seriesId: other.id, seasonNumber: 1, episodeNumber: 1, episodeLabel: null, title: null, airedAt: 1000, createdAt: 1, updatedAt: 1 });
        await insertRecorded(ds, 3, 20, '録画3', 1000);
        const third = await broadcasts.saveLinkWithBroadcast(link(3, other.id, otherEpisode.id, null), { ...draft, seriesId: other.id, episodeId: otherEpisode.id }, 40);
        assert.equal(third.broadcastId, first.broadcastId);
        assert.equal((await db.findLink(2)).broadcastId, null);
        assert.equal((await broadcasts.findById(first.broadcastId)).seriesId, other.id);

        // 旧データの不整合で別シリーズの録画が放送回を参照していても削除しない。
        await ds.query('UPDATE series_broadcast SET seriesId = ?, episodeId = ? WHERE id = ?', [series.id, b.id, first.broadcastId]);
        await ds.query('DELETE FROM recorded_series_link WHERE seriesId = ?', [series.id]);
        assert.equal(await db.deleteSeriesByIds([series.id]), 1);
        assert.equal((await broadcasts.findById(first.broadcastId)).seriesId, other.id);
        assert.equal((await db.findLink(3)).broadcastId, first.broadcastId);
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('実 SQLite の収集状況 API は放送回・話数を読み、保存先の無い録画を再生候補に数えない', async () => {
    const Model = require('../../dist/model/api/series/SeriesCollectionApiModel').default;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-collection-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        const op = { getConnection: async () => ds };
        const db = new SeriesDB(op, logger);
        const broadcasts = new SeriesBroadcastDB(op);
        const now = 10000000;
        const series = await db.createSeries({ title: '作品', normalizedTitle: '作品', preferredChannelId: 20, createdAt: 1, updatedAt: 1 });
        const ep1 = await db.createEpisode({ seriesId: series.id, seasonNumber: 1, episodeNumber: 1, episodeLabel: null, title: null, airedAt: 1000, createdAt: 1, updatedAt: 1 });
        const ep2 = await db.createEpisode({ seriesId: series.id, seasonNumber: 1, episodeNumber: 2, episodeLabel: null, title: null, airedAt: 2000, createdAt: 1, updatedAt: 1 });
        const ep3 = await db.createEpisode({ seriesId: series.id, seasonNumber: 1, episodeNumber: 3, episodeLabel: null, title: null, airedAt: null, createdAt: 1, updatedAt: 1 });
        const ep4 = await db.createEpisode({ seriesId: series.id, seasonNumber: 1, episodeNumber: 4, episodeLabel: null, title: null, airedAt: null, createdAt: 1, updatedAt: 1 });
        // 3 話目は過去の放送回だけがあり、4 話目は未来の放送回だけがある
        await broadcasts.upsertFromSyobocal({ seriesId: series.id, episodeId: ep3.id, channelId: 20, startAt: 3000, endAt: 4000, comment: null, airType: 'first', confidence: 0.9 }, 10);
        await broadcasts.upsertFromSyobocal({ seriesId: series.id, episodeId: ep4.id, channelId: 20, startAt: 50000000, endAt: 51000000, comment: null, airType: 'first', confidence: 0.9 }, 10);
        await insertRecorded(ds, 1, 20, '録画1', 1000);
        await insertRecorded(ds, 2, 20, '録画2', 2000);
        fs.writeFileSync(path.join(dir, '1.ts'), 'fixture');
        await ds.query('INSERT INTO video_file (id, parentDirectoryName, filePath, type, name, recordedId) VALUES (?, ?, ?, ?, ?, ?)', [1, 'test', '1.ts', 'ts', '1.ts', 1]);
        // 2 話目の保存先ファイルは存在しない
        await ds.query('INSERT INTO video_file (id, parentDirectoryName, filePath, type, name, recordedId) VALUES (?, ?, ?, ?, ?, ?)', [2, 'test', 'missing.ts', 'ts', 'missing.ts', 2]);
        await db.saveLink(link(1, series.id, ep1.id, null));
        await db.saveLink(link(2, series.id, ep2.id, null));

        const model = new Model(
            { getConfig: () => ({}) },
            db,
            broadcasts,
            { resolve: async () => ({ 1: 4 }) },
            { getFullFilePathFromVideoFile: file => path.join(dir, file.filePath) },
            { findByRecordedIds: async () => [], findAttemptsBySessionIds: async () => [] },
            { findRule: async () => [] },
            new VideoQualityInspectionDB(op),
        );
        const result = await model.get(series.id, now);
        const byNumber = Object.fromEntries(result.episodes.map(item => [item.episodeNumber, item]));
        assert.equal(result.totalEpisodes, 4);
        assert.equal(byNumber[1].state, 'unknown');
        assert.equal(byNumber[1].playableCount, 1);
        // 2 話目: 放送日時は過去だが保存先が無いので再生候補は 0 件。録画 1 件として数える
        assert.equal(byNumber[2].recordedCount, 1);
        assert.equal(byNumber[2].playableCount, 0);
        assert.equal(byNumber[2].state, 'missing');
        assert.equal(byNumber[3].state, 'missing');
        assert.equal(byNumber[4].state, 'not-aired');
        assert.equal(result.summary.normalEpisodes, 0);
        assert.equal(result.summary.unknownEpisodes, 1);
        assert.equal(result.summary.missingEpisodes, 2);
        assert.equal(result.summary.notAiredEpisodes, 1);
        assert.equal(result.summary.recordedCount, 2);
        // 一覧の位置は録画のある話数の順 (1, 2)、録画の無い話数は null
        assert.equal(byNumber[1].listIndex, 0);
        assert.equal(byNumber[2].listIndex, 1);
        assert.equal(byNumber[3].listIndex, null);
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
