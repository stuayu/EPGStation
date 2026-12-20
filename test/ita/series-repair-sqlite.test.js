'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DataSource } = require('typeorm');
const RecordedDB = require('../../dist/model/db/RecordedDB').default;
const SeriesDB = require('../../dist/model/db/SeriesDB').default;
const SeriesBroadcastDB = require('../../dist/model/db/SeriesBroadcastDB').default;
const SeriesRepairStateDB = require('../../dist/model/db/SeriesRepairStateDB').default;
const SeriesRecordingRepairer = require('../../dist/model/series/SeriesRecordingRepairer').default;
const SeriesRepairManageModel = require('../../dist/model/operator/series/SeriesRepairManageModel').default;
const SeriesMaintenanceLock = require('../../dist/model/operator/series/SeriesMaintenanceLock').default;

const distDir = path.join(__dirname, '..', '..', 'dist');
const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error() {}, debug() {} } }) };
const DAY = 24 * 60 * 60 * 1000;

// 実ファイルの sqlite に全マイグレーションを流す (起動時の migrationsRun と同じ経路)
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

// 修復の検証に使う一式 (実 DB の各 DB クラスを組み合わせる)
async function openWorld(ds) {
    const op = { getConnection: async () => ds };
    const retry = { run: fn => fn() };
    const config = {};
    return {
        op,
        recordedDB: new RecordedDB(op, retry, config, {}, logger),
        seriesDB: new SeriesDB(op, logger),
        broadcastDB: new SeriesBroadcastDB(op),
        stateDB: new SeriesRepairStateDB(op),
    };
}

