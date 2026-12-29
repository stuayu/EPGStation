'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
require('reflect-metadata');
const HeavyAnalysisManageModel = require('../../dist/model/recorded/analysis/HeavyAnalysisManageModel').default;
const { recordHeavyAnalysisBenchmark } = require('../../dist/model/recorded/analysis/HeavyAnalysisGate');

const loggerModel = {
    getLogger: () => ({ system: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }),
};

function createManager(config, state = {}) {
    const jobs = [];
    const recordedDB = {
        findId: async () => ({ id: 12, isRecording: false, recordingStatus: 'completed', startAt: 0, endAt: 10000 }),
        findAll: async () => [state.active === true ? [{ id: 99 }] : [], state.active === true ? 1 : 0],
    };
    const reserveDB = { findTimeRanges: async () => (state.upcoming === true ? [{ id: 7 }] : []) };
    const thumbnailManage = {
        enqueueAnalysisJob: async job => {
            jobs.push(job);
            await job();
        },
    };
    const manager = new HeavyAnalysisManageModel(
        { getConfig: () => config },
        recordedDB,
        reserveDB,
        thumbnailManage,
        loggerModel,
        {},
        {},
    );
    return { manager, jobs, recordedDB, reserveDB };
}

async function waitUntil(predicate) {
    for (let i = 0; i < 400; i++) {
        if (predicate()) return;
        await new Promise(resolve => setImmediate(resolve));
    }
    throw new Error('timeout waiting for condition');
}

test('D1 は試験合格後だけ既存の直列解析キューへ追加する', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-d12-queue-'));
    const benchmarkPath = path.join(dir, 'result.json');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const config = {
        ffmpeg: 'ffmpeg-local',
        heavyAnalysis: {
            windowStart: '00:00',
            windowEnd: '00:00',
            recordingStartGuardMinutes: 0,
            maxActiveRecordings: 0,
            d1: { enabled: true, command: 'whisper-local', args: ['-f', '%INPUT%'] },
        },
    };
    recordHeavyAnalysisBenchmark(
        config,
        'd1',
        { elapsedMs: 1000, programDurationMs: 10000, passed: true, testedAt: 1800000000000 },
        benchmarkPath,
    );
    const { manager, jobs } = createManager(config);
    manager.benchmarkPath = benchmarkPath;
    manager.indexJob = { transcribe: async () => 1 };
    manager.enqueue('d1', 12);
    await waitUntil(() => jobs.length === 1);
    assert.equal(jobs.length, 1);

    const disabled = {
        ...config,
        heavyAnalysis: { ...config.heavyAnalysis, d1: { ...config.heavyAnalysis.d1, enabled: false } },
    };
    const other = createManager(disabled);
    other.manager.benchmarkPath = benchmarkPath;
    other.manager.indexJob = {
        transcribe: async () => {
            throw new Error('should not run');
        },
    };
    other.manager.enqueue('d1', 12);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(other.jobs.length, 0);
});

test('稼働中 Operator は再起動なしで外部の合格記録を次の自動解析判定に反映する', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-d12-live-gate-'));
    const benchmarkPath = path.join(dir, 'result.json');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const config = {
        ffmpeg: 'ffmpeg-local',
        heavyAnalysis: {
            windowStart: '00:00',
            windowEnd: '00:00',
            recordingStartGuardMinutes: 0,
            maxActiveRecordings: 0,
            d1: { enabled: true, command: 'whisper-local', args: ['-f', '%INPUT%'] },
        },
    };
    const { manager, jobs } = createManager(config);
    manager.benchmarkPath = benchmarkPath;
    manager.indexJob = { transcribe: async () => 1 };
    manager.enqueue('d1', 12);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(jobs.length, 0);

    recordHeavyAnalysisBenchmark(
        config,
        'd1',
        { elapsedMs: 1000, programDurationMs: 10000, passed: true, testedAt: 1800000000000 },
        benchmarkPath,
    );
    manager.enqueue('d1', 12);
    await waitUntil(() => jobs.length === 1);
    assert.equal(jobs.length, 1);
});

test('自動解析は録画中・録画開始直前にブロックされる', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-d12-recording-gate-'));
    const benchmarkPath = path.join(dir, 'result.json');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const config = {
        ffmpeg: 'ffmpeg-local',
        heavyAnalysis: {
            windowStart: '00:00',
            windowEnd: '00:00',
            recordingStartGuardMinutes: 15,
            maxActiveRecordings: 0,
        },
    };
    const { manager } = createManager(config, { active: true });
    manager.now = () => new Date(2026, 0, 1, 3, 0).getTime();
    assert.match(await manager.getBlockReason(false), /active recordings/);

    const upcoming = createManager(config, { upcoming: true });
    upcoming.manager.now = () => new Date(2026, 0, 1, 3, 0).getTime();
    assert.equal(await upcoming.manager.getBlockReason(false), 'a recording is starting soon');
    fs.rmSync(benchmarkPath, { force: true });
});

