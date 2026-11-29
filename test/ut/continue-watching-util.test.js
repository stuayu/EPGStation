'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {
    isShowableNextEpisode,
    selectContinueWatching,
    resolveNextWatchingItems,
} = require('../../dist/util/ContinueWatchingUtil');

const makeHistory = (recordedId, status = 'watching', duration = 100, recorded = {}) => ({
    recordedId,
    videoFileId: recordedId * 10,
    status,
    position: 30,
    duration,
    updatedAt: recordedId,
    recorded: recorded === null ? null : { id: recordedId, ...recorded },
});

test('続きからは削除済み・進捗不明を除いて録画単位で重複なく10件選ぶ', () => {
    const rows = [
        makeHistory(1),
        makeHistory(1),
        makeHistory(2, 'watching', 0),
        makeHistory(3, 'watching', 100, null),
        ...Array.from({ length: 12 }, (_, i) => makeHistory(i + 4)),
    ];

    const selected = selectContinueWatching(rows);

    assert.equal(selected.length, 10);
    assert.deepEqual(
        selected.map(row => row.recordedId),
        [1, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    );
});

test('次話候補は視聴中との重複と候補重複を除き、失敗を隠して最大2並列・5件にする', async () => {
    let active = 0;
    let maxActive = 0;
    const watched = Array.from({ length: 10 }, (_, i) => makeHistory(i + 1, 'watched'));
    const results = await resolveNextWatchingItems(watched, new Set([1]), async row => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise(resolve => setTimeout(resolve, 2));
        active--;
        if (row.recordedId === 2) throw new Error('next-up unavailable');
        return { id: row.recordedId < 5 ? 20 : row.recordedId + 20 };
    });

    assert.ok(maxActive <= 2);
    assert.equal(results.length, 5);
    assert.equal(results.filter(item => item.id === 20).length, 1);
    assert.equal(
        results.some(item => item.id === 21),
        false,
    );
    assert.equal(
        results.some(item => item.id === 22),
        false,
    );
});

test('次話候補は応答完了順でなく視聴履歴順にし、同一シリーズを1件にする', async () => {
    const watched = [makeHistory(1, 'watched'), makeHistory(2, 'watched'), makeHistory(3, 'watched')];
    const results = await resolveNextWatchingItems(watched, new Set(), async row => {
        await new Promise(resolve => setTimeout(resolve, row.recordedId === 1 ? 12 : 1));
        return { id: row.recordedId + 10, seriesId: row.recordedId < 3 ? 100 : 200 };
    });

    assert.deepEqual(
        results.map(item => item.id),
        [11, 13],
    );
});

test('次話は次の話数が視聴済み・視聴途中、または続きの一覧と同じ録画なら出さない', () => {
    const continueIds = new Set([7]);

    assert.equal(isShowableNextEpisode({ recordedId: 8 }, 'unwatched', continueIds), true);
    assert.equal(isShowableNextEpisode({ recordedId: 8 }, null, continueIds), true);
    assert.equal(isShowableNextEpisode({ recordedId: 8 }, 'watched', continueIds), false);
    assert.equal(isShowableNextEpisode({ recordedId: 8 }, 'watching', continueIds), false);
    assert.equal(isShowableNextEpisode({ recordedId: 7 }, 'unwatched', continueIds), false);
});
