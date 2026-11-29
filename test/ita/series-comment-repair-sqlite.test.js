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
const AppSettingDB = require('../../dist/model/db/AppSettingDB').default;
const SeriesCommentRepairJournal = require('../../dist/model/series/SeriesCommentRepairJournal').default;
const SeriesCommentRepairModel = require('../../dist/model/series/SeriesCommentRepairModel').default;

const distDir = path.join(__dirname, '..', '..', 'dist');
const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error() {}, debug() {} } }) };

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

// 照会結果 (SyobocalProgramLookupResult) を作る
const own = (tid, comment, startAt, channelId) => ({
    match: {
        tid,
        count: 1,
        subTitle: `サブ${tid}`,
        comment,
        startAt,
        endAt: startAt + 1800000,
        exactStart: true,
        isRerun: false,
        isFirstEpisode: false,
        isFinalEpisode: false,
        viaKeyStation: false,
        chId: channelId,
        pid: 1,
        revision: 1,
        externalUpdatedAt: 1,
    },
    detail: '放送予定から特定',
});
const none = { match: null, detail: '該当なし' };
const failed = { match: null, detail: '取得失敗', unavailable: true };

async function waitIdle(model) {
    for (let i = 0; i < 1000; i++) {
        const status = await model.getStatus();
        if (status.running === false) return status;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('timeout waiting for the repair to finish');
}

// 旧データ (話数に放送回コメントが入った状態) を 3 作品ぶん作る
async function seedOldData(ds, seriesDB) {
    const base = { createdAt: 1, updatedAt: 1 };
    const s1 = await seriesDB.createSeries({
        title: '作品A',
        normalizedTitle: '作品a',
        preferredChannelId: 20,
        syobocalTid: 100,
        ...base,
    });
    const s2 = await seriesDB.createSeries({
        title: '作品B',
        normalizedTitle: '作品b',
        preferredChannelId: 20,
        syobocalTid: 200,
        ...base,
    });
    const s3 = await seriesDB.createSeries({
        title: '作品C',
        normalizedTitle: '作品c',
        preferredChannelId: 20,
        syobocalTid: 300,
        ...base,
    });
    const e1 = await seriesDB.createEpisode({
        seriesId: s1.id,
        seasonNumber: 1,
        episodeNumber: 1,
        episodeLabel: '第1話',
        title: null,
        comment: '定刻放送',
        commentSource: 'dictionary',
        airedAt: 1000,
        ...base,
    });
    const e2 = await seriesDB.createEpisode({
        seriesId: s2.id,
        seasonNumber: 1,
        episodeNumber: 1,
        episodeLabel: '第1話',
        title: null,
        comment: '30分繰り下げ',
        commentSource: 'dictionary',
        airedAt: 5000,
        ...base,
    });
    const e3 = await seriesDB.createEpisode({
        seriesId: s3.id,
        seasonNumber: 1,
        episodeNumber: 1,
        episodeLabel: '第1話',
        title: null,
        comment: '手動のコメント',
        commentSource: 'manual',
        airedAt: 9000,
        ...base,
    });

    // R1: 局 20 で本放送 / R2: 局 30 (県域局。自局の放送予定は無い)
    await insertRecorded(ds, 1, 20, '作品A 第1話', 1000);
    await insertRecorded(ds, 2, 30, '作品A 第1話', 1000);
    // R3: 局 20 / R4: 局 20 で照会が失敗する (保留)
    await insertRecorded(ds, 3, 20, '作品B 第1話', 5000);
    await insertRecorded(ds, 4, 20, '作品B 第1話', 7000);
    // R5: 手動の話数コメントの録画
    await insertRecorded(ds, 5, 20, '作品C 第1話', 9000);

    const link = (recordedId, seriesId, episodeId, channelId, startAt) =>
        seriesDB.saveLink({
            recordedId,
            seriesId,
            channelId,
            episodeId,
            broadcastId: null,
            airType: 'first',
            matchMethod: 'syobocal',
            confidence: 0.98,
            manualLock: false,
            createdAt: 1,
            updatedAt: 1,
        });
    await link(1, s1.id, e1.id, 20, 1000);
    await link(2, s1.id, e1.id, 30, 1000);
    await link(3, s2.id, e2.id, 20, 5000);
    await link(4, s2.id, e2.id, 20, 7000);
    await link(5, s3.id, e3.id, 20, 9000);

    return { s1: s1.id, s2: s2.id, s3: s3.id, e1: e1.id, e2: e2.id, e3: e3.id };
}

// 放送予定の照会の代わり (channelId:startAt → 結果)。関数の値は呼び出し時に評価する
function lookupFrom(map) {
    return {
        lookup: async (channelId, startAt) => {
            const value = map[`${channelId}:${startAt}`] ?? none;
            return typeof value === 'function' ? value() : value;
        },
        lookupDelayed: async () => null,
    };
}

const standardLookups = () => ({
    '20:1000': own(100, '定刻放送', 1000, 20),
    '30:1000': none,
    '20:5000': own(200, '30分繰り下げ', 5000, 20),
    '20:7000': failed,
    '20:9000': own(300, '手動のコメント', 9000, 20),
});

async function setup(dir, lookups) {
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    await ds.runMigrations();
    const op = { getConnection: async () => ds };
    const seriesDB = new SeriesDB(op, logger);
    const broadcastDB = new SeriesBroadcastDB(op);
    const settingsDB = new AppSettingDB(op, logger);
    const journal = new SeriesCommentRepairJournal(logger);
    const backfill = { getStatus: async () => ({ state: 'idle' }) };
    const ids = await seedOldData(ds, seriesDB);
    const model = new SeriesCommentRepairModel(
        logger,
        seriesDB,
        broadcastDB,
        settingsDB,
        lookupFrom(lookups),
        journal,
        backfill,
        { tryAcquire: () => true, release: () => {}, current: () => null },
    );
    return { ds, seriesDB, broadcastDB, model, ids };
}

// 録画・話数・放送回の現在値をまとめて読む
async function snapshot(ds) {
    const episodes = await ds.query(`SELECT id, comment, commentSource FROM series_episode ORDER BY id`);
    const links = await ds.query(`SELECT recordedId, broadcastId FROM recorded_series_link ORDER BY recordedId`);
    const broadcasts = await ds.query(
        `SELECT id, channelId, startAt, comment, seriesId FROM series_broadcast ORDER BY id`,
    );
    return { episodes, links, broadcasts };
}

const withJournal = async fn => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-comment-repair-'));
    const previous = process.env.EPGSTATION_COMMENT_REPAIR_JOURNAL_DIR;
    process.env.EPGSTATION_COMMENT_REPAIR_JOURNAL_DIR = path.join(dir, 'journal');
    try {
        await fn(dir);
    } finally {
        if (previous === undefined) delete process.env.EPGSTATION_COMMENT_REPAIR_JOURNAL_DIR;
        else process.env.EPGSTATION_COMMENT_REPAIR_JOURNAL_DIR = previous;
        fs.rmSync(dir, { recursive: true, force: true });
    }
};