test('試験は同じキューで実行し所要時間を永続化する', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-d12-benchmark-run-'));
    const benchmarkPath = path.join(dir, 'result.json');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const config = {
        ffmpeg: 'ffmpeg-local',
        heavyAnalysis: {
            windowStart: '00:00',
            windowEnd: '00:00',
            recordingStartGuardMinutes: 0,
            maxActiveRecordings: 0,
            d2: { enabled: false, command: 'tesseract-local', args: ['%INPUT%', 'stdout'] },
        },
    };
    const { manager, jobs } = createManager(config);
    manager.benchmarkPath = benchmarkPath;
    manager.indexJob = { recognizeTelops: async () => 5 };
    let samplerStopped = false;
    manager.resourceSampler = {
        start: onSample => {
            onSample({ cpuPercent: 21, gpuPercent: 40 });
            onSample({ cpuPercent: 63, gpuPercent: 80 });
        },
        stop: async () => {
            samplerStopped = true;
        },
    };
    const queued = await manager.startBenchmark('d2', 12);
    assert.equal(queued.status, 'queued');
    await waitUntil(() => manager.getBenchmarkStatus(queued.jobId)?.status === 'completed');
    const result = manager.getBenchmarkStatus(queued.jobId);
    assert.equal(jobs.length, 1);
    assert.equal(result.status, 'completed');
    assert.equal(result.passed, true);
    assert.equal(result.cpuUtilizationAveragePercent, 42);
    assert.equal(result.cpuUtilizationMaxPercent, 63);
    assert.equal(result.gpuUtilizationAvailable, true);
    assert.equal(result.gpuUtilizationAveragePercent, 60);
    assert.equal(result.gpuUtilizationMaxPercent, 80);
    assert.equal(samplerStopped, true);
    assert.equal(fs.existsSync(benchmarkPath), true);
    const stored = JSON.parse(fs.readFileSync(benchmarkPath, 'utf8')).results.d2;
    assert.equal(stored.cpuUtilizationAveragePercent, 42);
    assert.equal(stored.gpuUtilizationMaxPercent, 80);
});

test('GPU 使用率を取得できない試験は値を省略して計測器を停止する', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-d12-benchmark-no-gpu-'));
    const benchmarkPath = path.join(dir, 'result.json');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const config = {
        ffmpeg: 'ffmpeg-local',
        heavyAnalysis: { d2: { command: 'tesseract-local', args: ['%INPUT%', 'stdout'] } },
    };
    const { manager } = createManager(config);
    manager.benchmarkPath = benchmarkPath;
    manager.indexJob = { recognizeTelops: async () => 5 };
    manager.resourceSampler = {
        start: onSample => onSample({ cpuPercent: 0 }),
        stop: async () => {},
    };
    const queued = await manager.startBenchmark('d2', 12);
    await waitUntil(() => manager.getBenchmarkStatus(queued.jobId)?.status === 'completed');
    const result = manager.getBenchmarkStatus(queued.jobId);
    assert.equal(result.gpuUtilizationAvailable, false);
    assert.equal('gpuUtilizationAveragePercent' in result, false);
    assert.equal('gpuUtilizationMaxPercent' in result, false);
});

test('試験失敗時も計測器を停止し、取得済み CPU 標本を保存する', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epg-d12-benchmark-failure-'));
    const benchmarkPath = path.join(dir, 'result.json');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const config = {
        ffmpeg: 'ffmpeg-local',
        heavyAnalysis: { d2: { command: 'tesseract-local', args: ['%INPUT%', 'stdout'] } },
    };
    const { manager } = createManager(config);
    manager.benchmarkPath = benchmarkPath;
    manager.indexJob = {
        recognizeTelops: async () => {
            throw new Error('analysis failed');
        },
    };
    let samplerStopped = false;
    manager.resourceSampler = {
        start: onSample => onSample({ cpuPercent: 19 }),
        stop: async () => {
            samplerStopped = true;
        },
    };
    const queued = await manager.startBenchmark('d2', 12);
    await waitUntil(() => manager.getBenchmarkStatus(queued.jobId)?.status === 'failed');
    const result = manager.getBenchmarkStatus(queued.jobId);
    assert.equal(samplerStopped, true);
    assert.equal(result.cpuUtilizationAveragePercent, 19);
    assert.equal(JSON.parse(fs.readFileSync(benchmarkPath, 'utf8')).results.d2.passed, false);
});
