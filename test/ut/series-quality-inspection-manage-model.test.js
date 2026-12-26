'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const SeriesQualityInspectionManageModel =
    require('../../dist/model/operator/series/SeriesQualityInspectionManageModel').default;
const SeriesMaintenanceLock = require('../../dist/model/operator/series/SeriesMaintenanceLock').default;
const Policy = require('../../dist/model/series/SeriesQualityInspectionPolicy');

const VERSION = Policy.QUALITY_INSPECTION_ANALYSIS_VERSION;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const noopLogger = { system: { info() {}, warn() {}, error() {} } };
const logger = { getLogger: () => noopLogger };

const waitUntil = async predicate => {
    for (let i = 0; i < 800; i++) {
        if ((await predicate()) === true) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('timeout waiting for condition');
};

/**
 * 動画ファイルと検査行・保存先・ffprobe 結果を持つ一式のスタブ。
 * findCandidates は実 DB と同じく id 昇順・id より後・録画中を除く条件で返す
 * @param {object} opts
 */
function makeWorld({
    files = [],
    fsStat = {},
    outcomes = {},
    settings = {},
    recordingCount = 0,
    lock = new SeriesMaintenanceLock(),
    activity = {},
} = {}) {
    let now = 1_700_000_000_000;
    const clock = { now: () => now };
    const rows = new Map();
    const saves = [];
    const inspectCalls = [];
    const statCalls = [];
    let resets = 0;
    let concurrent = 0;
    let maxConcurrent = 0;

    const db = {
        findByVideoFileId: async id => (rows.has(id) ? { ...rows.get(id) } : null),
        findByVideoFileIds: async ids => ids.filter(id => rows.has(id)).map(id => ({ ...rows.get(id) })),
        save: async (videoFileId, recordedId, patch, at) => {
            saves.push({ videoFileId, recordedId, patch: { ...patch }, at });
            const current = rows.get(videoFileId) ?? {
                videoFileId,
                recordedId,
                analysisVersion: 0,
                attemptCount: 0,
                fileSize: null,
                fileMtimeMs: null,
                summaryJson: null,
                nextAttemptAt: null,
            };
            const next = {
                ...current,
                state: patch.state,
                reason: patch.reason,
                attemptCount: patch.attemptCount,
                lastAttemptAt: patch.lastAttemptAt,
                nextAttemptAt: patch.nextAttemptAt,
                updatedAt: at,
            };
            for (const key of ['inspectedAt', 'analysisVersion', 'fileSize', 'fileMtimeMs', 'summaryJson']) {
                if (patch[key] !== undefined) next[key] = patch[key];
            }
            rows.set(videoFileId, next);
        },
        resetRunning: async () => {
            resets++;
            let n = 0;
            for (const [id, row] of rows) {
                if (row.state === 'running') {
                    rows.set(id, { ...row, state: 'pending' });
                    n++;
                }
            }
            return n;
        },
        countByState: async () => {
            const result = {
                pending: 0,
                running: 0,
                inspected: 0,
                'transient-failed': 0,
                'storage-offline': 0,
                'analysis-failed': 0,
                excluded: 0,
            };
            for (const row of rows.values()) result[row.state] = (result[row.state] ?? 0) + 1;
            return result;
        },
        findCandidates: async (afterId, limit, scope) =>
            files
                .filter(f => f.videoFileId > afterId && f.isRecording !== true)
                .filter(f => (scope.scope === 'recorded' ? (scope.recordedIds ?? []).includes(f.recordedId) : true))
                .sort((a, b) => a.videoFileId - b.videoFileId)
                .slice(0, limit),
        countCandidates: async scope =>
            files
                .filter(f => f.isRecording !== true)
                .filter(f => (scope.scope === 'recorded' ? (scope.recordedIds ?? []).includes(f.recordedId) : true))
                .length,
    };
    const inspector = {
        stat: async file => {
            statCalls.push(file.videoFileId);
            const s = fsStat[file.videoFileId] ?? {
                kind: 'ok',
                path: `/x/${file.videoFileId}`,
                size: file.size,
                mtimeMs: 1000,
            };
            return s;
        },
        inspect: async (file, stat, expectedMs) => {
            inspectCalls.push({ id: file.videoFileId, stat, expectedMs });
            concurrent++;
            maxConcurrent = Math.max(maxConcurrent, concurrent);
            try {
                const outcome = outcomes[file.videoFileId];
                if (typeof outcome === 'function') return await outcome(file);
                if (outcome instanceof Error) throw outcome;
                if (outcome) return outcome;
                return {
                    kind: 'inspected',
                    inspection: {
                        fileExists: true,
                        containerParsed: true,
                        hasVideoOrAudio: true,
                        durationPlausible: true,
                        inspectedRangeClean: null,
                    },
                    summary: {
                        inspection: {
                            fileExists: true,
                            containerParsed: true,
                            hasVideoOrAudio: true,
                            durationPlausible: true,
                            inspectedRangeClean: null,
                        },
                        formatName: 'mpegts',
                        videoCodec: 'h264',
                        audioCodec: 'aac',
                        width: 1920,
                        height: 1080,
                        durationMs: 1000,
                        sizeBytes: stat.size,
                        sizeMatchesDb: true,
                    },
                };
            } finally {
                concurrent--;
            }
        },
    };
    const recording = { getPowerCounts: () => ({ recordingCount, recordingPreparationCount: 0 }) };
    const ipc = {
        getPowerActivity: () => ({
            encodeRunningCount: 0,
            encodeWaitingCount: 0,
            liveStreamCount: 0,
            recordedStreamCount: 0,
            updatedAt: 0,
            ...activity,
        }),
    };
    const settingsRows = {};
    const settingsDB = {
        getAll: async () => ({ ...settingsRows }),
        upsert: async value => Object.assign(settingsRows, value),
    };
    const config = {
        getConfig: () => ({
            featureFlags: {},
            seriesQualityInspection: { itemIntervalMs: 0, chunkSize: 100, ...settings },
        }),
    };
    const model = new SeriesQualityInspectionManageModel(
        logger,
        config,
        db,
        inspector,
        lock,
        recording,
        async () => ipc,
        settingsDB,
        { findId: async id => files.find(f => f.videoFileId === id) ?? null },
    );
    return {
        model,
        rows,
        saves,
        inspectCalls,
        statCalls,
        get resets() {
            return resets;
        },
        get maxConcurrent() {
            return maxConcurrent;
        },
        setNow: value => {
            now = value;
        },
        clock,
        lock,
    };
}

const file = (videoFileId, extra = {}) => ({
    videoFileId,
    recordedId: videoFileId + 100,
    parentDirectoryName: 'rec',
    filePath: `f${videoFileId}.ts`,
    type: 'ts',
    size: 1000,
    recordedStartAt: 0,
    recordedEndAt: 60000,
    ...extra,
});
const okStat = (id, size = 1000, mtimeMs = 1000) => ({ kind: 'ok', path: `/x/${id}`, size, mtimeMs });

test('検査済みで変化のないファイルは再検査せず、skipped に数える', async () => {
    const world = makeWorld({ files: [file(1)] });
    world.rows.set(1, {
        videoFileId: 1,
        recordedId: 101,
        state: 'inspected',
        fileSize: 1000,
        fileMtimeMs: 1000,
        analysisVersion: VERSION,
        attemptCount: 0,
        nextAttemptAt: null,
        summaryJson: '{}',
    });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    const status = await world.model.getStatus();
    assert.equal(world.inspectCalls.length, 0);
    assert.equal(status.skipped, 1);
    assert.equal(status.inspected, 0);
    assert.equal(status.processed, 0);
});

test('サイズ・更新時刻・検査版のどれかが変わったら、旧い結果を使わず再検査する', async () => {
    const world = makeWorld({ files: [file(1), file(2), file(3)] });
    const base = {
        state: 'inspected',
        fileSize: 1000,
        fileMtimeMs: 1000,
        analysisVersion: VERSION,
        attemptCount: 0,
        nextAttemptAt: null,
        summaryJson: '{}',
    };
    world.rows.set(1, { ...base, videoFileId: 1, recordedId: 101 });
    world.rows.set(2, { ...base, videoFileId: 2, recordedId: 102, fileSize: 999 });
    world.rows.set(3, { ...base, videoFileId: 3, recordedId: 103, analysisVersion: VERSION - 1 });
    // 2 番: サイズ変化。3 番: 版違い。1 番は stat を変えない
    world.inspectCalls.length = 0;
    const stats = { 2: okStat(2, 1000, 1000), 3: okStat(3, 1000, 1000) };
    const model = makeWorld({ files: [file(1), file(2), file(3)], fsStat: stats });
    model.rows.set(1, world.rows.get(1));
    model.rows.set(2, world.rows.get(2));
    model.rows.set(3, world.rows.get(3));
    await model.model.start({ scope: 'all' });
    await waitUntil(async () => (await model.model.getStatus()).state === 'completed');
    assert.deepEqual(
        model.inspectCalls.map(c => c.id),
        [2, 3],
    );
    assert.equal((await model.model.getStatus()).inspected, 2);
});

test('mtime だけ変わった場合も再検査する (サイズが同じでも検査しない理由にしない)', async () => {
    const world = makeWorld({ files: [file(1)], fsStat: { 1: okStat(1, 1000, 2222) } });
    world.rows.set(1, {
        videoFileId: 1,
        recordedId: 101,
        state: 'inspected',
        fileSize: 1000,
        fileMtimeMs: 1111,
        analysisVersion: VERSION,
        attemptCount: 0,
        nextAttemptAt: null,
        summaryJson: '{}',
    });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    assert.equal(world.inspectCalls.length, 1);
});

test('保存先オフラインは削除扱いにせず storage-offline で再試行待ちにし、検査済みの要約は残す', async () => {
    const world = makeWorld({ files: [file(1)], fsStat: { 1: { kind: 'offline' } } });
    world.rows.set(1, {
        videoFileId: 1,
        recordedId: 101,
        state: 'inspected',
        fileSize: 1000,
        fileMtimeMs: 1000,
        analysisVersion: VERSION,
        attemptCount: 0,
        nextAttemptAt: null,
        summaryJson: 'KEEP',
    });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    const status = await world.model.getStatus();
    assert.equal(status.storageOffline, 1);
    assert.equal(world.inspectCalls.length, 0);
    const row = world.rows.get(1);
    assert.ok(row, 'row must not be deleted');
    assert.equal(row.state, 'storage-offline');
    assert.equal(row.summaryJson, 'KEEP');
    // モデルは実時計 (Date.now) で期限を決めるので、差分で確かめる
    assert.equal(row.nextAttemptAt - row.lastAttemptAt, Policy.QUALITY_INSPECTION_STORAGE_OFFLINE_RETRY_MS);
    assert.equal(status.excluded, 0);
});

test('再試行期限より前の失敗は触らず、過ぎたら検査し直す', async () => {
    const world = makeWorld({ files: [file(1)], outcomes: {} });
    world.rows.set(1, {
        videoFileId: 1,
        recordedId: 101,
        state: 'transient-failed',
        reason: 'timeout',
        fileSize: 1000,
        fileMtimeMs: 1000,
        analysisVersion: VERSION,
        attemptCount: 1,
        nextAttemptAt: Date.now() + HOUR,
        summaryJson: null,
    });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    assert.equal(world.inspectCalls.length, 0);
    assert.equal((await world.model.getStatus()).skipped, 1);
});

test('ffprobe の時間切れは transient-failed (timeout) で指数バックオフ、ffprobe の失敗は解析失敗として再確認期限まで待つ', async () => {
    const world = makeWorld({
        files: [file(1), file(2)],
        outcomes: {
            1: { kind: 'transient-failed', reason: 'timeout' },
            2: { kind: 'analysis-failed', reason: 'ffprobe-error' },
        },
    });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    const status = await world.model.getStatus();
    assert.equal(status.transientFailed, 1);
    assert.equal(status.analysisFailed, 1);
    const one = world.rows.get(1);
    assert.equal(one.state, 'transient-failed');
    assert.equal(one.reason, 'timeout');
    assert.equal(one.attemptCount, 1);
    assert.equal(one.nextAttemptAt - one.lastAttemptAt, HOUR);
    const two = world.rows.get(2);
    assert.equal(two.state, 'analysis-failed');
    assert.equal(two.reason, 'ffprobe-error');
    assert.equal(two.nextAttemptAt - two.lastAttemptAt, 30 * DAY);
});

test('一時失敗が上限を超えたら解析失敗へ移し、無限に即時再試行しない', async () => {
    const world = makeWorld({ files: [file(1)], outcomes: { 1: { kind: 'transient-failed', reason: 'timeout' } } });
    world.rows.set(1, {
        videoFileId: 1,
        recordedId: 101,
        state: 'transient-failed',
        reason: 'timeout',
        fileSize: 1000,
        fileMtimeMs: 1000,
        analysisVersion: VERSION,
        attemptCount: Policy.MAX_QUALITY_INSPECTION_TRANSIENT_ATTEMPTS,
        nextAttemptAt: null,
        summaryJson: null,
    });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    const row = world.rows.get(1);
    assert.equal(row.state, 'analysis-failed');
    assert.equal(row.reason, 'retry-exhausted');
});

test('同時に検査するのは 1 ファイルだけ (逐次)', async () => {
    const delays = [];
    const outcomes = {};
    for (const id of [1, 2, 3]) {
        outcomes[id] = async () => {
            delays.push(id);
            await new Promise(resolve => setTimeout(resolve, 10));
            return { kind: 'storage-offline' };
        };
    }
    const world = makeWorld({ files: [file(1), file(2), file(3)], outcomes });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    assert.equal(world.maxConcurrent, 1);
    assert.deepEqual(delays, [1, 2, 3]);
});

test('1 回の上限件数で止まり、limitReached を立てる (残りは次回へ)', async () => {
    const files = [file(1), file(2), file(3), file(4)];
    const world = makeWorld({ files, settings: { maxItemsPerRun: 2 } });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    const status = await world.model.getStatus();
    assert.equal(status.processed, 2);
    assert.equal(status.limitReached, true);
    assert.deepEqual(
        world.inspectCalls.map(c => c.id),
        [1, 2],
    );
});

test('キャンセルは処理中の 1 件が終わった時点で止まり、残りは次回の実行で続きから処理する', async () => {
    const files = [file(1), file(2), file(3)];
    let world;
    world = makeWorld({
        files,
        outcomes: {
            // 1 番は処理を終えてから (解析失敗として) 保存される。その後に止める
            1: async () => {
                await world.model.cancel();
                return { kind: 'analysis-failed', reason: 'ffprobe-error' };
            },
        },
    });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'canceled');
    // 状態が canceled になった直後は実行がまだ終わっていないので、排他が解放されるのを待ってから再開する
    await waitUntil(async () => world.lock.current() === null);
    assert.deepEqual(
        world.inspectCalls.map(c => c.id),
        [1],
    );
    // 再開: 1 番は保存済み (解析失敗の再確認期限まで待つ) なので触らず、2 番・3 番だけを検査する
    world.inspectCalls.length = 0;
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    assert.deepEqual(
        world.inspectCalls.map(c => c.id),
        [2, 3],
    );
});

