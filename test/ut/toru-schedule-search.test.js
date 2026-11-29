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
