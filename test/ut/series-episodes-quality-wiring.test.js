'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Model = require('../../dist/model/api/series/SeriesEpisodesApiModel').default;
const Policy = require('../../dist/model/series/SeriesQualityInspectionPolicy');

const VERSION = Policy.QUALITY_INSPECTION_ANALYSIS_VERSION;
const existing = path.join(os.tmpdir(), `epgs-qwire-${process.pid}`);
fs.writeFileSync(existing, '');
process.on('exit', () => fs.rmSync(existing, { force: true }));

const row = (recordedId, episodeId, episodeNumber, broadcastId = null) => ({
    recordedId,
    episodeId,
    episodeNumber,
    broadcastId,
    episodeTitle: '副題',
    episodeComment: '共通',
    channelName: '局',
});
// 録画 id の動画ファイルは id と同じ (TS・サイズ 123)。保存先の有無は pathOf で決める
const recording = id => ({
    id,
    videoFiles: [{ id, type: 'ts', name: 'a.ts', size: 123 }],
    thumbnails: [],
    dropLogFile: null,
});
const positive = {
    fileExists: true,
    containerParsed: true,
    hasVideoOrAudio: true,
    durationPlausible: true,
    inspectedRangeClean: null,
};
const inspectedRow = (videoFileId, { size = 123, analysisVersion = VERSION, inspection = positive } = {}) => ({
    videoFileId,
    recordedId: videoFileId,
    state: 'inspected',
    analysisVersion,
    fileSize: size,
    summaryJson: JSON.stringify({ inspection }),
});

/**
 * 録画 ID 群の一覧を作るスタブ一式。
 * sessions: recordedId → セッションの結果 (completed / partial など)。無ければセッション無し
 * inspectionRows: 検査行。pathOf(videoFileId) が null なら保存先が無い扱い
 */
function fixture(rows, { sessions = {}, inspectionRows = [], offlineFiles = [] } = {}) {
    const calls = { inspectionCalls: [], sessionCalls: 0 };
    const db = {
        getSeries: async () => ({ id: 1 }),
        listRecorded: async () => rows,
        findEpisodeRecordingDetails: async ids => ({ recorded: ids.map(recording), histories: [] }),
    };
    const broadcasts = { findByIds: async () => [] };
    const sessionStore = {
        findByRecordedIds: async ids => {
            calls.sessionCalls++;
            return ids
                .filter(id => sessions[id] !== undefined)
                .map((id, i) => ({ id: 1000 + id, recordedId: id, resultStatus: sessions[id] }));
        },
        findAttemptsBySessionIds: async () => [],
    };
    const episodeWatch = { findManualStates: async () => [] };
    const videoUtil = {
        getFullFilePathFromVideoFile: file =>
            offlineFiles.includes(file.id) ? path.join(os.tmpdir(), 'no-such-dir-epgs', 'x.ts') : existing,
    };
    const qualityInspections = {
        findByVideoFileIds: async ids => {
            calls.inspectionCalls.push([...ids]);
            return inspectionRows.filter(r => ids.includes(r.videoFileId));
        },
    };
    const model = new Model(
        { getConfig: () => ({ featureFlags: {} }) },
        db,
        broadcasts,
        videoUtil,
        sessionStore,
        episodeWatch,
        qualityInspections,
    );
    return { model, calls };
}

const findRecording = (result, recordedId) => {
    for (const episode of result.episodes) {
        for (const broadcast of episode.broadcasts) {
            const hit = broadcast.recordings.find(r => r.recordedId === recordedId);
            if (hit) return hit;
        }
    }
    return undefined;
};

test('検査が肯定で録画結果が完了・欠落 0 秒なら assumed-normal になり、不足理由は付かない', async () => {
    const { model } = fixture([row(1, 10, 1)], { sessions: { 1: 'completed' }, inspectionRows: [inspectedRow(1)] });
    const result = await model.list(1, 0, 10);
    const hit = findRecording(result, 1);
    assert.equal(hit.qualityLevel, 'assumed-normal');
    assert.equal(hit.qualityReasonCodes, undefined);
});

