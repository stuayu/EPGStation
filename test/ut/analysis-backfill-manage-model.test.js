'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const AnalysisBackfillManageModel = require('../../dist/model/recorded/analysis/AnalysisBackfillManageModel').default;
const ThumbnailManageModel = require('../../dist/model/operator/thumbnail/ThumbnailManageModel').default;
const {
    isWithinAnalysisBackfillWindow,
    normalizeMaxPerNight,
} = require('../../dist/model/recorded/analysis/AnalysisBackfillManageModel');

const logger = {
    getLogger: () => ({
        system: {
            info() {},
            warn() {},
            error() {},
            debug() {},
            fatal() {},
        },
    }),
};

const recorded = (id, startAt) => ({
    id,
    name: `recording-${id}`,
    startAt,
    endAt: startAt + 30 * 60 * 1000,
    isRecording: false,
    recordingStatus: 'completed',
    videoFiles: [{ id: id * 10, recordedId: id, type: 'ts', isExternalFile: true }],
});

function createWorld({
    records = [recorded(1, 100)],
    active = [],
    maxPerNight = 20,
    failSubtitleId = null,
    statePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'analysis-backfill-')), 'state.json'),
    now = new Date(2026, 11, 29, 2, 0),
} = {}) {
    const config = {
        analysisBackfill: { enabled: true, windowStart: '02:00', windowEnd: '05:00', maxPerNight },
        thumbnail: '/tmp/analysis-backfill-test',
        ffmpeg: 'ffmpeg',
    };
    const readState = () => (fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : undefined);
    const recordedDB = {
        findAll: async option => (option.isRecording === true ? [active, active.length] : [records, records.length]),
    };
    const calls = [];
    const thumbnailManage = {
        enqueueAnalysisJob: async job => job(),
        addSceneTileAndWait: async (_id, shouldStart) => {
            if (shouldStart && (await shouldStart()) === false) return false;
            calls.push('scene');
            return true;
        },
    };
    const model = new AnalysisBackfillManageModel(
        { getConfig: () => config },
        recordedDB,
        { findRecordedId: async () => [] },
        { getFullFilePathFromId: async () => '/tmp/source.ts' },
        thumbnailManage,
        logger,
        () => now,
    );
    model.statePath = statePath;
    model.hasSubtitleIndex = () => false;
    model.createCaptionIndexJob = () => ({
        enqueueAndWait: async (id, shouldStart) => {
            if (shouldStart && (await shouldStart()) === false) return false;
            if (id === failSubtitleId) throw new Error('SubtitleIndexFailed');
            calls.push('subtitle');
            return true;
        },
    });
    return { model, calls, readState, statePath, config, setNow: value => (now = value) };
}

test('既定の夜間窓は開始を含み終了を含まず、上限は 1 以上に正規化する', () => {
    assert.equal(isWithinAnalysisBackfillWindow(new Date(2026, 11, 29, 2, 0), {}), true);
    assert.equal(isWithinAnalysisBackfillWindow(new Date(2026, 11, 29, 4, 59), {}), true);
    assert.equal(isWithinAnalysisBackfillWindow(new Date(2026, 11, 29, 5, 0), {}), false);
    assert.equal(normalizeMaxPerNight(undefined), 20);
    assert.equal(normalizeMaxPerNight(0), 1);
    assert.equal(normalizeMaxPerNight(5000), 1000);
});

test('新しい録画から字幕索引・シーンタイルを 1 件ずつ既存キューへ渡して状態を保存する', async () => {
    const older = recorded(1, 100);
    const newer = recorded(2, 200);
    const world = createWorld({ records: [newer, older] });

    await world.model.runOnce();

    assert.deepEqual(world.calls, ['subtitle', 'scene']);
    const state = world.readState();
    assert.equal(state.attemptedCount, 1);
    assert.equal(state.records['2'].subtitle, 'completed');
    assert.equal(state.records['2'].sceneTile, 'completed');
    assert.equal(state.records['1'], undefined);
});

test('録画中は新しい解析を始めず、1 夜の上限後は次の録画を開始しない', async () => {
    const activeWorld = createWorld({ active: [recorded(9, 900)] });
    await activeWorld.model.runOnce();
    assert.deepEqual(activeWorld.calls, []);
    assert.equal(activeWorld.readState(), undefined);

    const limited = createWorld({ records: [recorded(2, 200), recorded(1, 100)], maxPerNight: 1 });
    await limited.model.runOnce();
    await limited.model.runOnce();
    assert.equal(limited.calls.length, 2);
    assert.equal(limited.readState().attemptedCount, 1);
});

