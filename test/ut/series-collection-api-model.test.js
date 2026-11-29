'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const Model = require('../../dist/model/api/series/SeriesCollectionApiModel').default;
const { parseSeriesInfo } = require('../../dist/model/series/SeriesNormalizer');

const TITLE = 'テスト作品';
const NORMALIZED = parseSeriesInfo(`${TITLE} #1`).normalizedTitle;
const NOW = Date.parse('2026-11-01T00:00:00+09:00');
const DAY = 24 * 60 * 60 * 1000;

// SeriesDB.listRecorded() の 1 行
const linkRow = (recordedId, episodeNumber, startAt = 1000 + recordedId) => ({
    recordedId,
    channelId: 1,
    channelName: 'テスト局',
    recordedTitle: 'テスト番組',
    startAt,
    endAt: startAt + 1800000,
    episodeId: 100 + episodeNumber,
    seasonNumber: 1,
    episodeNumber,
    episodeLabel: null,
    episodeTitle: null,
    broadcastSubTitle: null,
    episodeComment: null,
    episodeCommentSource: null,
    broadcastId: null,
    broadcastComment: null,
    airType: 'unknown',
    confidence: 1,
});
const episodeRow = (episodeNumber, airedAt = null) => ({ id: 100 + episodeNumber, seriesId: 1, seasonNumber: 1, episodeNumber, airedAt });
// Recorded (ファイル・ドロップログ付き)
const recorded = (id, { drop = false, file = true } = {}) => ({
    id,
    videoFiles: [{ id: id * 10, type: 'ts', name: `f${id}.ts`, width: 1920, height: 1080, bitRate: null }],
    dropLogFile: drop ? { errorCnt: 0, dropCnt: 50, scramblingCnt: 0 } : { errorCnt: 0, dropCnt: 0, scramblingCnt: 0 },
    _file: file,
});

function fixture({ rows, episodes = [], recordings, config = {}, findRuleResult = [], findRuleError = null, totals = { 1: 3 }, series = {} } = {}) {
    const calls = { getSeries: 0, listRecorded: 0, listEpisodes: 0, listBroadcasts: 0, resolve: 0, details: 0, sessions: 0, attempts: 0, findRule: 0, detailIds: [] };
    const db = {
        getSeries: async () => { calls.getSeries++; return { id: 1, title: TITLE, normalizedTitle: NORMALIZED, ...series }; },
        listRecorded: async () => { calls.listRecorded++; return rows; },
        listEpisodesBySeriesId: async () => { calls.listEpisodes++; return episodes; },
        findEpisodeRecordingDetails: async ids => {
            calls.details++;
            calls.detailIds.push(ids.length);
            return { recorded: ids.map(id => recordings(id)), histories: [] };
        },
    };
    const broadcasts = { listBySeriesId: async () => { calls.listBroadcasts++; return []; } };
    const totalEpisodes = { resolve: async () => { calls.resolve++; return totals ?? undefined; } };
    const videoUtil = { getFullFilePathFromVideoFile: file => (file.name.startsWith('missing') ? null : __filename) };
    const recordingSessions = {
        findByRecordedIds: async ids => { calls.sessions++; return ids.map(id => ({ id: id + 1000, recordedId: id, resultStatus: null })); },
        findAttemptsBySessionIds: async () => { calls.attempts++; return []; },
    };
    const programDB = {
        findRule: async () => {
            calls.findRule++;
            if (findRuleError) throw findRuleError;
            return findRuleResult;
        },
    };
    // 検査行は既定で無し (従来どおりの判定)。テストごとに差し替えられるよう calls へ件数を積む
    const qualityInspections = { findByVideoFileIds: async () => { calls.inspections = (calls.inspections ?? 0) + 1; return []; } };
    const model = new Model({ getConfig: () => config }, db, broadcasts, totalEpisodes, videoUtil, recordingSessions, programDB, qualityInspections);
    return { model, calls };
}

test('話数ごとの状態を返し、判定に使う録画の品質を反映する', async () => {
    const { model } = fixture({
        rows: [linkRow(1, 1), linkRow(2, 2)],
        episodes: [episodeRow(1), episodeRow(2), episodeRow(3)],
        recordings: id => recorded(id, { drop: id === 2 }),
        totals: { 1: 3 },
    });
    const result = await model.get(1, NOW);
    assert.equal(result.seriesId, 1);
    assert.equal(result.title, TITLE);
    assert.equal(result.totalEpisodes, 3);
    assert.equal(result.truncated, false);
    const byNumber = Object.fromEntries(result.episodes.map(item => [item.episodeNumber, item]));
    assert.equal(byNumber[1].state, 'saved');
    assert.equal(byNumber[2].state, 'quality-issue');
    assert.equal(byNumber[3].state, 'unknown');
    assert.equal(result.summary.qualityIssueEpisodes, 1);
    assert.equal(result.summary.normalEpisodes, 1);
});

