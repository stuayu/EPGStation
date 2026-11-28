'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const EpisodeWatchApiModel = require('../../dist/model/api/series/EpisodeWatchApiModel').default;

const episode = (id, seriesId, episodeNumber, title = `話${id}`) => ({ id, seriesId, episodeNumber, title });
const history = (episodeId, recordedId, status, position, duration, updatedAt, seriesId = 1) => ({
    episodeId,
    seriesId,
    recordedId,
    videoFileId: recordedId * 10,
    status,
    position,
    duration,
    updatedAt,
});

function fixture({ episodes = [], histories = [], manuals = [], recordedFails = false, enabled = true } = {}) {
    const state = { upserts: [] };
    const db = {
        findEpisodesBySeriesId: async seriesId => episodes.filter(e => e.seriesId === seriesId),
        findEpisodesByIds: async ids => episodes.filter(e => ids.includes(e.id)),
        findHistoryRows: async seriesId => histories.filter(h => seriesId === null || h.seriesId === seriesId),
        findManualStates: async (userId, ids) =>
            manuals.filter(m => m.userId === userId && (ids === null || ids.includes(m.episodeId))),
        upsertManual: async o => {
            state.upserts.push(o);
            const row = { episodeId: o.episodeId, userId: o.userId, status: o.status, manual: true, updatedAt: o.now };
            manuals.push(row);
            return row;
        },
        findSeriesTitles: async ids => ids.map(id => ({ id, title: `作品${id}` })),
    };
    const seriesDB = {
        getSeries: async id => (id === 1 || id === 2 ? { id } : null),
        findEpisodeById: async id => episodes.find(e => e.id === id) ?? null,
    };
    const recorded = {
        get: async id => {
            if (recordedFails) throw new Error('gone');
            return { id, name: `録画${id}` };
        },
    };
    const config = { getConfig: () => ({ featureFlags: enabled ? {} : { watchHistory: false } }) };
    return { model: new EpisodeWatchApiModel(config, db, seriesDB, recorded), state, manuals };
}

const EPISODES = [episode(10, 1, 2), episode(11, 1, 1), episode(12, 1, null, '番外'), episode(20, 2, 1)];

test('シリーズの全話数を話数番号順に返し、録画も手動設定も無い話数は未視聴にする', async () => {
    const { model } = fixture({
        episodes: EPISODES,
        histories: [history(10, 1, 'watched', 1400, 1440, 300)],
    });
    const result = await model.getSeriesEpisodeWatch(1, null);
    assert.equal(result.seriesId, 1);
    assert.deepEqual(result.episodes.map(e => e.episodeId), [11, 10, 12]);
    const ep10 = result.episodes.find(e => e.episodeId === 10);
    assert.equal(ep10.status, 'watched');
    assert.equal(ep10.autoStatus, 'watched');
    assert.equal(ep10.bestRecordedId, 1);
    assert.equal(ep10.bestVideoFileId, 10);
    assert.equal(ep10.manual, false);
    const ep11 = result.episodes.find(e => e.episodeId === 11);
    assert.equal(ep11.status, 'unwatched');
    assert.equal(ep11.progress, null);
    assert.equal(ep11.updatedAt, null);
});

test('存在しないシリーズは null を返す', async () => {
    const { model } = fixture({ episodes: EPISODES });
    assert.equal(await model.getSeriesEpisodeWatch(999, null), null);
});

test('視聴履歴機能が無効なら WatchHistoryFeatureIsDisabled を投げる', async () => {
    const { model } = fixture({ episodes: EPISODES, enabled: false });
    await assert.rejects(model.getSeriesEpisodeWatch(1, null), /WatchHistoryFeatureIsDisabled/);
    await assert.rejects(model.listEpisodeWatch({ offset: 0, limit: 10, isHalfWidth: false }, null), /WatchHistoryFeatureIsDisabled/);
    await assert.rejects(model.setEpisodeWatch(10, 'watched', null), /WatchHistoryFeatureIsDisabled/);
});