test('series repair migration runs in the full sqlite chain and can be reverted and re-applied', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-series-repair-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        assert.equal(await hasTable(ds, 'series_repair_state'), true);
        assert.equal(await hasColumn(ds, 'series_repair_state', 'nextAttemptAt'), true);

        // 後続のマイグレーションを含めて修復状態の追加まで戻し、再適用できること
        while (await hasTable(ds, 'series_repair_state')) {
            await ds.undoLastMigration();
        }
        assert.equal(await hasTable(ds, 'series_repair_state'), false);
        // 直前までのテーブルは残っている (修復だけを戻した)
        assert.equal(await hasTable(ds, 'series_broadcast'), true);

        await ds.runMigrations();
        assert.equal(await hasTable(ds, 'series_repair_state'), true);
        const indexes = await ds.query(`PRAGMA index_list("series_repair_state")`);
        assert.ok(indexes.some(row => row.name === 'IDX_series_repair_state_recorded' && row.unique === 1));
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('修復状態は録画ごとに 1 行で保存され、再起動で running を pending へ戻し、件数を数えられる', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-series-repair-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        const { stateDB } = await openWorld(ds);
        assert.equal(await stateDB.findByRecordedId(1), null);

        await stateDB.save(1, { state: 'running', reason: null, attemptCount: 0, lastAttemptAt: 10, nextAttemptAt: null }, 10);
        await stateDB.save(1, { state: 'no-data', reason: 'source-no-data', attemptCount: 1, lastAttemptAt: 20, nextAttemptAt: 30 }, 20);
        const saved = await stateDB.findByRecordedId(1);
        assert.equal(saved.state, 'no-data');
        assert.equal(saved.reason, 'source-no-data');
        assert.equal(Number(saved.attemptCount), 1);
        assert.equal(Number(saved.nextAttemptAt), 30);

        await stateDB.save(2, { state: 'running', reason: null, attemptCount: 0, lastAttemptAt: 1, nextAttemptAt: null }, 1);
        assert.equal(await stateDB.resetRunning(99), 1, 'running のまま残った 1 件を pending へ戻す');
        assert.equal((await stateDB.findByRecordedId(2)).state, 'pending');

        const counts = await stateDB.countByState();
        assert.equal(counts['no-data'], 1);
        assert.equal(counts.pending, 1);
        assert.equal(counts.succeeded, 0, '件数が 0 の状態も含める');
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('候補は不完全な録画だけ。完全・手動確定・手動紐付け・対象外・再試行期限内は除く', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-series-repair-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        const { recordedDB, seriesDB, stateDB } = await openWorld(ds);
        const now = Date.now();
        const withTid = await seriesDB.createSeries({ title: 'A', normalizedTitle: 'a', preferredChannelId: 20, syobocalTid: 100, createdAt: 1, updatedAt: 1 });
        const noTid = await seriesDB.createSeries({ title: 'B', normalizedTitle: 'b', preferredChannelId: 20, createdAt: 1, updatedAt: 1 });
        const episode = await seriesDB.createEpisode({ seriesId: withTid.id, seasonNumber: 1, episodeNumber: 1, episodeLabel: null, title: 'タイトル', airedAt: 1, createdAt: 1, updatedAt: 1 });
        const bareEpisode = await seriesDB.createEpisode({ seriesId: withTid.id, seasonNumber: 1, episodeNumber: 2, episodeLabel: null, title: null, airedAt: 1, createdAt: 1, updatedAt: 1 });
        const base = { seriesId: withTid.id, channelId: 20, airType: 'first', matchMethod: 'syobocal', confidence: 1, manualLock: false, createdAt: 1, updatedAt: 1 };

        // 1: 完全 (話数・サブタイトル・放送回が揃う)。候補にならない
        await insertRecorded(ds, 1, 20, 'complete', 1000);
        await seriesDB.saveLink({ ...base, recordedId: 1, episodeId: episode.id, broadcastId: null }); // 放送回の無い作品は欠落になるので、放送回を別途作る
        await ds.query(`INSERT INTO "series_broadcast" ("seriesId","episodeId","channelId","startAt","manualLock","airType","confidence","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?,?)`, [withTid.id, episode.id, 20, 1000, 0, 'first', 1, 1, 1]);
        const broadcastRow = await ds.query(`SELECT id FROM "series_broadcast" WHERE "startAt" = 1000`);
        await ds.query(`UPDATE "recorded_series_link" SET "broadcastId" = ? WHERE "recordedId" = 1`, [broadcastRow[0].id]);

        // 2: 話数が無い (episodeId null)。候補
        await insertRecorded(ds, 2, 20, 'no episode', 2000);
        await seriesDB.saveLink({ ...base, recordedId: 2, episodeId: null, broadcastId: null });

        // 3: サブタイトルが無い (作品に TID あり)。候補
        await insertRecorded(ds, 3, 20, 'no subtitle', 3000);
        await seriesDB.saveLink({ ...base, recordedId: 3, episodeId: bareEpisode.id, broadcastId: null });

        // 4: 手動確定 (manualLock)。欠けていても候補にならない
        await insertRecorded(ds, 4, 20, 'manual lock', 4000);
        await seriesDB.saveLink({ ...base, recordedId: 4, episodeId: null, broadcastId: null, manualLock: true, matchMethod: 'manual' });

        // 5: 手動紐付け (matchMethod: manual) だけ。候補にならない
        await insertRecorded(ds, 5, 20, 'manual method', 5000);
        await seriesDB.saveLink({ ...base, recordedId: 5, episodeId: null, broadcastId: null, matchMethod: 'manual' });

        // 6: 辞書 TID の無いシリーズで、話数・番号はあるがサブタイトル・放送回が無い。サブタイトルは欠落扱いしないので候補外
        await insertRecorded(ds, 6, 20, 'no tid complete', 6000);
        const bareNoTid = await seriesDB.createEpisode({ seriesId: noTid.id, seasonNumber: 1, episodeNumber: 9, episodeLabel: null, title: null, airedAt: 1, createdAt: 1, updatedAt: 1 });
        await seriesDB.saveLink({ ...base, seriesId: noTid.id, recordedId: 6, episodeId: bareNoTid.id, broadcastId: null });

        // 7: 未確定キュー (リンク無し + pending)。候補
        await insertRecorded(ds, 7, 20, 'pending', 7000);
        await seriesDB.upsertPendingMatch({ recordedId: 7, normalizedTitle: 'pending', channelId: 20, candidates: [], createdAt: 1, reason: 'source-unavailable' });

        // 8: リンク無し・pending も無い。候補にならない
        await insertRecorded(ds, 8, 20, 'unlinked not queued', 8000);

        // 9: 判定不能で再確認期限の前 (nextAttemptAt が未来)。候補にならない。期限を過ぎたら候補
        await insertRecorded(ds, 9, 20, 'backoff', 9000);
        await seriesDB.saveLink({ ...base, recordedId: 9, episodeId: null, broadcastId: null });
        await stateDB.save(9, { state: 'no-data', reason: 'source-no-data', attemptCount: 1, lastAttemptAt: now, nextAttemptAt: now + DAY }, now);

        // 10: 対象外 (excluded)。期限に関係なく候補にならない
        await insertRecorded(ds, 10, 20, 'excluded', 10000);
        await seriesDB.saveLink({ ...base, recordedId: 10, episodeId: null, broadcastId: null });
        await stateDB.save(10, { state: 'excluded', reason: 'missing', attemptCount: 0, lastAttemptAt: now, nextAttemptAt: null }, now);

        // 11: 録画中の録画は対象外
        await insertRecorded(ds, 11, 20, 'recording', 11000);
        await ds.query(`UPDATE "recorded" SET "isRecording" = 1 WHERE id = 11`);
        await seriesDB.saveLink({ ...base, recordedId: 11, episodeId: null, broadcastId: null });

        const all = await recordedDB.findForSeriesRepair(0, 100, { now });
        assert.deepEqual(all.map(row => row.id), [2, 3, 7, 9].filter(id => id !== 9), '期限内の 9 は除く');
        assert.equal(await recordedDB.countForSeriesRepair(0, { now }), 3);

        // 再確認期限を過ぎていれば 9 も候補になる (ignoreBackoff の部分実行では期限に関係なく 9 を含む)
        const later = await recordedDB.findForSeriesRepair(0, 100, { now: now + 2 * DAY });
        assert.deepEqual(later.map(row => row.id), [2, 3, 7, 9]);
        const explicit = await recordedDB.findForSeriesRepair(0, 100, { now, ignoreBackoff: true });
        assert.deepEqual(explicit.map(row => row.id), [2, 3, 7, 9]);

        // 範囲の絞り込み: シリーズ指定 / 空の指定 / 途中からの取得 (afterId)
        assert.deepEqual((await recordedDB.findForSeriesRepair(0, 100, { now, seriesIds: [noTid.id] })).map(r => r.id), []);
        assert.deepEqual((await recordedDB.findForSeriesRepair(0, 100, { now, seriesIds: [] })).map(r => r.id), []);
        assert.deepEqual((await recordedDB.findForSeriesRepair(2, 1, { now })).map(r => r.id), [3]);
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('書き込みは録画リンクを読み直し、手動編集や別の所属があれば何も書かない (CAS)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-series-repair-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        const { seriesDB, broadcastDB } = await openWorld(ds);
        const series = await seriesDB.createSeries({ title: 'A', normalizedTitle: 'a', preferredChannelId: 20, syobocalTid: 100, createdAt: 1, updatedAt: 1 });
        const episode = await seriesDB.createEpisode({ seriesId: series.id, seasonNumber: 1, episodeNumber: 3, episodeLabel: null, title: null, airedAt: 1, createdAt: 1, updatedAt: 1 });
        await insertRecorded(ds, 1, 20, 'x', 1000);
        const saved = await seriesDB.saveLink({ recordedId: 1, seriesId: series.id, channelId: 20, episodeId: null, broadcastId: null, airType: 'first', matchMethod: 'syobocal', confidence: 1, manualLock: false, createdAt: 1, updatedAt: 1 });
        const expected = { seriesId: series.id, episodeId: null, broadcastId: null, updatedAt: saved.updatedAt };
        const draft = { seriesId: series.id, episodeId: episode.id, channelId: 20, startAt: 1000, endAt: 2000, syobocalPid: 5, syobocalTid: 100, syobocalChId: 1, subTitle: '第三話', comment: null, airType: 'first', revision: 1, externalUpdatedAt: null, confidence: 0.98 };

        // 読み取り後に手動で所属を変えられた → 書かない
        await seriesDB.saveLink({ ...saved, manualLock: true, matchMethod: 'manual', updatedAt: 500 });
        const conflict = await broadcastDB.fillLinkMissing({ recordedId: 1, expected, episodeId: episode.id, broadcast: draft, now: 600 });
        assert.deepEqual(conflict, { kind: 'conflict' });
        const afterManual = await seriesDB.findLink(1);
        assert.equal(afterManual.episodeId, null, '手動確定の録画に話数を書かない');
        assert.equal(await ds.query(`SELECT COUNT(*) AS c FROM "series_broadcast"`).then(r => Number(r[0].c)), 0);

        // 更新時刻が変わっただけ (手動の所属は同じ) でも CAS は外れる → 書かない
        await seriesDB.saveLink({ ...saved, updatedAt: 700 });
        const stale = await broadcastDB.fillLinkMissing({ recordedId: 1, expected, episodeId: episode.id, broadcast: draft, now: 800 });
        assert.deepEqual(stale, { kind: 'conflict' });
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('欠落項目だけを埋め、既存の所属・話数は変えない。別作品の放送回は書き換えず broadcastSkipped にする', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-series-repair-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        const { seriesDB, broadcastDB } = await openWorld(ds);
        const mine = await seriesDB.createSeries({ title: 'A', normalizedTitle: 'a', preferredChannelId: 20, syobocalTid: 100, createdAt: 1, updatedAt: 1 });
        const other = await seriesDB.createSeries({ title: 'B', normalizedTitle: 'b', preferredChannelId: 20, syobocalTid: 200, createdAt: 1, updatedAt: 1 });
        const episode = await seriesDB.createEpisode({ seriesId: mine.id, seasonNumber: 1, episodeNumber: 3, episodeLabel: null, title: null, airedAt: 1, createdAt: 1, updatedAt: 1 });
        const otherEpisode = await seriesDB.createEpisode({ seriesId: other.id, seasonNumber: 1, episodeNumber: 3, episodeLabel: null, title: null, airedAt: 1, createdAt: 1, updatedAt: 1 });
        await insertRecorded(ds, 1, 20, 'x', 1000);
        await insertRecorded(ds, 2, 20, 'y', 1000 + 1); // 同じ局・同じ時刻ではない別録画
        const first = await seriesDB.saveLink({ recordedId: 1, seriesId: mine.id, channelId: 20, episodeId: null, broadcastId: null, airType: 'first', matchMethod: 'syobocal', confidence: 1, manualLock: false, createdAt: 1, updatedAt: 1 });
        const second = await seriesDB.saveLink({ recordedId: 2, seriesId: mine.id, channelId: 20, episodeId: null, broadcastId: null, airType: 'first', matchMethod: 'syobocal', confidence: 1, manualLock: false, createdAt: 1, updatedAt: 1 });
        const draftFor = (seriesId, episodeId, startAt) => ({ seriesId, episodeId, channelId: 20, startAt, endAt: startAt + 1000, syobocalPid: 5, syobocalTid: 100, syobocalChId: 1, subTitle: '第三話', comment: 'コメント', airType: 'first', revision: 1, externalUpdatedAt: null, confidence: 0.98 });

        // 1 件目: 話数と放送回を埋める。所属 (seriesId) は変えない
        const written = await broadcastDB.fillLinkMissing({ recordedId: 1, expected: { seriesId: mine.id, episodeId: null, broadcastId: null, updatedAt: first.updatedAt }, episodeId: episode.id, broadcast: draftFor(mine.id, episode.id, 5000), now: 10 });
        assert.deepEqual(written, { kind: 'written', broadcastSkipped: false });
        const after = await seriesDB.findLink(1);
        assert.equal(after.seriesId, mine.id);
        assert.equal(after.episodeId, episode.id);
        assert.ok(after.broadcastId !== null);

        // 別の作品の放送回が同じ (局, 時刻) に既にある → 放送回は書き換えず、話数だけ埋めて broadcastSkipped
        await ds.query(`INSERT INTO "series_broadcast" ("seriesId","episodeId","channelId","startAt","manualLock","airType","confidence","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?,?)`, [other.id, otherEpisode.id, 20, 7000, 0, 'first', 1, 1, 1]);
        const skipped = await broadcastDB.fillLinkMissing({ recordedId: 2, expected: { seriesId: mine.id, episodeId: null, broadcastId: null, updatedAt: second.updatedAt }, episodeId: episode.id, broadcast: draftFor(mine.id, episode.id, 7000), now: 20 });
        assert.deepEqual(skipped, { kind: 'written', broadcastSkipped: true });
        const row = await ds.query(`SELECT "seriesId" FROM "series_broadcast" WHERE "startAt" = 7000`);
        assert.equal(Number(row[0].seriesId), other.id, '別作品の放送回の所属を変えない');
        const secondAfter = await seriesDB.findLink(2);
        assert.equal(secondAfter.broadcastId, null);
        assert.equal(secondAfter.episodeId, episode.id);
        assert.equal(secondAfter.seriesId, mine.id);
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('実 DB で修復を流す: 欠落だけを埋め、所属・手動確定は変えず、2 回目は何も書かない (冪等)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-series-repair-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        const { recordedDB, seriesDB, broadcastDB, stateDB } = await openWorld(ds);
        const series = await seriesDB.createSeries({ title: '作品', normalizedTitle: '作品', preferredChannelId: 20, syobocalTid: 100, createdAt: 1, updatedAt: 1 });
        const fixedEpisode = await seriesDB.createEpisode({ seriesId: series.id, seasonNumber: 1, episodeNumber: 2, episodeLabel: null, title: null, airedAt: 1, createdAt: 1, updatedAt: 1 });

        // 録画 1: 話数が無い。放送予定 (TID 100, 第3話) から話数と放送回を埋める
        await insertRecorded(ds, 1, 20, '作品 #3', 1000);
        await seriesDB.saveLink({ recordedId: 1, seriesId: series.id, channelId: 20, episodeId: null, broadcastId: null, airType: 'first', matchMethod: 'title', confidence: 0.9, manualLock: false, createdAt: 1, updatedAt: 1 });
        // 録画 2: 話数はあるがサブタイトルが無い。辞書のサブタイトルで埋める
        await insertRecorded(ds, 2, 20, '作品 #2', 2000);
        await seriesDB.saveLink({ recordedId: 2, seriesId: series.id, channelId: 20, episodeId: fixedEpisode.id, broadcastId: null, airType: 'first', matchMethod: 'title', confidence: 0.9, manualLock: false, createdAt: 1, updatedAt: 1 });
        // 録画 3: 手動確定。欠けていても触らない
        await insertRecorded(ds, 3, 20, '作品 #9', 3000);
        await seriesDB.saveLink({ recordedId: 3, seriesId: series.id, channelId: 20, episodeId: null, broadcastId: null, airType: 'first', matchMethod: 'manual', confidence: 1, manualLock: true, createdAt: 1, updatedAt: 1 });

        // 由来キー付きでサブタイトルを埋める条件: 現在の作品辞書に同じ値があること
        await ds.query(`INSERT INTO syobocal_title_episode (tid, episodeNumber, subTitle, lookupKey) VALUES (100, 3, '第三話', '第三話')`);
        await ds.query(`INSERT INTO syobocal_title_episode (tid, episodeNumber, subTitle, lookupKey) VALUES (100, 2, '第二話', '第二話')`);

        const lookups = new Map([
            [1000, { match: { tid: 100, count: 3, subTitle: '第三話', comment: null, startAt: 1000, endAt: 2000, exactStart: true, isRerun: false, isFirstEpisode: false, isFinalEpisode: false, viaKeyStation: false, chId: 1, pid: 5, revision: 1, externalUpdatedAt: null }, detail: '' }],
            [2000, { match: { tid: 100, count: 2, subTitle: null, comment: null, startAt: 2000, endAt: 3000, exactStart: true, isRerun: false, isFirstEpisode: false, isFinalEpisode: false, viaKeyStation: false, chId: 1, pid: 6, revision: 1, externalUpdatedAt: null }, detail: '' }],
        ]);
        const programLookup = { lookup: async (channelId, startAt) => lookups.get(startAt) ?? { match: null, detail: '該当なし' } };
        const workDictionary = { lookupEpisodeTitle: async (tid, number) => (number === 2 ? '第二話' : '第三話') };
        const resolver = { resolve: async () => null };
        const repairer = new SeriesRecordingRepairer(logger, recordedDB, seriesDB, broadcastDB, resolver, programLookup, workDictionary);

        const config = { getConfig: () => ({ featureFlags: {}, seriesRepair: { chunkSize: 10, chunkIntervalMs: 1 } }) };
        const settingsStore = {};
        const settingsDB = { getAll: async () => ({ ...settingsStore }), upsert: async values => Object.assign(settingsStore, values) };
        const recording = { getPowerCounts: () => ({ recordingCount: 0, recordingPreparationCount: 0 }) };
        const run = async () => {
            const model = new SeriesRepairManageModel(logger, config, recordedDB, stateDB, repairer, new SeriesMaintenanceLock(), recording, settingsDB);
            await model.start({ scope: 'all' });
            for (let i = 0; i < 400; i++) {
                const status = await model.getStatus();
                if (status.state !== 'running') return status;
                await new Promise(resolve => setTimeout(resolve, 5));
            }
            throw new Error('timeout');
        };

        const first = await run();
        assert.equal(first.state, 'completed');
        assert.equal(first.processed, 2, '不完全な 2 件だけ (手動確定は候補外)');

        const link1 = await seriesDB.findLink(1);
        assert.equal(link1.seriesId, series.id, '所属は変えない');
        assert.notEqual(link1.episodeId, null);
        assert.notEqual(link1.broadcastId, null);
        const episode1 = await seriesDB.findEpisodeById(link1.episodeId);
        assert.equal(episode1.episodeNumber, 3);
        assert.equal(episode1.title, '第三話');

        const link2 = await seriesDB.findLink(2);
        assert.equal((await seriesDB.findEpisodeById(link2.episodeId)).title, '第二話', 'サブタイトルは辞書由来で埋める');
        assert.equal((await stateDB.findByRecordedId(1)).state, 'succeeded');
        assert.equal((await stateDB.findByRecordedId(2)).state, 'succeeded');
        assert.equal(await stateDB.findByRecordedId(3), null, '手動確定は状態を作るだけで候補にはしない (手動確定は触らない)');

        const manual = await seriesDB.findLink(3);
        assert.equal(manual.episodeId, null);
        assert.equal(manual.broadcastId, null);

        // 2 回目: 補完が揃った録画は候補にならず、何も書かない
        const linkBefore = JSON.stringify([await seriesDB.findLink(1), await seriesDB.findLink(2)]);
        const second = await run();
        assert.equal(second.processed, 0);
        assert.equal(JSON.stringify([await seriesDB.findLink(1), await seriesDB.findLink(2)]), linkBefore);
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