test('録画セッションが無く検査も無い録画は unknown。不足理由コードを qualityReasonCodes で返す', async () => {
    const { model } = fixture([row(1, 10, 1)]);
    const hit = findRecording(await model.list(1, 0, 10), 1);
    assert.equal(hit.qualityLevel, 'unknown');
    assert.deepEqual(hit.qualityReasonCodes, ['no-drop-log', 'no-session', 'inspection-pending']);
});

test('検査の版が違う行や、ファイルサイズが変わった行は古い結果として使わず inspection-pending になる', async () => {
    const stale = fixture([row(1, 10, 1), row(2, 11, 2)], {
        sessions: { 1: 'completed', 2: 'completed' },
        inspectionRows: [inspectedRow(1, { analysisVersion: VERSION - 1 }), inspectedRow(2, { size: 999 })],
    });
    const result = await stale.model.list(1, 0, 10);
    for (const id of [1, 2]) {
        const hit = findRecording(result, id);
        assert.equal(hit.qualityLevel, 'unknown', `recordedId=${id}`);
        assert.ok(hit.qualityReasonCodes.includes('inspection-pending'));
    }
});

test('解析に失敗した検査行は analysis-failed の理由になる (判定は unknown のまま)', async () => {
    const failedRow = {
        videoFileId: 1,
        recordedId: 1,
        state: 'analysis-failed',
        analysisVersion: VERSION,
        fileSize: 123,
        summaryJson: null,
    };
    const { model } = fixture([row(1, 10, 1)], { sessions: { 1: 'completed' }, inspectionRows: [failedRow] });
    const hit = findRecording(await model.list(1, 0, 10), 1);
    assert.equal(hit.qualityLevel, 'unknown');
    assert.ok(hit.qualityReasonCodes.includes('analysis-failed'));
});

test('保存先が切断されていて読めない録画は再生候補から外れる (S1 の絞り込み) が、検査の材料は削除扱いにしない', async () => {
    const { model } = fixture([row(1, 10, 1)], {
        sessions: { 1: 'completed' },
        inspectionRows: [inspectedRow(1)],
        offlineFiles: [1],
    });
    const result = await model.list(1, 0, 10);
    // 読めるファイルが 1 つも無い録画は selectSeriesRecordings が候補から外すため、一覧の録画としては現れない (既存仕様)
    assert.equal(findRecording(result, 1), undefined);
    assert.equal(result.episodes.length, 1);
    assert.equal(result.episodes[0].broadcasts.length, 0);
});

test('録画結果が欠落ありなら、検査が肯定でも incomplete のまま (上書きしない)', async () => {
    const { model } = fixture([row(1, 10, 1)], { sessions: { 1: 'partial' }, inspectionRows: [inspectedRow(1)] });
    const hit = findRecording(await model.list(1, 0, 10), 1);
    assert.equal(hit.qualityLevel, 'incomplete');
    assert.equal(hit.qualityReasonCodes, undefined);
});

test('検査行は 1 ページ分をまとめて 1 回で引く (録画ごとに問い合わせない)', async () => {
    const rows = [row(1, 10, 1), row(2, 10, 1), row(3, 11, 2), row(4, null, null), row(5, null, null)];
    const { model, calls } = fixture(rows, { sessions: { 1: 'completed', 2: 'completed', 3: 'completed' } });
    const result = await model.list(1, 0, 100);
    assert.equal(result.total, 4);
    assert.equal(calls.inspectionCalls.length, 1, 'inspection lookup must be a single batched call per page');
    assert.deepEqual(
        [...calls.inspectionCalls[0]].sort((a, b) => a - b),
        [1, 2, 3, 4, 5],
    );
    assert.equal(calls.sessionCalls, 1);
});

test('同じ話数の代表 (元 TS) の検査行を使う。検査行が無ければ従来どおり unknown', async () => {
    const withTs = fixture([row(1, 10, 1)], {
        sessions: { 1: 'completed' },
        inspectionRows: [inspectedRow(1)],
    });
    assert.equal(findRecording(await withTs.model.list(1, 0, 10), 1).qualityLevel, 'assumed-normal');
});