test('修復は旧データを放送回へ移し替え、手動・保留・照会不能の旧データは残す', async () => {
    await withJournal(async dir => {
        const { ds, seriesDB, model, ids } = await setup(dir, standardLookups());
        try {
            const before = await snapshot(ds);
            assert.equal(before.episodes.find(e => e.id === ids.e1).comment, '定刻放送');

            // ドライラン: DB は変わらず、件数だけ出る
            await model.start({ dryRun: true });
            const dry = (await waitIdle(model)).dryRun;
            assert.equal(dry.state, 'completed');
            assert.equal(dry.counts.linked, 2);
            assert.equal(dry.counts.broadcastsCreated, 2);
            assert.equal(dry.counts.episodesMigrated, 1);
            assert.equal(dry.counts.episodesDeferred, 1);
            assert.equal(dry.counts.pending, 1);
            assert.equal(dry.counts.manualSkipped, 1);
            assert.equal(dry.counts.noBroadcast, 1);
            assert.deepEqual(await snapshot(ds), before);

            // 本実行
            await model.start({});
            const run = (await waitIdle(model)).run;
            assert.equal(run.state, 'completed');
            assert.equal(run.counts.episodesMigrated, 1);

            const after = await snapshot(ds);
            // 話数 e1 は放送回由来と確定して空になり、放送回に定刻放送が入る
            const e1 = after.episodes.find(e => e.id === ids.e1);
            assert.deepEqual(
                { comment: e1.comment, commentSource: e1.commentSource },
                { comment: null, commentSource: null },
            );
            const b1 = after.broadcasts.find(b => b.startAt === 1000 && b.channelId === 20);
            assert.equal(b1.comment, '定刻放送');
            assert.equal(after.links.find(l => l.recordedId === 1).broadcastId, b1.id);
            // 県域局の録画は放送回を作らない
            assert.equal(after.links.find(l => l.recordedId === 2).broadcastId, null);
            // 照会失敗のあった話数 e2 は残し、放送回だけ紐付ける
            assert.equal(after.episodes.find(e => e.id === ids.e2).comment, '30分繰り下げ');
            assert.notEqual(after.links.find(l => l.recordedId === 3).broadcastId, null);
            assert.equal(after.links.find(l => l.recordedId === 4).broadcastId, null);
            // 手動の話数は録画も含めて触らない
            assert.equal(after.episodes.find(e => e.id === ids.e3).commentSource, 'manual');
            assert.equal(after.links.find(l => l.recordedId === 5).broadcastId, null);

            // 録画一覧では話数コメントが消え、放送回コメントが出る
            const listed = await seriesDB.listRecorded(ids.s1);
            const row1 = listed.find(r => r.recordedId === 1);
            assert.equal(row1.episodeComment, null);
            assert.equal(row1.broadcastComment, '定刻放送');

            // ロールバック: 元の旧データに戻り、作った放送回は消える
            const rolled = await model.rollback(run.runId);
            assert.equal(rolled.rollback.conflicts.length, 0);
            assert.deepEqual(await snapshot(ds), before);
        } finally {
            await ds.destroy();
        }
    });
});