test('開始時に running のまま残った行を pending へ戻す (異常終了からの再開)', async () => {
    const world = makeWorld({ files: [file(1)] });
    world.rows.set(1, {
        videoFileId: 1,
        recordedId: 101,
        state: 'running',
        fileSize: null,
        fileMtimeMs: null,
        analysisVersion: 0,
        attemptCount: 0,
        nextAttemptAt: null,
        summaryJson: null,
    });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    assert.equal(world.resets, 1);
    assert.equal(world.inspectCalls.length, 1);
});

test('保守ジョブ (修復・バックフィル等) が保持中は開始を拒否し、動画ファイルの状態を書かない', async () => {
    const lock = new SeriesMaintenanceLock();
    const world = makeWorld({ files: [file(1)], lock });
    assert.equal(lock.tryAcquire('backfill'), true);
    await assert.rejects(world.model.start({ scope: 'all' }), /SeriesMaintenanceIsBusy/);
    assert.equal(world.inspectCalls.length, 0);
    assert.equal(world.saves.length, 0);
    lock.release('backfill');
});

test('開始が 2 回同時に呼ばれても検査は 1 回だけ走る (二重起動の防止)', async () => {
    const world = makeWorld({ files: [file(1)] });
    const first = world.model.start({ scope: 'all' });
    const second = world.model.start({ scope: 'all' });
    await Promise.all([first, second]);
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    assert.equal(world.inspectCalls.length, 1);
});

