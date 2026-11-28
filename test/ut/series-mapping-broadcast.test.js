'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const Model = require('../../dist/model/api/series/SeriesMappingApiModel').default;

// 既存の割当 (放送回あり) を持つ録画を再割当したときの放送回の扱いを検証する
function fixtureWithBroadcastLink() {
    let link = {
        recordedId: 1,
        seriesId: 2,
        channelId: 10,
        episodeId: 3,
        broadcastId: 9,
        airType: 'first',
        matchMethod: 'syobocal',
        confidence: 0.98,
        manualLock: false,
    };
    const series = { id: 2, title: '作品', normalizedTitle: '作品' };
    const episodes = {
        3: { id: 3, seriesId: 2, seasonNumber: 1, episodeNumber: 2 },
        4: { id: 4, seriesId: 2, seasonNumber: 1, episodeNumber: 3 },
    };
    const db = {
        findLink: async () => link,
        getSeries: async id => (id === 2 ? series : null),
        findEpisodeById: async id => episodes[id] ?? null,
        findEpisode: async (seriesId, seasonNumber, episodeNumber) =>
            Object.values(episodes).find(x => x.episodeNumber === episodeNumber) ?? null,
        createEpisode: async () => {
            throw new Error('unexpected createEpisode');
        },
        createSeries: async value => ({ ...value, id: 2 }),
        saveLink: async value => (link = { ...value, id: 4 }),
        addHistory: async value => ({ ...value }),
        deletePendingMatchByRecordedId: async () => {},
        upsertAlias: async () => {},
        getLatestHistoryForRecorded: async () => null,
        markHistoryUndone: async () => {},
    };
    const broadcastDB = { findById: async () => null };
    const recorded = { id: 1, name: '作品 第2話', channelId: 10, startAt: 100 };
    const model = new Model(
        { getConfig: () => ({ featureFlags: { seriesLibrary: true } }) },
        { findId: async () => recorded },
        db,
        { resolve: async () => null },
        broadcastDB,
    );

    return { model, getLink: () => link };
}

test('a manual re-assignment keeps the broadcast while the series and the episode stay the same', async () => {
    const { model, getLink } = fixtureWithBroadcastLink();
    // 放送種別だけを直す (同じ話数) ので、放送回のコメントは消さない
    const result = await model.update(1, { seriesId: 2, seasonNumber: 1, episodeNumber: 2, airType: 'rerun' });
    assert.equal(result.airType, 'rerun');
    assert.equal(getLink().episodeId, 3);
    assert.equal(getLink().broadcastId, 9);
});

test('a manual re-assignment to another episode drops the broadcast link', async () => {
    const { model, getLink } = fixtureWithBroadcastLink();
    const result = await model.update(1, { seriesId: 2, seasonNumber: 1, episodeNumber: 3, airType: 'first' });
    assert.equal(result.episodeId, 4);
    assert.equal(getLink().episodeId, 4);
    assert.equal(getLink().broadcastId, null);
});
