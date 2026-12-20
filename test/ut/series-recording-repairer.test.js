'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const SeriesRecordingRepairer = require('../../dist/model/series/SeriesRecordingRepairer').default;

const noopLogger = { system: { info() {}, warn() {}, error() {} } };
const logger = { getLogger: () => noopLogger };

const programOf = (overrides = {}) => ({
    tid: 100,
    count: 3,
    subTitle: '第三話',
    comment: null,
    startAt: 1000,
    endAt: 2000,
    exactStart: true,
    isRerun: false,
    isFirstEpisode: false,
    isFinalEpisode: false,
    viaKeyStation: false,
    chId: 1,
    pid: 5,
    revision: 1,
    externalUpdatedAt: null,
    ...overrides,
});

/**
 * 修復判定に必要な依存のインメモリ実装。書き込みの呼び出しは calls に残す
 */
function makeWorld({
    recorded = { id: 1, name: '作品名 #3', channelId: 10, startAt: 1000 },
    link = { recordedId: 1, seriesId: 7, channelId: 10, episodeId: null, broadcastId: null, airType: 'first', matchMethod: 'title', manualLock: false, confidence: 0.9, updatedAt: 500 },
    series = { id: 7, title: 'シリーズ', syobocalTid: 100 },
    episodes = [],
    pending = null,
    program = { match: programOf(), detail: '' },
    programThrows = null,
    subTitle = '第三話',
    subTitleThrows = null,
    resolverThrows = null,
    resolverAfter = null,
    fillResult = null,
} = {}) {
    const state = { recorded, link: link === null ? null : { ...link }, series, episodes: episodes.map(e => ({ ...e })), pending };
    const calls = { resolve: [], createEpisode: [], fillEpisodeMetadata: [], fillLinkMissing: [], lookup: 0 };
    let nextEpisodeId = 100;

    const recordedDB = { findId: async id => (state.recorded && state.recorded.id === id ? state.recorded : null) };
    const seriesDB = {
        findLink: async () => (state.link === null ? null : { ...state.link }),
        findPendingMatchByRecordedId: async () => state.pending,
        getSeries: async id => (state.series && state.series.id === id ? state.series : null),
        findEpisodeById: async id => state.episodes.find(e => e.id === id) ?? null,
        findEpisode: async (seriesId, seasonNumber, episodeNumber) =>
            state.episodes.find(e => e.seriesId === seriesId && e.episodeNumber === episodeNumber) ?? null,
        createEpisode: async value => {
            calls.createEpisode.push(value);
            const created = { id: nextEpisodeId++, ...value, title: value.title ?? null };
            state.episodes.push(created);
            return created;
        },
        fillEpisodeMetadata: async (id, value) => {
            calls.fillEpisodeMetadata.push({ id, value });
            const episode = state.episodes.find(e => e.id === id);
            if (episode && episode.title === null && typeof value.title === 'string') episode.title = value.title;
        },
    };
    const broadcastDB = {
        fillLinkMissing: async value => {
            calls.fillLinkMissing.push(value);
            if (fillResult !== null) return typeof fillResult === 'function' ? fillResult(value, state) : fillResult;
            // 既定: CAS を満たしたものとして欠落項目だけを書く
            if (state.link === null) return { kind: 'conflict' };
            if (value.episodeId !== null && state.link.episodeId === null) state.link.episodeId = value.episodeId;
            if (value.broadcast !== null && state.link.broadcastId === null) state.link.broadcastId = 900;
            return { kind: 'written', broadcastSkipped: false };
        },
    };
    const resolver = {
        resolve: async (input, trace) => {
            calls.resolve.push(input);
            if (resolverThrows !== null) throw new Error(resolverThrows);
            if (trace) trace.push({ step: 'programMatch', label: '照会', input: 'x', output: '照会に失敗: HTTP 429 Too Many Requests', matched: false });
            if (resolverAfter !== null) resolverAfter(state);
            return null;
        },
    };
    const programLookup = {
        lookup: async () => {
            calls.lookup++;
            if (programThrows !== null) throw new Error(programThrows);
            return program;
        },
    };
    const workDictionary = {
        lookupEpisodeTitle: async () => {
            if (subTitleThrows !== null) throw new Error(subTitleThrows);
            return subTitle;
        },
    };

    const repairer = new SeriesRecordingRepairer(logger, recordedDB, seriesDB, broadcastDB, resolver, programLookup, workDictionary);
    return { repairer, state, calls };
}

test('手動確定の録画リンクには一切書かず manual-locked になる', async () => {
    const world = makeWorld({ link: { recordedId: 1, seriesId: 7, channelId: 10, episodeId: null, broadcastId: null, airType: 'first', matchMethod: 'title', manualLock: true, confidence: 1, updatedAt: 1 } });
    const outcome = await world.repairer.repair(1);
    assert.deepEqual(outcome, { state: 'manual-locked', reason: 'manual' });
    assert.equal(world.calls.fillLinkMissing.length, 0);
    assert.equal(world.calls.lookup, 0);
});