test('字幕索引に失敗した録画を記録し、次の録画へ進む', async () => {
    const world = createWorld({ records: [recorded(2, 200), recorded(1, 100)], failSubtitleId: 2 });

    await world.model.runOnce();
    await world.model.runOnce();

    assert.deepEqual(world.calls, ['scene', 'subtitle', 'scene']);
    const state = world.readState();
    assert.equal(state.records['2'].subtitle, 'failed');
    assert.equal(state.records['2'].sceneTile, 'completed');
    assert.equal(state.records['1'].subtitle, 'completed');
    assert.equal(state.attemptedCount, 2);
});

test('キュー待機中に時間帯を過ぎたら処理を開始せず、その夜の枠も消費しない', async () => {
    const world = createWorld();
    world.model.createCaptionIndexJob = () => ({
        enqueueAndWait: async (_id, shouldStart) => {
            world.setNow(new Date(2026, 11, 29, 5, 0));
            if (shouldStart && (await shouldStart()) === false) return false;
            world.calls.push('subtitle');
            return true;
        },
    });

    await world.model.runOnce();

    assert.deepEqual(world.calls, []);
    const state = world.readState();
    assert.equal(state?.attemptedCount ?? 0, 0);
    assert.equal(state?.records?.['1']?.subtitle, undefined);
});

test('字幕索引が窓の最後で終わればシーンタイルの段階は次回まで保留する', async () => {
    const world = createWorld();
    world.model.createCaptionIndexJob = () => ({
        enqueueAndWait: async (_id, shouldStart) => {
            if (shouldStart && (await shouldStart()) === false) return false;
            world.calls.push('subtitle');
            world.setNow(new Date(2026, 11, 29, 5, 0));
            return true;
        },
    });

    await world.model.runOnce();

    assert.deepEqual(world.calls, ['subtitle']);
    const state = world.readState();
    assert.equal(state.records['1'].subtitle, 'completed');
    assert.equal(state.records['1'].sceneTile, undefined);
    assert.equal(state.attemptedCount, 1);
});

test('バックフィル用シーンタイルは録画が始まった場合も無条件の再試行タイマーを作らない', async () => {
    const recording = {
        ...recorded(1, 100),
        videoFiles: [{ id: 10, recordedId: 1, type: 'ts', isExternalFile: true, duration: 300000 }],
    };
    let recordingStarted = false;
    const queue = { add: job => Promise.resolve().then(job) };
    const recordedDB = {
        findId: async () => recording,
        findAll: async option => {
            if (option.isRecording === true) return [recordingStarted ? [recorded(9, 900)] : [], 0];
            return [[], 0];
        },
    };
    const model = new ThumbnailManageModel(
        logger,
        { getConfig: () => ({ thumbnail: '/tmp/analysis-backfill-test', ffmpeg: 'ffmpeg' }) },
        queue,
        recordedDB,
        { findId: async () => ({ id: 10, recordedId: 1, isExternalFile: true }) },
        {},
        {},
        {},
    );
    recordingStarted = true;

    assert.equal(await model.addSceneTileAndWait(1, () => true), false);
    assert.equal(model.deferredSceneTileTimers.size, 0);
});

test('夜間タイマーを停止すると保持中のタイマーを解除する', () => {
    let canceled = null;
    const timer = { unref() {} };
    const world = createWorld();
    const model = new AnalysisBackfillManageModel(
        { getConfig: () => world.config },
        { findAll: async () => [[], 0] },
        {},
        {},
        {},
        logger,
        () => new Date(2026, 11, 29, 2, 0),
        () => timer,
        value => (canceled = value),
    );
    model.start();
    model.stop();

    assert.equal(canceled, timer);
});

test('処理済み状態とその夜の上限を再起動後も引き継ぐ', async () => {
    const records = [recorded(2, 200), recorded(1, 100)];
    const first = createWorld({ records, maxPerNight: 1 });
    await first.model.runOnce();

    const restarted = createWorld({ records, maxPerNight: 1, statePath: first.statePath });
    await restarted.model.runOnce();

    assert.deepEqual(first.calls, ['subtitle', 'scene']);
    assert.deepEqual(restarted.calls, []);
    const state = restarted.readState();
    assert.equal(state.attemptedCount, 1);
    assert.equal(state.records['2'].subtitle, 'completed');
    assert.equal(state.records['2'].sceneTile, 'completed');
});