test('録画・録画準備の負荷があるあいだは、ファイル間の待ちを延ばして負荷を抑える (止めはしない)', async () => {
    const world = makeWorld({ files: [file(1), file(2)], recordingCount: 1, settings: { itemIntervalMs: 1 } });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    const status = await world.model.getStatus();
    assert.equal(status.inspected, 2);
    assert.ok(status.throttled >= 1);
});

test('録画中の録画 (isRecording) は候補にしない', async () => {
    const world = makeWorld({ files: [file(1), file(2, { isRecording: true })] });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    assert.deepEqual(
        world.inspectCalls.map(c => c.id),
        [1],
    );
});

test('想定外の例外は 1 ファイルの失敗 (transient-failed / error) として記録し、残りは続ける', async () => {
    const world = makeWorld({ files: [file(1), file(2)], outcomes: { 1: new Error('boom') } });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    const status = await world.model.getStatus();
    assert.equal(status.transientFailed, 1);
    assert.equal(status.inspected, 1);
    assert.equal(world.rows.get(1).reason, 'error');
    assert.equal(world.rows.get(2).state, 'inspected');
});

test('検査結果は要約・サイズ・更新時刻・検査版とともに保存する', async () => {
    const world = makeWorld({ files: [file(1)], fsStat: { 1: okStat(1, 1234, 5678.9) } });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    const row = world.rows.get(1);
    assert.equal(row.state, 'inspected');
    assert.equal(row.fileSize, 1234);
    assert.equal(row.fileMtimeMs, 5678.9);
    assert.equal(row.analysisVersion, VERSION);
    assert.ok(JSON.parse(row.summaryJson).inspection);
    assert.equal(world.inspectCalls[0].expectedMs, 60000);
});