test('話数の材料は定数回の問い合わせで取り、録画 1 件ごとに問い合わせない (N+1 にならない)', async () => {
    const count = 450;
    const rows = Array.from({ length: count }, (_, i) => linkRow(i + 1, i + 1));
    const episodes = Array.from({ length: count }, (_, i) => episodeRow(i + 1));
    const { model, calls } = fixture({ rows, episodes, recordings: id => recorded(id), totals: { 1: count } });
    const result = await model.get(1, NOW);
    assert.equal(result.episodes.length, count);
    assert.equal(result.summary.normalEpisodes, count);
    // 録画詳細・録画結果は 200 件ずつのまとめ取り (450 件 → 3 回)。それ以外は 1 回ずつ
    assert.deepEqual(calls.detailIds, [200, 200, 50]);
    assert.equal(calls.sessions, 3);
    assert.ok(calls.attempts <= 3);
    assert.equal(calls.getSeries, 1);
    assert.equal(calls.listRecorded, 1);
    assert.equal(calls.listEpisodes, 1);
    assert.equal(calls.listBroadcasts, 1);
    assert.equal(calls.resolve, 1);
});

test('保存先ファイルが無い録画は再生候補に数えない', async () => {
    const { model } = fixture({
        rows: [linkRow(1, 1), linkRow(2, 2)],
        episodes: [episodeRow(1), episodeRow(2)],
        recordings: id => ({ ...recorded(id), videoFiles: [{ id: id * 10, type: 'ts', name: id === 1 ? 'missing.ts' : `f${id}.ts`, width: 1920, height: 1080, bitRate: null }] }),
        totals: { 1: 2 },
    });
    const result = await model.get(1, NOW);
    const first = result.episodes.find(item => item.episodeNumber === 1);
    assert.equal(first.recordedCount, 1);
    assert.equal(first.playableCount, 0);
    assert.equal(first.bestRecordedId, null);
    // 後続話 (2 話) の録画があるので放送済みとみなし、再生できる録画が無い欠番として扱う
    assert.equal(first.state, 'missing');
    assert.ok(first.reasons.some(text => text.includes('保存先')));
});

test('品質異常の話数だけ EPG の再放送候補を付け、EPG 検索は作品ごとに 1 回だけ行う', async () => {
    const future = { id: 77, channelId: 9, name: `${TITLE} #2 再`, startAt: NOW + DAY, endAt: NOW + DAY + 1800000 };
    const { model, calls } = fixture({
        rows: [linkRow(1, 1), linkRow(2, 2), linkRow(3, 3)],
        episodes: [episodeRow(1), episodeRow(2), episodeRow(3)],
        recordings: id => recorded(id, { drop: id !== 1 }),
        totals: { 1: 3 },
        findRuleResult: [future],
    });
    const result = await model.get(1, NOW);
    assert.equal(calls.findRule, 1);
    assert.equal(result.replacementSearchFailed, undefined);
    const second = result.episodes.find(item => item.episodeNumber === 2);
    assert.equal(second.state, 'quality-issue');
    assert.deepEqual(second.replacements.map(item => item.programId), [77]);
    assert.equal(second.replacements[0].channelId, 9);
    assert.deepEqual(result.episodes.find(item => item.episodeNumber === 1).replacements, []);
});

test('品質異常の話数が無ければ EPG は検索しない', async () => {
    const { model, calls } = fixture({
        rows: [linkRow(1, 1)],
        episodes: [episodeRow(1)],
        recordings: id => recorded(id),
        totals: { 1: 1 },
    });
    await model.get(1, NOW);
    assert.equal(calls.findRule, 0);
});

test('EPG の検索失敗を空の検索結果と区別し、収集状況は返す', async () => {
    const { model } = fixture({
        rows: [linkRow(1, 1)],
        episodes: [episodeRow(1)],
        recordings: id => recorded(id, { drop: true }),
        totals: { 1: 1 },
        findRuleError: new Error('boom'),
    });
    const result = await model.get(1, NOW);
    assert.equal(result.episodes[0].state, 'quality-issue');
    assert.deepEqual(result.episodes[0].replacements, []);
    assert.equal(result.replacementSearchFailed, true);
});

test('EPG の検索に成功して候補が無い場合は検索失敗と区別する', async () => {
    const { model } = fixture({
        rows: [linkRow(1, 1)],
        episodes: [episodeRow(1)],
        recordings: id => recorded(id, { drop: true }),
        totals: { 1: 1 },
    });
    const result = await model.get(1, NOW);
    assert.deepEqual(result.episodes[0].replacements, []);
    assert.equal(result.replacementSearchFailed, undefined);
});

test('シリーズが無い場合は null、機能が無効なら SeriesLibraryFeatureIsDisabled を投げる', async () => {
    const notFound = new Model(
        { getConfig: () => ({}) },
        { getSeries: async () => null, listRecorded: async () => [] },
        {}, {}, {}, {}, {}, {},
    );
    assert.equal(await notFound.get(999, NOW), null);

    const disabled = fixture({ rows: [], recordings: id => recorded(id), config: { featureFlags: { seriesLibrary: false } } });
    await assert.rejects(() => disabled.model.get(1, NOW), /SeriesLibraryFeatureIsDisabled/);
});

test('録画・話数・放送回がまったく無い作品は空の収集状況を返す', async () => {
    const { model } = fixture({ rows: [], episodes: [], recordings: id => recorded(id), totals: null });
    const result = await model.get(1, NOW);
    assert.deepEqual(result.episodes, []);
    assert.equal(result.totalEpisodes, null);
    assert.equal(result.summary.recordedCount, 0);
    assert.equal(result.summary.episodeCount, 0);
});
