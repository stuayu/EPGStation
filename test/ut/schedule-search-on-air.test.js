'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const ScheduleApiModel = require('../../dist/model/api/schedule/ScheduleApiModel').default;

const createModel = requested =>
    new ScheduleApiModel(
        { findAll: async () => [] },
        {
            findRule: async option => {
                requested.push(option);
                return [];
            },
        },
        { getRegion: () => null },
        { updateCache: async () => {}, getAffiliation: () => null },
        { getConfig: () => ({}) },
        undefined,
        undefined,
    );

test('放送中のみを指定すると検索の実行時刻を判定時刻として渡す', async () => {
    const requested = [];
    const before = Date.now();
    await createModel(requested).search({}, false, 10, { onAirOnly: true });
    const after = Date.now();
    assert.equal(requested.length, 1);
    assert.ok(requested[0].onAirAt >= before && requested[0].onAirAt <= after);
});

test('放送中のみを指定しなければ判定時刻を渡さない (ルールの検索と同じ条件のまま)', async () => {
    const requested = [];
    await createModel(requested).search({ keyword: 'a' }, false, 10);
    await createModel(requested).search({ keyword: 'a' }, false, 10, { onAirOnly: false });
    assert.equal(requested.length, 2);
    assert.equal(requested[0].onAirAt, undefined);
    assert.equal(requested[1].onAirAt, undefined);
});
