'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const EventSetter = require('../../dist/model/event/EventSetter').default;
const { isCompletedRecording } = require('../../dist/model/recorded/RecordingEligibility');
const SeriesQualityInspectionApiModel = require('../../dist/model/api/series/SeriesQualityInspectionApiModel').default;
const { seriesRepairErrorStatus } = require('../../dist/model/api/series/SeriesRepairErrors');

const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
};

/**
 * 呼ばれても何もしないスタブ (set() の中で登録されるだけの依存に使う)
 */
const anyStub = () => new Proxy({}, { get: () => () => {} });

/**
 * 録画関連のイベント登録だけを捕まえる。他のイベントは何もしない
 */
function captureEvents(captured) {
    return new Proxy(
        {},
        {
            get: (_target, key) => callback => {
                if (typeof key === 'string') captured[key] = callback;
            },
        },
    );
}

/**
 * アップロード完了の経路 (setAddUploadedVideoFile) を使う EventSetter を組み立てる
 * @param opts { resolve, enqueue }
 */
function makeSetter({
    resolve = async () => {},
    enqueue = async () => true,
    videoFileType = 'ts',
    isExternalFile = false,
    recordingStatus = null,
} = {}) {
    const captured = {};
    const warnings = [];
    const logger = {
        system: {
            info() {},
            debug() {},
            warn: value => warnings.push(value),
            error: value => warnings.push(value),
            fatal() {},
        },
    };
    const enqueued = [];
    const notifications = [];
    const analysisJobs = [];
    const sceneTiles = [];
    const heavyAnalysis = [];
    const thumbnails = [];
    const seriesRepairManage = {
        enqueueRecorded: async id => {
            enqueued.push(id);
            return enqueue(id);
        },
    };
    const setter = new EventSetter(
        { getLogger: () => logger },
        captureEvents(captured), // epgUpdateEvent
        captureEvents(captured), // encodeEvent
        captureEvents(captured), // ruleEvent
        captureEvents(captured), // reserveEvent
        captureEvents(captured), // recordingEvent
        captureEvents(captured), // recordedTagEvent
        // recordedEvent: アップロード完了だけを捕まえ、他の登録は何もしない
        new Proxy(
            {},
            {
                get: (_target, key) => {
                    if (key === 'setAddUploadedVideoFile') return callback => (captured.upload = callback);
                    if (key === 'setAddVideoFile') return callback => (captured.addVideoFile = callback);
                    return () => {};
                },
            },
        ),
        captureEvents(captured), // thumbnailEvent
        anyStub(), // reservationManage
        anyStub(), // recordingManage
        anyStub(), // recordedManage
        anyStub(), // recordedTagManage
        {
            add: id => thumbnails.push(id),
            addSceneTile: id => sceneTiles.push(id),
            enqueueAnalysisJob: job => {
                analysisJobs.push(job);
                return Promise.resolve();
            },
        }, // thumbnailManage
        anyStub(), // externalCommandManage
        {
            notifyClient() {
                notifications.push('notifyClient');
            },
        }, // ipc
        { getConfig: () => ({ recorded: [] }) }, // configure
        { dispatch: async () => {} }, // notification
        {
            resolve: async input => {
                await resolve(input);
            },
        }, // seriesResolver
        {
            findId: async () => ({
                id: 7,
                name: '番組',
                channelId: 3,
                startAt: 1000,
                isRecording: false,
                recordingStatus,
            }),
        }, // recordedDB
        { findId: async id => ({ id, recordedId: 7, type: videoFileType, isExternalFile }) }, // videoFileDB
        anyStub(), // programDB
        anyStub(), // eitPresentStore
        anyStub(), // channelDB
        { start() {} }, // programReminderManage
        anyStub(), // cmDetectionManage
        seriesRepairManage,
        anyStub(), // videoUtil
        {
            enqueue: (kind, id) => heavyAnalysis.push([kind, id]),
        }, // heavyAnalysisManage
    );
    setter.set();
    return { setter, captured, warnings, enqueued, notifications, analysisJobs, sceneTiles, heavyAnalysis, thumbnails };
}

test('アップロード完了の録画は、シリーズ判定の後で修復の次回対象へ登録される', async () => {
    const { captured, enqueued } = makeSetter();
    captured.upload(1, false, 7);
    await flush();
    assert.deepEqual(enqueued, [7]);
});

test('修復キューへの登録が失敗しても、録画完了 (通知) の処理は妨げられず、warn を残す', async () => {
    const { captured, warnings, notifications } = makeSetter({
        enqueue: async () => {
            throw new Error('db down');
        },
    });
    captured.upload(1, false, 7);
    await flush();
    assert.deepEqual(notifications, ['notifyClient']);
    assert.ok(warnings.length >= 1);
});

