'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');

const item = (programId, count, extra = {}) => ({ programId, count, stale: false, ...extra });

test('0 トルは取得済みとして残り、配列に無い番組は未取得 (照合不能) になる', async () => {
    const { ToruCountCache } = await import('../../client/src/util/ToruCountCache.mjs');
    const cache = new ToruCountCache();
    cache.merge([item(1, 0)], [1, 2], 1000);
    assert.equal(cache.get(1).count, 0);
    assert.equal(cache.get(2), undefined);
    assert.equal(cache.isUnmatched(2, 1000), true);
});

test('照合不能は再試行間隔の間は問い合わせ対象から外し、過ぎたら再度対象にする', async () => {
    const { ToruCountCache } = await import('../../client/src/util/ToruCountCache.mjs');
    const cache = new ToruCountCache({ unmatchedRetryMs: 1000 });
    cache.merge([], [5], 0);
    assert.deepEqual(cache.missingIds([5], 500), []);
    assert.deepEqual(cache.missingIds([5], 1000), [5]);
});

test('問い合わせ対象は重複を除き、取得済みを除く', async () => {
    const { ToruCountCache } = await import('../../client/src/util/ToruCountCache.mjs');
    const cache = new ToruCountCache();
    cache.merge([item(1, 10)], [1], 0);
    assert.deepEqual(cache.missingIds([1, 2, 2, 3], 0), [2, 3]);
});

test('古さは stale フラグまたは取得からの経過時間で判定し、未取得は stale にしない', async () => {
    const { ToruCountCache } = await import('../../client/src/util/ToruCountCache.mjs');
    const cache = new ToruCountCache({ staleAfterMs: 100 });
    cache.merge([item(1, 10), item(2, 20, { stale: true })], [1, 2], 0);
    assert.equal(cache.isStale(1, 50), false);
    assert.equal(cache.isStale(1, 101), true);
    assert.equal(cache.isStale(2, 0), true);
    assert.equal(cache.isStale(9, 0), false);
});

test('clear で全件破棄し、不正な item は無視する', async () => {
    const { ToruCountCache } = await import('../../client/src/util/ToruCountCache.mjs');
    const cache = new ToruCountCache();
    cache.merge([null, { count: 3 }, item(4, 3)], [4], 0);
    assert.equal(cache.size, 1);
    cache.clear();
    assert.equal(cache.size, 0);
    assert.equal(cache.get(4), undefined);
});
