'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');

const DAY = 24 * 60 * 60 * 1000;

test('ランキングの初期条件は今後1週間・総合・トル数順・同時放送集約・全予約状態・放送中を含む', async () => {
    const q = await import('../../client/src/util/RankingQueryUtil.mjs');
    const now = new Date(2026, 10, 29, 12, 0, 0).getTime();
    const query = q.buildRankingQuery(q.DEFAULT_RANKING_FILTER, now, 0);
    assert.equal(query.startAt, now);
    assert.equal(query.endAt, now + 7 * DAY);
    assert.equal(query.sort, 'toruCount');
    assert.equal(query.groupBroadcasts, true);
    assert.equal(query.includeOnAir, true);
    assert.equal(query.reservation, 'reserved,unreserved,conflict,skipped,duplicate');
    assert.equal(query.offset, 0);
    assert.equal(query.limit, 20);
    assert.equal('groupId' in query, false);
    assert.equal('regionId' in query, false);
});

test('明日と今日は、実行環境にかかわらず日本時間の午前0時を境にする', async () => {
    const q = await import('../../client/src/util/RankingQueryUtil.mjs');
    const now = Date.parse('2026-11-29T12:00:00+09:00');
    const midnight = Date.parse('2026-11-30T00:00:00+09:00');
    assert.deepEqual(q.resolveRankingRange('tomorrow', now), { startAt: midnight, endAt: midnight + DAY });
    assert.deepEqual(q.resolveRankingRange('today', now), { startAt: now, endAt: midnight });
    assert.equal(q.resolveRankingRange('3days', now).endAt, now + 3 * DAY);
});

test('ランキング画面は日本の深夜境界と、保存した条件・URL指定を区別する', async () => {
    const q = await import('../../client/src/util/RankingQueryUtil.mjs');
    const p = await import('../../client/src/util/RankingPagePreferences.mjs');
    const midnight = Date.parse('2026-11-30T00:00:00+09:00');
    for (const time of [midnight - 1, midnight, midnight + 1]) {
        for (const range of ['today', 'tomorrow']) {
            assert.deepEqual(p.rankingPageCalendarRange(range, time), q.resolveRankingRange(range, time));
        }
    }
    assert.equal(q.resolveRankingRange('today', midnight - 1).endAt, midnight);
    assert.equal(q.resolveRankingRange('today', midnight).endAt, midnight + DAY);
    const key = p.rankingStorageKey('local');
    const map = new Map();
    const storage = { getItem: k => map.get(k), setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) };
    assert.equal(p.restoreRankingPageFilter(storage, key, {}).range, 'today');
    p.saveRankingPageFilter(storage, key, { range: 'tomorrow', regionId: 17 }, {});
    assert.equal(p.restoreRankingPageFilter(storage, key, {}).range, 'tomorrow');
    const linked = p.restoreRankingPageFilter(storage, key, { regionId: '21', range: 'today' });
    assert.equal(linked.regionId, 21);
    assert.equal(linked.range, 'today');
    p.saveRankingPageFilter(storage, key, linked, { regionId: '21', range: 'today' });
    assert.equal(p.restoreRankingPageFilter(storage, key, {}).regionId, 17);
});

test('不正な条件は既定値へ戻し、放送波・地域・ジャンルを安全に絞る', async () => {
    const q = await import('../../client/src/util/RankingQueryUtil.mjs');
    const f = q.normalizeRankingFilter({
        range: 'year',
        groupId: 3,
        regionId: -1,
        sort: 'x',
        genre: 99,
        reservations: ['reserved', 'bogus'],
    });
    assert.equal(f.range, 'week');
    assert.equal(f.groupId, null);
    assert.equal(f.regionId, null);
    assert.equal(f.sort, 'toruCount');
    assert.equal(f.genre, null);
    assert.deepEqual([...f.reservations], ['reserved']);
    const g = q.normalizeRankingFilter({ groupId: 5, regionId: 23, genre: 7, isFree: true, includeOnAir: false });
    const query = q.buildRankingQuery(g, 0, 0);
    assert.equal(query.groupId, 5);
    assert.equal(query.regionId, 23);
    assert.equal(query.genre, 7);
    assert.equal(query.isFree, true);
    assert.equal(query.includeOnAir, false);
    assert.equal(query.groupBroadcasts, true);
    assert.equal(q.buildRankingQuery({ groupBroadcasts: false }, 0, 0).groupBroadcasts, false);
});

test('ページングは20件・最大100件、offset と limit を範囲に収める', async () => {
    const q = await import('../../client/src/util/RankingQueryUtil.mjs');
    assert.equal(q.RANKING_PAGE_SIZE, 20);
    assert.equal(q.RANKING_MAX_ITEMS, 100);
    assert.equal(q.buildRankingQuery({}, 0, 500, 500).offset, 99);
    assert.equal(q.buildRankingQuery({}, 0, 0, 500).limit, 20);
    assert.equal(q.buildRankingQuery({}, 0, -3, 0).limit, 1);
    assert.equal(q.nextRankingOffset(0, null), 0);
    assert.equal(q.nextRankingOffset(20, 35), 20);
    assert.equal(q.nextRankingOffset(35, 35), -1);
    assert.equal(q.nextRankingOffset(100, 300), -1);
});

test('放送波・地域をまたぐ条件では注意文言を出す', async () => {
    const q = await import('../../client/src/util/RankingQueryUtil.mjs');
    assert.equal(q.needsCrossRegionNotice({ groupId: null, regionId: 23 }), true);
    assert.equal(q.needsCrossRegionNotice({ groupId: 1, regionId: null }), true);
    assert.equal(q.needsCrossRegionNotice({ groupId: 1, regionId: 23 }), false);
});