test('シリーズ判定が失敗した録画は修復キューへ登録しない (判定の失敗は既存のログのまま)', async () => {
    const { captured, enqueued, warnings } = makeSetter({
        resolve: async () => {
            throw new Error('resolve failed');
        },
    });
    captured.upload(1, false, 7);
    await flush();
    assert.deepEqual(enqueued, []);
    assert.ok(warnings.length >= 1);
});

test('TS 取り込みは字幕索引・シーンタイル・Whisper/OCR を投入する', async () => {
    const { captured, analysisJobs, sceneTiles, heavyAnalysis } = makeSetter();
    await captured.upload(1, false, 7);
    await flush();
    assert.equal(analysisJobs.length, 1);
    assert.deepEqual(sceneTiles, [7]);
    assert.deepEqual(heavyAnalysis, [
        ['d1', 7],
        ['d2', 7],
    ]);
});

test('後から追加したエンコード済みファイルは字幕索引・シーンタイル・Whisper/OCR を作り直さない', async () => {
    const { captured, analysisJobs, sceneTiles, heavyAnalysis } = makeSetter({ videoFileType: 'encoded' });
    await captured.upload(1, false, 7);
    await captured.addVideoFile(1);
    await flush();
    assert.equal(analysisJobs.length, 0);
    assert.deepEqual(sceneTiles, []);
    assert.deepEqual(heavyAnalysis, []);
});

test('partial と failed の録画は追加された TS があっても解析しない', async () => {
    for (const recordingStatus of ['partial', 'failed']) {
        const { captured, analysisJobs, sceneTiles, heavyAnalysis } = makeSetter({ recordingStatus });
        await captured.upload(1, false, 7);
        await captured.addVideoFile(1);
        await flush();
        assert.equal(analysisJobs.length, 0);
        assert.deepEqual(sceneTiles, []);
        assert.deepEqual(heavyAnalysis, []);
    }
});

test('全サービス録画から追加された TS も字幕索引・シーンタイル・Whisper/OCR の対象になる', async () => {
    const { captured, analysisJobs, sceneTiles, heavyAnalysis } = makeSetter();
    await captured.addVideoFile(1);
    await flush();
    assert.equal(analysisJobs.length, 1);
    assert.deepEqual(sceneTiles, [7]);
    assert.deepEqual(heavyAnalysis, [
        ['d1', 7],
        ['d2', 7],
    ]);
});

test('同じ外部 TS の登録通知が続いても分析キューへ一度だけ投入する', async () => {
    const { captured, analysisJobs, sceneTiles, heavyAnalysis } = makeSetter({ isExternalFile: true });
    await captured.addVideoFile(1);
    await captured.upload(1, false, 7);
    await flush();
    assert.equal(analysisJobs.length, 1);
    assert.deepEqual(sceneTiles, [7]);
    assert.deepEqual(heavyAnalysis, [
        ['d1', 7],
        ['d2', 7],
    ]);
});

test('録画の完了判定は completed と取り込み録画の未設定状態を受け入れ、partial/failed は除く', () => {
    assert.equal(isCompletedRecording({ isRecording: false, recordingStatus: 'completed' }), true);
    assert.equal(isCompletedRecording({ isRecording: false, recordingStatus: null }), true);
    assert.equal(isCompletedRecording({ isRecording: false, recordingStatus: undefined }), true);
    assert.equal(isCompletedRecording({ isRecording: false, recordingStatus: 'partial' }), false);
    assert.equal(isCompletedRecording({ isRecording: false, recordingStatus: 'failed' }), false);
    assert.equal(isCompletedRecording({ isRecording: true, recordingStatus: 'completed' }), false);
});

test('品質検査 API モデルは機能が無効なら拒否し、有効なら IPC へ対象の指定を渡す', async () => {
    const calls = [];
    const ipc = {
        series: {
            startQualityInspection: async option => {
                calls.push(['start', option]);
                return { state: 'running' };
            },
            getQualityInspectionStatus: async () => ({ state: 'idle' }),
            cancelQualityInspection: async () => {
                calls.push(['cancel']);
            },
        },
    };
    const enabled = new SeriesQualityInspectionApiModel({ getConfig: () => ({ featureFlags: {} }) }, ipc);
    assert.deepEqual(await enabled.start({ scope: 'series', seriesIds: [3], recordedIds: 'x' }), { state: 'running' });
    assert.deepEqual(calls[0], ['start', { scope: 'series', seriesIds: [3], recordedIds: undefined }]);
    await enabled.cancel();
    assert.deepEqual(calls[1], ['cancel']);

    const disabled = new SeriesQualityInspectionApiModel(
        { getConfig: () => ({ featureFlags: { seriesLibrary: false } }) },
        ipc,
    );
    await assert.rejects(disabled.getStatus(), /SeriesLibraryFeatureIsDisabled/);
    assert.equal(seriesRepairErrorStatus('SeriesLibraryFeatureIsDisabled'), 404);
    assert.equal(seriesRepairErrorStatus('SeriesMaintenanceIsBusy'), 409);
});
