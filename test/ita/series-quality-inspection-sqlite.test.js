'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DataSource } = require('typeorm');
const VideoQualityInspectionDB = require('../../dist/model/db/VideoQualityInspectionDB').default;
const SeriesRepairStateDB = require('../../dist/model/db/SeriesRepairStateDB').default;
const Policy = require('../../dist/model/series/SeriesQualityInspectionPolicy');

const distDir = path.join(__dirname, '..', '..', 'dist');
const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error() {}, debug() {} } }) };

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

/**
 * テーブルへ 1 行入れる。NOT NULL で値の無い列には型に応じた仮の値を入れる (外部キーの親は先に作る)
 * @param ds DataSource
 * @param table テーブル名
 * @param values 列名 → 値
 * @return 挿入した行の id
 */
async function insertRow(ds, table, values) {
    const columns = await ds.query(`PRAGMA table_info("${table}")`);
    const names = [];
    const params = [];
    for (const column of columns) {
        if (column.pk === 1 && !(column.name in values)) continue;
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
    const result = await ds.query(
        `INSERT INTO "${table}" (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
        params,
    );
    return result;
}

async function insertRecorded(ds, id, extra = {}) {
    await insertRow(ds, 'recorded', {
        id,
        channelId: 1,
        channelName: 'テスト局',
        name: `番組${id}`,
        startAt: 1000,
        endAt: 61000,
        isRecording: 0,
        ...extra,
    });
}

async function insertVideoFile(ds, id, recordedId, extra = {}) {
    await insertRow(ds, 'video_file', {
        id,
        recordedId,
        parentDirectoryName: 'rec',
        filePath: `f${id}.ts`,
        type: 'ts',
        name: `f${id}.ts`,
        size: 1000,
        ...extra,
    });
}

async function openDB(ds) {
    const op = { getConnection: async () => ds };
    return { op, inspections: new VideoQualityInspectionDB(op), repairStates: new SeriesRepairStateDB(op) };
}

test('品質検査の migration は sqlite の全体の中で適用・取り消し・再適用できる', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-quality-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        assert.equal(await hasTable(ds, 'video_quality_inspection'), true);
        const indexes = await ds.query(`PRAGMA index_list("video_quality_inspection")`);
        assert.ok(indexes.some(row => row.name === 'IDX_video_quality_inspection_video_file' && row.unique === 1));
        while (await hasTable(ds, 'video_quality_inspection')) {
            await ds.undoLastMigration();
        }
        assert.equal(await hasTable(ds, 'video_quality_inspection'), false);
        assert.equal(await hasTable(ds, 'series_repair_state'), true, '直前の修復テーブルは残る');
        await ds.runMigrations();
        assert.equal(await hasTable(ds, 'video_quality_inspection'), true);
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('検査行は動画ファイルごとに 1 行。更新時に指定しない項目は既存の要約を残す', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-quality-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        const { inspections } = await openDB(ds);
        assert.equal(await inspections.findByVideoFileId(1), null);

        await inspections.save(
            1,
            10,
            {
                state: 'inspected',
                reason: null,
                attemptCount: 0,
                lastAttemptAt: 5,
                nextAttemptAt: null,
                inspectedAt: 5,
                analysisVersion: Policy.QUALITY_INSPECTION_ANALYSIS_VERSION,
                fileSize: 1000,
                fileMtimeMs: 77,
                summaryJson: '{"k":1}',
            },
            5,
        );
        await inspections.save(
            1,
            10,
            {
                state: 'storage-offline',
                reason: 'storage-offline',
                attemptCount: 0,
                lastAttemptAt: 9,
                nextAttemptAt: 99,
            },
            9,
        );
        const row = await inspections.findByVideoFileId(1);
        assert.equal(row.state, 'storage-offline');
        assert.equal(Number(row.nextAttemptAt), 99);
        // 保存先の切断では要約・サイズを上書きしない (旧い結果を捨てず、判定側で版とサイズで弾く)
        assert.equal(row.summaryJson, '{"k":1}');
        assert.equal(Number(row.fileSize), 1000);
        assert.equal(Number(row.fileMtimeMs), 77);
        assert.equal(Number(row.analysisVersion), Policy.QUALITY_INSPECTION_ANALYSIS_VERSION);
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('ページ分の動画ファイルの検査行をまとめて引き、件数は状態ごとに数える (件数 0 の状態も含む)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-quality-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        const { inspections } = await openDB(ds);
        const base = { lastAttemptAt: 1, nextAttemptAt: null };
        await inspections.save(1, 10, { state: 'inspected', reason: null, attemptCount: 0, ...base }, 1);
        await inspections.save(
            2,
            10,
            { state: 'analysis-failed', reason: 'ffprobe-error', attemptCount: 1, ...base },
            1,
        );
        await inspections.save(3, 11, { state: 'running', reason: null, attemptCount: 0, ...base }, 1);
        const found = await inspections.findByVideoFileIds([1, 2, 99]);
        assert.deepEqual(found.map(r => Number(r.videoFileId)).sort(), [1, 2]);
        assert.deepEqual(await inspections.findByVideoFileIds([]), []);

        assert.equal(await inspections.resetRunning(5), 1, 'running のまま残った行を pending へ戻す');
        const counts = await inspections.countByState();
        assert.equal(counts.pending, 1);
        assert.equal(counts.inspected, 1);
        assert.equal(counts['analysis-failed'], 1);
        assert.equal(counts['storage-offline'], 0);
        assert.equal(counts.excluded, 0);
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('検査候補は録画中の録画を除き、対象の絞り込み (録画・シリーズ) と id 順の続きを効かせる', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-quality-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        const { inspections } = await openDB(ds);
        await insertRecorded(ds, 1);
        await insertRecorded(ds, 2);
        await insertRecorded(ds, 3, { isRecording: 1 });
        await insertVideoFile(ds, 11, 1);
        await insertVideoFile(ds, 12, 2);
        await insertVideoFile(ds, 13, 3);
        await insertVideoFile(ds, 14, 1, { type: 'encoded', filePath: 'e.mp4' });
        await insertRow(ds, 'series', { id: 5, title: 'S', normalizedTitle: 's' });
        await insertRow(ds, 'recorded_series_link', {
            recordedId: 2,
            seriesId: 5,
            channelId: 1,
            matchMethod: 'title',
            confidence: 0,
            manualLock: 0,
            airType: 'unknown',
        });

        // 録画中 (13) は候補にしない
        const all = await inspections.findCandidates(0, 100, { scope: 'all' });
        assert.deepEqual(
            all.map(c => c.videoFileId),
            [11, 12, 14],
        );
        assert.equal(await inspections.countCandidates({ scope: 'all' }), 3);
        // id 順の続き (after) で続きから取れる
        assert.deepEqual(
            (await inspections.findCandidates(11, 100, { scope: 'all' })).map(c => c.videoFileId),
            [12, 14],
        );
        assert.deepEqual(
            (await inspections.findCandidates(0, 1, { scope: 'all' })).map(c => c.videoFileId),
            [11],
        );
        // 録画単位・シリーズ単位の絞り込み
        assert.deepEqual(
            (await inspections.findCandidates(0, 100, { scope: 'recorded', recordedIds: [2] })).map(c => c.videoFileId),
            [12],
        );
        assert.deepEqual(
            (await inspections.findCandidates(0, 100, { scope: 'series', seriesIds: [5] })).map(c => c.videoFileId),
            [12],
        );
        assert.deepEqual(await inspections.findCandidates(0, 100, { scope: 'series', seriesIds: [] }), []);
        // 候補の行は録画の開始・終了と保存先を持つ
        const first = all[0];
        assert.equal(first.recordedStartAt, 1000);
        assert.equal(first.recordedEndAt, 61000);
        assert.equal(first.parentDirectoryName, 'rec');
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('録画完了後の修復キュー登録: 未確定キューにある未紐付けの録画と話数未確定の録画だけ pending で登録し、無関係・手動の録画は登録しない', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgstation-quality-'));
    const ds = createDataSource(path.join(dir, 'database.db'));
    await ds.initialize();
    try {
        await ds.runMigrations();
        const { repairStates } = await openDB(ds);
        await insertRecorded(ds, 1);
        await insertRecorded(ds, 2);
        await insertRecorded(ds, 3);
        await insertRow(ds, 'series', { id: 5, title: 'S', normalizedTitle: 's' });
        await insertRow(ds, 'recorded_series_link', {
            recordedId: 2,
            seriesId: 5,
            channelId: 1,
            episodeId: null,
            matchMethod: 'title',
            confidence: 0,
            manualLock: 0,
            airType: 'unknown',
        });
        await insertRow(ds, 'recorded_series_link', {
            recordedId: 3,
            seriesId: 5,
            channelId: 1,
            episodeId: null,
            matchMethod: 'manual',
            confidence: 0,
            manualLock: 1,
            airType: 'unknown',
        });

        // 紐付けが無く未確定キューにも無い録画 (シリーズと関係のない録画) は登録しない (候補にならない行を増やさない)
        assert.equal(await repairStates.enqueueIfIncomplete(1, 100), false, '未確定キューに無い未紐付けの録画は対象外');
        assert.equal(await repairStates.findByRecordedId(1), null);
        await insertRow(ds, 'series_pending_match', {
            recordedId: 1,
            normalizedTitle: 'x',
            channelId: 1,
            candidatesJson: '[]',
            reason: 'source-unavailable',
            createdAt: 1,
        });
        assert.equal(await repairStates.enqueueIfIncomplete(1, 100), true, '未確定キューにある未紐付けの録画は対象');
        assert.equal((await repairStates.findByRecordedId(1)).state, 'pending');
        assert.equal(await repairStates.enqueueIfIncomplete(2, 100), true, '話数未確定の録画は対象');
        assert.equal(await repairStates.enqueueIfIncomplete(3, 100), false, '手動で紐付けた録画は対象外');
        assert.equal(await repairStates.findByRecordedId(3), null);

        // 再試行待ちの録画は期限を外して次回に拾えるようにする (試行回数は残す)
        await repairStates.save(
            1,
            { state: 'no-data', reason: 'source-no-data', attemptCount: 2, lastAttemptAt: 50, nextAttemptAt: 999999 },
            50,
        );
        assert.equal(await repairStates.enqueueIfIncomplete(1, 200), true);
        const again = await repairStates.findByRecordedId(1);
        assert.equal(again.state, 'pending');
        assert.equal(Number(again.attemptCount), 2);
        assert.equal(again.nextAttemptAt, null);
    } finally {
        await ds.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
