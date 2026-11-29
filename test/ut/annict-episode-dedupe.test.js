'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const AnnictSyncQueueModel = require('../../dist/model/metadata/annict/AnnictSyncQueueModel').default;

// 同じ話数を 2 録画 (別局・別ファイル) が指す状況を作る。キューは AnnictWatchSyncDB と同じ一意キー
function makeQueueDB() {
    const rows = new Map();
    let nextId = 1;
    return {
        rows,
        enqueue: async value => {
            const current = [...rows.values()].find(x => x.seriesId === value.seriesId && x.seriesEpisodeId === value.seriesEpisodeId);
            if (current) {
                if (current.status === 'sent') return current;
                Object.assign(current, { status: 'pending', nextAttemptAt: value.now });
                return current;
            }
            const row = { id: nextId++, ...value, status: 'pending', attempts: 0, nextAttemptAt: value.now, recordedId: value.recordedId };
            rows.set(row.id, row);
            return row;
        },
        findDue: async () => [...rows.values()].filter(x => x.status === 'pending'),
        markSent: async id => {
            rows.get(id).status = 'sent';
        },
        markFailed: async () => undefined,
        findBySeriesId: async seriesId => [...rows.values()].filter(x => x.seriesId === seriesId),
    };
}

function makeFixture({ annictId = 'annict-1' } = {}) {
    const series = { id: 1, title: '作品', annictId, syobocalTid: null };
    const episodes = { 10: { id: 10, episodeNumber: 1 }, 11: { id: 11, episodeNumber: 2 } };
    const links = { 1: { seriesId: 1, episodeId: 10 }, 2: { seriesId: 1, episodeId: 10 }, 3: { seriesId: 1, episodeId: 11 } };
    const seriesDB = {
        findLink: async recordedId => links[recordedId] ?? null,
        getSeries: async id => (id === 1 ? series : null),
        findEpisodeById: async id => episodes[id] ?? null,
        listRecorded: async () => [],
        updateExternalMetadata: async () => undefined,
    };
    const calls = { search: 0, push: [] };
    const metadata = {
        search: async () => {
            calls.search++;
            return [{ externalId: 'annict-1', score: 1, syobocalTid: null }];
        },
        pushWatchRecord: async (provider, workId, episodeNumber) => {
            calls.push.push({ workId, episodeNumber });
            return { recordId: `r${calls.push.length}` };
        },
    };
    const settingsDB = { getAll: async () => ({ metadata: { annict: { syncEnabled: true } } }) };
    const config = { getConfig: () => ({ featureFlags: { metadataProviders: true, annictSync: true } }) };
    const queueDB = makeQueueDB();
    const model = new AnnictSyncQueueModel(config, seriesDB, queueDB, metadata, settingsDB);
    const wait = () => new Promise(resolve => setTimeout(resolve, 15));
    return { model, queueDB, calls, wait };
}

test('同じ話数を別録画で視聴完了しても、送信済みなら再登録も再送もしない', async () => {
    const { model, queueDB, calls, wait } = makeFixture();
    model.enqueueFromWatchHistory(1);
    await wait();
    assert.equal(calls.push.length, 1);
    assert.equal([...queueDB.rows.values()][0].status, 'sent');
    // 別局の録画 (2) で視聴完了
    model.enqueueFromWatchHistory(2);
    await wait();
    assert.equal(queueDB.rows.size, 1);
    assert.equal(calls.push.length, 1);
    assert.equal([...queueDB.rows.values()][0].status, 'sent');
});

test('送信済みの話数は外部の作品 ID 解決 (検索) も行わない', async () => {
    // annictId が未確定の作品。最初の録画で確定 → 送信済み。2 本目の録画では検索を繰り返さない
    const { model, calls, wait } = makeFixture({ annictId: null });
    model.enqueueFromWatchHistory(1);
    await wait();
    assert.equal(calls.push.length, 1);
    const searchAfterFirst = calls.search;
    model.enqueueFromWatchHistory(2);
    await wait();
    assert.equal(calls.search, searchAfterFirst);
    assert.equal(calls.push.length, 1);
});

test('別の話数の録画は別の行として投入される (話数単位の判定が過剰に効かない)', async () => {
    const { model, queueDB, calls, wait } = makeFixture();
    model.enqueueFromWatchHistory(1);
    await wait();
    model.enqueueFromWatchHistory(3);
    await wait();
    assert.equal(queueDB.rows.size, 2);
    assert.deepEqual(calls.push.map(x => x.episodeNumber), [1, 2]);
});
