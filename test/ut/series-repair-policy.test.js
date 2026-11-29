'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {
    classifyFailureReason,
    evaluateLinkCompleteness,
    noDataRecheckMs,
    normalizeNoDataRecheckDays,
    resolveSeriesRepairSettings,
    retryDelayMs,
    SeriesRepairPolicy,
} = require('../../dist/model/series/SeriesRepairPolicy');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

test('429 / タイムアウト / 通信失敗 / その他 を区別して分類する', () => {
    assert.equal(classifyFailureReason('HTTP 429 Too Many Requests'), 'rate-limited');
    assert.equal(classifyFailureReason('rate limit exceeded'), 'rate-limited');
    assert.equal(classifyFailureReason('The operation timed out'), 'timeout');
    assert.equal(classifyFailureReason('ETIMEDOUT 203.0.113.1:443'), 'timeout');
    assert.equal(classifyFailureReason('connect ECONNREFUSED 127.0.0.1:443'), 'network');
    assert.equal(classifyFailureReason('getaddrinfo ENOTFOUND example.invalid'), 'network');
    assert.equal(classifyFailureReason('fetch failed'), 'network');
    assert.equal(classifyFailureReason('作品辞書の照会に失敗'), 'source-unavailable');
    assert.equal(classifyFailureReason(''), 'source-unavailable');
});

test('一時失敗の待ち時間は試行ごとに倍増し、24 時間で頭打ちになる', () => {
    assert.equal(retryDelayMs('network', 1), 1 * HOUR);
    assert.equal(retryDelayMs('network', 2), 2 * HOUR);
    assert.equal(retryDelayMs('network', 3), 4 * HOUR);
    assert.equal(retryDelayMs('timeout', 10), 24 * HOUR);
});

test('429 は通信失敗より長く待つ (6 時間から)', () => {
    assert.equal(retryDelayMs('rate-limited', 1), 6 * HOUR);
    assert.equal(retryDelayMs('rate-limited', 2), 12 * HOUR);
    assert.equal(retryDelayMs('rate-limited', 3), 24 * HOUR);
});

test('判定不能の再確認期限は 7〜30 日に丸め、未指定は 14 日', () => {
    assert.equal(normalizeNoDataRecheckDays(undefined), 14);
    assert.equal(normalizeNoDataRecheckDays('x'), 14);
    assert.equal(normalizeNoDataRecheckDays(1), 7);
    assert.equal(normalizeNoDataRecheckDays(365), 30);
    assert.equal(normalizeNoDataRecheckDays(20.9), 20);
    assert.equal(noDataRecheckMs(7), 7 * DAY);
    assert.equal(noDataRecheckMs(undefined), 14 * DAY);
    assert.equal(SeriesRepairPolicy.MAX_TRANSIENT_ATTEMPTS, 5);
});

test('話数・サブタイトル・放送回が揃っていれば補完済み', () => {
    const result = evaluateLinkCompleteness({
        link: { episodeId: 1, broadcastId: 2 },
        episode: { episodeNumber: 3, title: '第三話' },
        series: { syobocalTid: 100 },
    });
    assert.deepEqual(result, { complete: true, missing: [] });
});

test('話数が無い・話数番号が無い・サブタイトル無し・放送回無しを欠落として理由を返す', () => {
    assert.deepEqual(
        evaluateLinkCompleteness({
            link: { episodeId: null, broadcastId: null },
            episode: null,
            series: { syobocalTid: 100 },
        }).missing,
        ['episode-missing', 'broadcast-missing'],
    );
    assert.deepEqual(
        evaluateLinkCompleteness({
            link: { episodeId: 1, broadcastId: 2 },
            episode: { episodeNumber: null, title: null },
            series: { syobocalTid: 100 },
        }).missing,
        ['episode-number-missing', 'episode-title-missing'],
    );
    assert.deepEqual(
        evaluateLinkCompleteness({
            link: { episodeId: 1, broadcastId: null },
            episode: { episodeNumber: 2, title: 'x' },
            series: { syobocalTid: 100 },
        }).missing,
        ['broadcast-missing'],
    );
});

test('辞書 TID の無いシリーズはサブタイトルも放送回も欠落扱いにしない (引けないものを何度も探さない)', () => {
    const result = evaluateLinkCompleteness({
        link: { episodeId: 1, broadcastId: null },
        episode: { episodeNumber: 5, title: null },
        series: { syobocalTid: null },
    });
    assert.deepEqual(result, { complete: true, missing: [] });
});

test('修復設定は既定値で埋まり、範囲外の値は安全な範囲へ丸める', () => {
    const defaults = resolveSeriesRepairSettings(undefined);
    assert.deepEqual(defaults, {
        enable: true,
        delayMs: 10 * 60 * 1000,
        intervalMs: 6 * HOUR,
        chunkSize: 25,
        maxItemsPerRun: 100,
        chunkIntervalMs: 750,
        noDataRecheckDays: 14,
    });

    const clamped = resolveSeriesRepairSettings({
        enable: false,
        chunkSize: 100000,
        maxItemsPerRun: 0,
        intervalMs: 1,
        chunkIntervalMs: -5,
        noDataRecheckDays: 2,
    });
    assert.equal(clamped.enable, false);
    assert.equal(clamped.chunkSize, 500);
    assert.equal(clamped.maxItemsPerRun, 1);
    assert.equal(clamped.intervalMs, 60 * 1000);
    assert.equal(clamped.chunkIntervalMs, 0);
    assert.equal(clamped.noDataRecheckDays, 7);
});

test('既定では LLM を使わない設定になっている (修復の判定に LLM は含まれない)', () => {
    // 修復の設定に LLM の項目は無い。既定の設定値だけで動くことを確かめる
    assert.equal(Object.keys(resolveSeriesRepairSettings(undefined)).some(key => /llm/i.test(key)), false);
});
