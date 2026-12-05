'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const RecordedApiModel = require('../../dist/model/api/recorded/RecordedApiModel').default;

const itemUtil = { convertRecordedToRecordedItem: value => value };

function buildModel({ enabled, ipc }) {
    return new RecordedApiModel(
        ipc,
        { findAll: async () => [[], 0], findId: async () => null, findIds: async () => [], findDuplicateCandidates: async () => [] },
        { getRecordedIndex: () => ({}) },
        itemUtil,
        { getConfig: () => ({ featureFlags: { externalFileImport: enabled } }) },
        { findByVideoFileIds: async () => [] },
        { findLink: async () => null, listRecorded: async () => [] },
        { findAll: async () => [] },
    );
}

test('startImportJob / getImportJobStatus / retryImportJob reject while the feature flag is off', async () => {
    const model = buildModel({ enabled: false, ipc: {} });
    await assert.rejects(() => model.startImportJob({ items: [] }), /ExternalFileImportFeatureIsDisabled/);
    await assert.rejects(() => model.getImportJobStatus('job1'), /ExternalFileImportFeatureIsDisabled/);
    await assert.rejects(() => model.retryImportJob('job1'), /ExternalFileImportFeatureIsDisabled/);
});

test('startImportJob delegates to IPC and returns the issued jobId', async () => {
    let sentItems;
    const ipc = {
        recorded: {
            startImportJob: async items => {
                sentItems = items;
                return 'job-123';
            },
        },
    };
    const model = buildModel({ enabled: true, ipc });

    const result = await model.startImportJob({
        items: [
            {
                filePath: '/edcb/sample.ts',
                channelId: 1,
                name: 'サンプル',
                startAt: 1000,
                parentDirectoryName: 'recorded',
                fileType: 'ts',
            },
        ],
    });

    assert.equal(result.jobId, 'job-123');
    assert.equal(sentItems[0].localFilePath, '/edcb/sample.ts');
});

test('startImportJob rejects an empty item list without calling IPC', async () => {
    let called = false;
    const ipc = { recorded: { startImportJob: async () => ((called = true), 'job') } };
    const model = buildModel({ enabled: true, ipc });

    await assert.rejects(() => model.startImportJob({ items: [] }), /ImportItemsAreEmpty/);
    assert.equal(called, false);
});

test('getImportJobStatus and retryImportJob proxy to IPC', async () => {
    const status = { jobId: 'job-1', total: 2, done: 2, successCount: 1, failedCount: 1, skippedCount: 0, isRunning: false, results: [] };
    const ipc = {
        recorded: {
            getImportJobStatus: async jobId => (jobId === 'job-1' ? status : null),
            retryImportJob: async jobId => (jobId === 'job-1' ? 'job-2' : null),
        },
    };
    const model = buildModel({ enabled: true, ipc });

    assert.deepEqual(await model.getImportJobStatus('job-1'), status);
    assert.equal(await model.getImportJobStatus('unknown'), null);
    assert.deepEqual(await model.retryImportJob('job-1'), { jobId: 'job-2' });
    assert.equal(await model.retryImportJob('unknown'), null);
});

test('取り込みフォルダーの監視状況・再走査・一覧は、機能が無効なあいだ拒否する', async () => {
    const model = buildModel({ enabled: false, ipc: {} });
    await assert.rejects(() => model.getImportWatchStatus(), /ExternalFileImportFeatureIsDisabled/);
    await assert.rejects(() => model.scanImportWatch(), /ExternalFileImportFeatureIsDisabled/);
    await assert.rejects(() => model.getImportedItems({}), /ExternalFileImportFeatureIsDisabled/);
});

test('監視状況と再走査は Operator へ IPC で取り次ぐ', async () => {
    const status = { enabled: true, dirs: [] };
    const model = buildModel({
        enabled: true,
        ipc: { recorded: { getImportWatchStatus: async () => status, scanImportWatch: async () => false } },
    });
    assert.equal(await model.getImportWatchStatus(), status);
    assert.deepEqual(await model.scanImportWatch(), { started: false });
});

test('取り込み済みの外部ファイル一覧は、状態・フォルダー・キーワードで絞り、問題のあるものを先に並べる', async () => {
    const videos = [
        { id: 1, recordedId: 10, parentDirectoryName: 'edcb', filePath: 'a/news.ts', name: 'news', size: 1, importStatus: null, importStatusAt: null },
        { id: 2, recordedId: 11, parentDirectoryName: 'edcb', filePath: 'b/drama.ts', name: 'drama', size: 2, importStatus: 'missing', importStatusAt: 5 },
        { id: 3, recordedId: 12, parentDirectoryName: 'nas', filePath: 'c/movie.ts', name: 'movie', size: 3, importStatus: 'detached', importStatusAt: 6 },
        { id: 4, recordedId: 13, parentDirectoryName: 'nas', filePath: 'd/anime.ts', name: 'anime', size: 4, importStatus: null, importStatusAt: null },
    ];
    const model = buildModel({ enabled: true, ipc: {} });
    model.videoFileDB = { findExternal: async () => videos };
    model.recordedDB = { findId: async id => ({ name: `rec${id}`, channelId: 1, startAt: 100 + id }) };

    const all = await model.getImportedItems({});
    assert.deepEqual(all.counts, { all: 4, ok: 2, missing: 1, detached: 1 });
    // 問題のあるもの (3, 2) が先。あとは新しい取り込み順 (4, 1)
    assert.deepEqual(all.items.map(i => i.videoFileId), [3, 2, 4, 1]);
    assert.equal(all.items[0].status, 'detached');
    assert.equal(all.items[2].status, null);
    assert.equal(all.items[2].recordedName, 'rec13');

    assert.deepEqual((await model.getImportedItems({ status: 'missing' })).items.map(i => i.videoFileId), [2]);
    assert.deepEqual((await model.getImportedItems({ status: 'ok' })).items.map(i => i.videoFileId), [4, 1]);
    assert.deepEqual((await model.getImportedItems({ dirName: 'nas' })).items.map(i => i.videoFileId), [3, 4]);
    assert.deepEqual((await model.getImportedItems({ keyword: 'DRAMA' })).items.map(i => i.videoFileId), [2]);
    // 状態ごとの件数は絞り込みの影響を受けない。総数は絞り込み後
    const filtered = await model.getImportedItems({ keyword: 'news' });
    assert.equal(filtered.total, 1);
    assert.deepEqual(filtered.counts, { all: 4, ok: 2, missing: 1, detached: 1 });
    // ページング
    const page = await model.getImportedItems({ limit: 2, offset: 1 });
    assert.deepEqual(page.items.map(i => i.videoFileId), [2, 4]);
    assert.equal(page.total, 4);
});