test('手動紐付け (matchMethod: manual) の録画にも書かない', async () => {
    const world = makeWorld({ link: { recordedId: 1, seriesId: 7, channelId: 10, episodeId: null, broadcastId: null, airType: 'first', matchMethod: 'manual', manualLock: false, confidence: 1, updatedAt: 1 } });
    assert.equal((await world.repairer.repair(1)).state, 'manual-locked');
    assert.equal(world.calls.fillLinkMissing.length, 0);
});

test('録画が無ければ excluded、リンク先のシリーズが無ければ excluded', async () => {
    const missing = makeWorld({ recorded: null });
    assert.deepEqual(await missing.repairer.repair(1), { state: 'excluded', reason: 'missing' });

    const noSeries = makeWorld({ series: null });
    assert.deepEqual(await noSeries.repairer.repair(1), { state: 'excluded', reason: 'missing' });
});

test('同じ作品の放送予定から話数と放送回を埋め、所属 (seriesId) は変えない', async () => {
    const world = makeWorld();
    const outcome = await world.repairer.repair(1);

    assert.deepEqual(outcome, { state: 'succeeded', reason: null });
    assert.equal(world.calls.createEpisode.length, 1);
    assert.equal(world.calls.createEpisode[0].episodeNumber, 3);
    const write = world.calls.fillLinkMissing[0];
    assert.equal(write.expected.seriesId, 7, '読み取り時点の所属を CAS の条件に使う');
    assert.equal(write.expected.updatedAt, 500);
    assert.equal(write.episodeId, world.state.episodes[0].id);
    assert.equal(write.broadcast.seriesId, 7);
    assert.equal(write.broadcast.syobocalTid, 100);
    assert.equal(world.state.link.seriesId, 7);
});

test('放送予定の TID が確定済み作品と違えば、話数の番号も放送回も採らない (別作品を時刻だけで採用しない)', async () => {
    const world = makeWorld({
        recorded: { id: 1, name: '作品名 #3', channelId: 10, startAt: 1000 },
        program: { match: programOf({ tid: 999, count: 9 }), detail: '' },
    });
    const outcome = await world.repairer.repair(1);

    // 録画タイトルの明示話数 (3) は作品が確定しているので使える。放送回は別作品のため書かない
    assert.equal(world.calls.createEpisode[0].episodeNumber, 3);
    assert.equal(world.calls.fillLinkMissing[0].broadcast, null);
    assert.equal(outcome.state, 'no-data');
    assert.equal(outcome.reason, 'broadcast-missing');
});

test('系列キー局の代用で引けた放送予定は放送回に保存しない', async () => {
    const world = makeWorld({ program: { match: programOf({ viaKeyStation: true }), detail: '' } });
    await world.repairer.repair(1);
    assert.equal(world.calls.fillLinkMissing[0].broadcast, null);
});

test('放送予定の照会が 429 で失敗したら何も書かず rate-limited の一時失敗にする', async () => {
    const world = makeWorld({ program: { match: null, unavailable: true, detail: 'HTTP 429 Too Many Requests' } });
    const outcome = await world.repairer.repair(1);
    assert.deepEqual(outcome, { state: 'transient-failed', reason: 'rate-limited' });
    assert.equal(world.calls.fillLinkMissing.length, 0);
    assert.equal(world.calls.createEpisode.length, 0);
    assert.equal(world.calls.fillEpisodeMetadata.length, 0);
});

test('照会が例外で落ちた場合は通信失敗 (network) として一時失敗にする', async () => {
    const world = makeWorld({ programThrows: 'connect ECONNRESET 203.0.113.5:443' });
    assert.deepEqual(await world.repairer.repair(1), { state: 'transient-failed', reason: 'network' });
});

test('タイムアウトは timeout として区別する', async () => {
    const world = makeWorld({ programThrows: 'request timed out after 30000ms' });
    assert.deepEqual(await world.repairer.repair(1), { state: 'transient-failed', reason: 'timeout' });
});

test('サブタイトルは作品辞書の値だけを、欠けている項目としてのみ埋める', async () => {
    const world = makeWorld({
        episodes: [{ id: 50, seriesId: 7, seasonNumber: 1, episodeNumber: 3, title: null, comment: null }],
        link: { recordedId: 1, seriesId: 7, channelId: 10, episodeId: 50, broadcastId: null, airType: 'first', matchMethod: 'title', manualLock: false, confidence: 0.9, updatedAt: 500 },
    });
    await world.repairer.repair(1);
    assert.deepEqual(world.calls.fillEpisodeMetadata, [{ id: 50, value: { title: '第三話', titleSyobocalKey: 'v1:100:1:3' } }]);
    // 放送回コメントなど話数共通の値は書かない (書くのはサブタイトルとその由来キーだけ)
    assert.equal(Object.keys(world.calls.fillEpisodeMetadata[0].value).join(','), 'title,titleSyobocalKey');
});

