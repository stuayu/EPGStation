'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const { rankViewCounts } = require('../../dist/model/api/video/ViewRanking');
const WatchHistoryApiModel = require('../../dist/model/api/video/WatchHistoryApiModel').default;

const enabledConfig = { getConfig: () => ({ featureFlags: { watchHistory: true } }) };
const disabledConfig = { getConfig: () => ({ featureFlags: { watchHistory: false } }) };

test('回数の多い順に並べ、同回数は最後に見た新しい順、さらに録画 ID の大きい順にする', () => {
    const rows = [
        { recordedId: 1, viewCount: 2, lastViewedAt: 100 },
        { recordedId: 2, viewCount: 3, lastViewedAt: 50 },
        { recordedId: 3, viewCount: 2, lastViewedAt: 200 },
        { recordedId: 4, viewCount: 2, lastViewedAt: 200 },
    ];
    const { total, items } = rankViewCounts(rows, { offset: 0, limit: 10 });
    assert.equal(total, 4);
    assert.deepEqual(
        items.map(i => i.recordedId),
        [2, 4, 3, 1],
    );
});

test('同じ回数は同順位にし、次の順位は飛ばす (1, 2, 2, 4)', () => {
    const rows = [
        { recordedId: 1, viewCount: 5, lastViewedAt: 1 },
        { recordedId: 2, viewCount: 3, lastViewedAt: 1 },
        { recordedId: 3, viewCount: 3, lastViewedAt: 1 },
        { recordedId: 4, viewCount: 1, lastViewedAt: 1 },
    ];
    const { items } = rankViewCounts(rows, { offset: 0, limit: 10 });
    assert.deepEqual(
        items.map(i => i.rank),
        [1, 2, 2, 4],
    );
});

test('順位は全件に対して付けてから切り出すので、ページをまたいでも順位は変わらない', () => {
    const rows = [1, 2, 3, 4, 5].map(id => ({ recordedId: id, viewCount: 10 - id, lastViewedAt: 1 }));
    const first = rankViewCounts(rows, { offset: 0, limit: 2 });
    const second = rankViewCounts(rows, { offset: 2, limit: 2 });
    assert.equal(first.total, 5);
    assert.equal(second.total, 5);
    assert.deepEqual(
        [...first.items, ...second.items].map(i => [i.recordedId, i.rank]),
        [
            [1, 1],
            [2, 2],
            [3, 3],
            [4, 4],
        ],
    );
});

test('ページ範囲が件数を超えるときは空の配列で、total は全件数のまま', () => {
    const rows = [{ recordedId: 1, viewCount: 1, lastViewedAt: 1 }];
    const { total, items } = rankViewCounts(rows, { offset: 5, limit: 10 });
    assert.equal(total, 1);
    assert.deepEqual(items, []);
    assert.deepEqual(rankViewCounts([], { offset: 0, limit: 10 }), { total: 0, items: [] });
});

function makeModel(opt) {
    const calls = { recordedIds: [], findViewOptions: null };
    const db = {
        findViewCountsByRecorded: async () => opt.rows ?? [],
        findRecent: async () => [[], 0],
        findByVideoFileId: async () => null,
        upsert: async () => ({}),
        deleteByVideoFileId: async () => {},
    };
    const recordedApiModel = {
        get: async id => {
            calls.recordedIds.push(id);
            if (opt.failRecordedIds?.includes(id)) throw new Error('boom');
            return opt.recorded?.[id] ?? null;
        },
    };
    const model = new WatchHistoryApiModel(
        opt.config ?? enabledConfig,
        db,
        { findId: async () => null },
        { enqueueFromWatchHistory: () => {} },
        recordedApiModel,
    );
    return { model, calls };
}

test('視聴数ランキングは順位・回数・録画情報だけを返し、利用者や視聴箇所は含めない', async () => {
    const { model } = makeModel({
        rows: [{ recordedId: 10, viewCount: 4, lastViewedAt: 1 }],
        recorded: { 10: { id: 10, name: '番組' } },
    });
    const result = await model.getViewRanking({ isHalfWidth: false, offset: 0, limit: 10 });
    assert.deepEqual(Object.keys(result).sort(), ['records', 'total']);
    assert.deepEqual(Object.keys(result.records[0]).sort(), ['rank', 'recorded', 'recordedId', 'viewCount']);
    assert.equal(result.records[0].rank, 1);
    assert.equal(result.records[0].viewCount, 4);
    assert.equal(result.records[0].recorded.name, '番組');
});

test('録画情報はページに載る録画だけ引き、取得に失敗した録画は null で残す', async () => {
    const rows = [1, 2, 3].map(id => ({ recordedId: id, viewCount: 10 - id, lastViewedAt: 1 }));
    const { model, calls } = makeModel({
        rows,
        recorded: { 1: { id: 1 }, 2: { id: 2 } },
        failRecordedIds: [2],
    });
    const result = await model.getViewRanking({ isHalfWidth: false, offset: 0, limit: 2 });
    assert.deepEqual(calls.recordedIds, [1, 2]);
    assert.equal(result.total, 3);
    assert.equal(result.records[1].recorded, null);
});

test('limit は上限 50 に収め、未指定なら 10 件', async () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ recordedId: i + 1, viewCount: 1, lastViewedAt: 1 }));
    const { model } = makeModel({ rows });
    assert.equal((await model.getViewRanking({ isHalfWidth: false, limit: 500 })).records.length, 50);
    assert.equal((await model.getViewRanking({ isHalfWidth: false })).records.length, 10);
});

test('視聴履歴機能が無効なら視聴数ランキングも拒否する', async () => {
    const { model } = makeModel({ config: disabledConfig, rows: [] });
    await assert.rejects(model.getViewRanking({ isHalfWidth: false }), /WatchHistoryFeatureIsDisabled/);
});

test('視聴完了回数の設定: 既定 10 件、範囲外は丸める、非数値は既定へ戻す', async () => {
    const settings = await import(
        pathToFileURL(path.join(__dirname, '../../client/src/components/dashboard/widgets/widgetSettings.ts')).href
    );
    assert.deepEqual(settings.defaultWidgetSettings('viewRanking'), { kind: 'viewRanking', customTitle: '', limit: 10 });
    assert.equal(settings.normalizeWidgetSettings('viewRanking', { limit: 999 }).limit, 20);
    assert.equal(settings.normalizeWidgetSettings('viewRanking', { limit: 'x' }).limit, 10);
    assert.ok(settings.DASHBOARD_WIDGET_KINDS.includes('viewRanking'));
});