test('話数単位の一覧は視聴状態を持つ話数だけを最後に更新された順に返し、録画情報とシリーズ名を付ける', async () => {
    const { model } = fixture({
        episodes: EPISODES,
        histories: [
            history(10, 1, 'watching', 300, 1440, 100),
            history(11, 2, 'watched', 1440, 1440, 500),
            history(11, 3, 'unwatched', 0, 1440, 50),
        ],
        manuals: [{ episodeId: 20, userId: null, status: 'watched', manual: true, updatedAt: 400 }],
    });
    const result = await model.listEpisodeWatch({ offset: 0, limit: 10, isHalfWidth: false }, null);
    assert.equal(result.total, 3);
    assert.deepEqual(result.records.map(r => r.episodeId), [11, 20, 10]);
    const first = result.records[0];
    assert.equal(first.seriesTitle, '作品1');
    assert.equal(first.recorded.name, '録画2');
    assert.equal(first.bestRecordedId, 2);
    const manualOnly = result.records[1];
    assert.equal(manualOnly.seriesTitle, '作品2');
    assert.equal(manualOnly.manual, true);
    assert.equal(manualOnly.recorded, null);
});

test('一覧は視聴状態で絞り込め、ページ分割は絞り込み後の件数で行う', async () => {
    const { model } = fixture({
        episodes: EPISODES,
        histories: [history(10, 1, 'watching', 300, 1440, 100), history(11, 2, 'watched', 1440, 1440, 500)],
    });
    const watched = await model.listEpisodeWatch({ offset: 0, limit: 10, status: 'watched', isHalfWidth: false }, null);
    assert.deepEqual(watched.records.map(r => r.episodeId), [11]);
    assert.equal(watched.total, 1);
    const page2 = await model.listEpisodeWatch({ offset: 1, limit: 1, isHalfWidth: false }, null);
    assert.equal(page2.total, 2);
    assert.deepEqual(page2.records.map(r => r.episodeId), [10]);
});

test('録画情報が取れなくても一覧全体は失敗させず recorded を null にする', async () => {
    const { model } = fixture({ episodes: EPISODES, histories: [history(10, 1, 'watching', 300, 1440, 100)], recordedFails: true });
    const result = await model.listEpisodeWatch({ offset: 0, limit: 10, isHalfWidth: false }, null);
    assert.equal(result.records[0].recorded, null);
});

test('手動設定は利用者ごとに分かれ、他の利用者の設定を見ない', async () => {
    const { model } = fixture({
        episodes: EPISODES,
        manuals: [{ episodeId: 10, userId: 7, status: 'watched', manual: true, updatedAt: 100 }],
    });
    assert.equal((await model.getSeriesEpisodeWatch(1, 7)).episodes.find(e => e.episodeId === 10).status, 'watched');
    assert.equal((await model.getSeriesEpisodeWatch(1, 8)).episodes.find(e => e.episodeId === 10).status, 'unwatched');
    assert.equal((await model.getSeriesEpisodeWatch(1, null)).episodes.find(e => e.episodeId === 10).status, 'unwatched');
});

test('話数の手動設定は書き込んで、設定後の状態を返す', async () => {
    const { model, state } = fixture({ episodes: EPISODES });
    const item = await model.setEpisodeWatch(10, 'watched', 7);
    assert.equal(item.status, 'watched');
    assert.equal(item.manual, true);
    assert.equal(item.episodeId, 10);
    assert.equal(state.upserts.length, 1);
    assert.deepEqual({ ...state.upserts[0], now: 0 }, { episodeId: 10, userId: 7, status: 'watched', now: 0 });
});

test('存在しない話数は null、status が不正なら InvalidRequestBody', async () => {
    const { model } = fixture({ episodes: EPISODES });
    assert.equal(await model.setEpisodeWatch(999, 'watched', null), null);
    await assert.rejects(model.setEpisodeWatch(10, 'watching', null), /InvalidRequestBody/);
});