test('サブタイトルが既にある話数には触らない', async () => {
    const world = makeWorld({
        episodes: [{ id: 50, seriesId: 7, seasonNumber: 1, episodeNumber: 3, title: '手動の題名', comment: null }],
        link: { recordedId: 1, seriesId: 7, channelId: 10, episodeId: 50, broadcastId: null, airType: 'first', matchMethod: 'title', manualLock: false, confidence: 0.9, updatedAt: 500 },
    });
    await world.repairer.repair(1);
    assert.equal(world.calls.fillEpisodeMetadata.length, 0);
});

test('書き込み直前に録画リンクが変わっていたら何も書かず write-conflict の一時失敗', async () => {
    const world = makeWorld({ fillResult: { kind: 'conflict' } });
    const outcome = await world.repairer.repair(1);
    assert.deepEqual(outcome, { state: 'transient-failed', reason: 'write-conflict' });
    assert.equal(world.state.link.seriesId, 7);
    assert.equal(world.state.link.episodeId, null);
});

test('放送回の所属が別の作品なら放送回だけ付けず、判定不能 (broadcast-conflict) にする', async () => {
    const world = makeWorld({
        fillResult: (value, state) => {
            // 話数だけ書けたが、放送回は別作品の所属で付けられなかった
            state.link.episodeId = value.episodeId;
            return { kind: 'written', broadcastSkipped: true };
        },
    });
    const outcome = await world.repairer.repair(1);
    assert.deepEqual(outcome, { state: 'no-data', reason: 'broadcast-conflict' });
});

test('放送予定が無い録画は放送回が欠けたまま no-data (source-no-data)', async () => {
    const world = makeWorld({ program: { match: null, detail: '該当する放送予定なし' } });
    const outcome = await world.repairer.repair(1);
    assert.equal(outcome.state, 'no-data');
    assert.equal(outcome.reason, 'source-no-data');
});

test('未確定キューの録画は resolve() を LLM 無し (skipLlm) で呼び、確定したら succeeded になる', async () => {
    const world = makeWorld({
        link: null,
        pending: { recordedId: 1, reason: 'ambiguous' },
        resolverAfter: state => {
            state.link = { recordedId: 1, seriesId: 7, channelId: 10, episodeId: 50, broadcastId: 900, airType: 'first', matchMethod: 'title', manualLock: false, confidence: 0.9, updatedAt: 9 };
            state.episodes = [{ id: 50, seriesId: 7, seasonNumber: 1, episodeNumber: 3, title: '第三話', comment: null }];
        },
    });
    const outcome = await world.repairer.repair(1);
    assert.equal(world.calls.resolve.length, 1);
    assert.equal(world.calls.resolve[0].skipLlm, true);
    assert.deepEqual(outcome, { state: 'succeeded', reason: null });
});

test('未確定キューに無い未リンク録画は判定しない (not-queued)', async () => {
    const world = makeWorld({ link: null, pending: null });
    assert.deepEqual(await world.repairer.repair(1), { state: 'no-data', reason: 'not-queued' });
    assert.equal(world.calls.resolve.length, 0);
});

test('未確定の再判定で照会が一時障害なら transient-failed (理由は判定の説明から分類)', async () => {
    const world = makeWorld({
        link: null,
        pending: { recordedId: 1, reason: 'source-unavailable' },
        resolverAfter: state => {
            state.pending = { recordedId: 1, reason: 'source-unavailable' };
        },
    });
    const outcome = await world.repairer.repair(1);
    assert.deepEqual(outcome, { state: 'transient-failed', reason: 'rate-limited' });
});

test('未確定の再判定が resolve() の例外で落ちたら transient-failed', async () => {
    const world = makeWorld({ link: null, pending: { recordedId: 1, reason: 'ambiguous' }, resolverThrows: 'socket hang up' });
    assert.deepEqual(await world.repairer.repair(1), { state: 'transient-failed', reason: 'network' });
});

test('未確定の再判定でも候補が複数で確定しなければ ambiguous の判定不能', async () => {
    const world = makeWorld({
        link: null,
        pending: { recordedId: 1, reason: 'ambiguous' },
        resolverAfter: state => {
            state.pending = { recordedId: 1, reason: 'ambiguous' };
        },
    });
    assert.deepEqual(await world.repairer.repair(1), { state: 'no-data', reason: 'ambiguous' });
});