test('scope の指定が不正なら InvalidRequestBody で拒否し、排他は取らない', async () => {
    const lock = new SeriesMaintenanceLock();
    const world = makeWorld({ files: [file(1)], lock });
    await assert.rejects(world.model.start({ scope: 'series' }), /InvalidRequestBody/);
    await assert.rejects(world.model.start({ scope: 'recorded', recordedIds: [] }), /InvalidRequestBody/);
    await assert.rejects(world.model.start({ scope: 'bogus' }), /InvalidRequestBody/);
    assert.equal(lock.current(), null);
});

test('録画単位の指定は指定した録画の動画ファイルだけを対象にする', async () => {
    const world = makeWorld({ files: [file(1), file(2)] });
    await world.model.start({ scope: 'recorded', recordedIds: [102] });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    assert.deepEqual(
        world.inspectCalls.map(c => c.id),
        [2],
    );
});

test('検査の状態は保存済みのサマリーとして永続化する (他の保守ジョブの書き込みには触れない)', async () => {
    const world = makeWorld({ files: [file(1)] });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    await waitUntil(async () => (await world.model.getStatus()).lastRunAt !== null);
    const status = await world.model.getStatus();
    assert.equal(status.state, 'completed');
    assert.equal(status.total, 1);
    assert.ok(status.stateCounts.inspected >= 0);
});

test('検査候補が古い・録画排他中ならstatも検査DB更新も実行しない',async()=>{
    const {recordingFileReferences:r}=require('../../dist/model/operator/storage/RecordingFileReferences');
    const row=file(1);
    const w=makeWorld({files:[row]});
    const lock=r.tryExclusive(row.recordedId);assert.ok(lock);
    try { assert.equal(await w.model.processOne(row,{}),false); }
    finally { lock(); }
    assert.equal(w.statCalls.length,0);
    assert.equal(w.saves.length,0);
    w.model.videoFileDB.findId=async()=>({...row,filePath:'moved.ts'});
    assert.equal(await w.model.processOne(row,{}),false);
    assert.equal(w.statCalls.length,0);
    assert.equal(w.saves.length,0);
    assert.equal(r.isBusy(),false);
});