test('中断した修復は完了した作品を保存し、再開すると一括で実行したときと同じ結果になる', async () => {
    await withJournal(async dir => {
        let model;
        let calls = 0;
        const lookups = standardLookups();
        // 作品 A の最後の照会 (局 30) の処理中に中断を要求する。作品 A は完了して適用され、作品 B 以降は未処理で残る
        lookups['30:1000'] = () => {
            calls++;
            if (calls === 1) void model.cancel();
            return none;
        };
        const env = await setup(dir, lookups);
        model = env.model;
        const ds = env.ds;
        try {
            await model.start({});
            const interrupted = (await waitIdle(model)).run;
            assert.equal(interrupted.state, 'canceled');
            assert.equal(interrupted.resumable, true);
            assert.equal(interrupted.lastSeriesId, env.ids.s1);
            // 完了した作品 A は適用済み、未処理の作品 B は旧データのまま
            const midway = await snapshot(ds);
            assert.equal(midway.episodes.find(e => e.id === env.ids.e1).comment, null);
            assert.equal(midway.episodes.find(e => e.id === env.ids.e2).comment, '30分繰り下げ');

            await model.start({});
            const finished = (await waitIdle(model)).run;
            assert.equal(finished.runId, interrupted.runId);
            assert.equal(finished.state, 'completed');
            assert.equal(finished.lastSeriesId, env.ids.s3);

            const done = await snapshot(ds);
            assert.equal(done.episodes.find(e => e.id === env.ids.e1).comment, null);
            assert.equal(done.episodes.find(e => e.id === env.ids.e2).comment, '30分繰り下げ');
            assert.equal(done.episodes.find(e => e.id === env.ids.e3).commentSource, 'manual');
        } finally {
            await ds.destroy();
        }
    });
});

test('ロールバックは途中で手が入った項目を戻さず、残りは元に戻す', async () => {
    await withJournal(async dir => {
        const { ds, model, ids } = await setup(dir, standardLookups());
        try {
            await model.start({});
            const run = (await waitIdle(model)).run;

            // 修復後にユーザーが話数コメントを書き換えた
            await ds.query(`UPDATE series_episode SET comment = ?, commentSource = ? WHERE id = ?`, [
                '手で書いた',
                'manual',
                ids.e1,
            ]);

            const rolled = await model.rollback(run.runId);
            assert.equal(rolled.rollback.conflicts.length, 1);
            const after = await snapshot(ds);
            assert.equal(after.episodes.find(e => e.id === ids.e1).comment, '手で書いた');
            // 放送回の作成と紐付けは元に戻る
            assert.equal(after.links.find(l => l.recordedId === 1).broadcastId, null);
            assert.equal(
                after.broadcasts.find(b => b.startAt === 1000 && b.channelId === 20),
                undefined,
            );
        } finally {
            await ds.destroy();
        }
    });
});
