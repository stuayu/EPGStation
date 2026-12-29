'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const ScheduleApiModel = require('../../dist/model/api/schedule/ScheduleApiModel').default;

const p = (id, startAt) => ({ id, channelId: 10, startAt, endAt: startAt + 1000, duration: 1000, isFree: true, name: `P${id}`, halfWidthName: `P${id}`, description: null, extended: null, rawExtended: null });

test('トル数検索は全候補をキャッシュ順に並べ替えてから limit を適用する', async () => {
    let requestedOption = null;
    const programs = [p(1, 100), p(2, 200), p(3, 300)];
    const counts = {
        '1': { count: 12, highlightBase: 10, ratio: 1.2, popularityLevel: 'normal', regions: [23], updatedAt: 1000 },
        '2': { count: 80, highlightBase: 10, ratio: 8, popularityLevel: 'so-many', regions: [23], updatedAt: 1000 },
        '3': { count: 30, highlightBase: 10, ratio: 3, popularityLevel: 'many', regions: [23], updatedAt: 1000 },
    };
    const model = new ScheduleApiModel(
        { findAll: async () => [] },
        { findRule: async option => { requestedOption = option; return programs; } },
        { getRegion: () => null },
        { updateCache: async () => {}, getAffiliation: () => null },
        { getConfig: () => ({}) },
        undefined,
        { snapshot: () => ({ updatedAt: 1000, programCounts: counts }) },
    );
    const result = await model.search({}, false, 2, { toruSort: 'popularity', toruRegionId: 23 });
    assert.equal(requestedOption.limit, 2);
    assert.equal(requestedOption.skipLimit, true);
    assert.deepEqual(result.map(item => item.id), [2, 3]);
});

test('local のトル数検索は地域別値と倍率で並べ替えてから limit を適用する', async () => {
    const programs = [p(1, 100), p(2, 200), p(3, 300)];
    const counts = {
        '1': { count: 100, localCount: 20, ratio: 10, localRatio: 0.5, regions: [23] },
        '2': { count: 30, localCount: 70, ratio: 3, localRatio: 7, regions: [23] },
        '3': { count: 80, localCount: 40, ratio: 8, localRatio: 4, regions: [23] },
    };
    const model = new ScheduleApiModel(
        { findAll: async () => [] },
        { findRule: async () => programs },
        { getRegion: () => null },
        { updateCache: async () => {}, getAffiliation: () => null },
        { getConfig: () => ({}) },
        undefined,
        { snapshot: () => ({ updatedAt: 1000, programCounts: counts }) },
    );
    const result = await model.search({}, false, 2, { toruSort: 'popularity', toruDisplayMode: 'local', toruRegionId: 23 });
    assert.deepEqual(result.map(item => item.id), [2, 3]);
});
