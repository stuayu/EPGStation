'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const Model = require('../../dist/model/api/series/SeriesEpisodesApiModel').default;

const row = (recordedId, episodeId, episodeNumber, broadcastId = null) => ({ recordedId, episodeId, episodeNumber, broadcastId, episodeTitle: '副題', episodeComment: '共通', channelName: '局' });
const recording = id => ({ id, videoFiles: [{ id, type: 'ts', name: 'a.ts', size: 123 }], thumbnails: [{ id: 100 + id, filePath: '/private/image.jpg' }], dropLogFile: null });
function fixture(rows) {
    const calls = { series: 0, rows: 0, details: 0, broadcasts: 0 };
    const db = {
        getSeries: async () => { calls.series++; return { id: 1 }; },
        listRecorded: async () => { calls.rows++; return rows; },
        findEpisodeRecordingDetails: async ids => { calls.details++; return { recorded: ids.map(recording), histories: [{ recordedId: ids[0], status: 'watching', updatedAt: 20 }] }; },
    };
    const broadcasts = { findByIds: async ids => { calls.broadcasts++; return ids.map(id => ({ id, channelId: 10, startAt: 1000, airType: 'rerun', comment: '放送コメント', manualLock: false })); } };
    return { model: new Model({ getConfig: () => ({}) }, db, broadcasts, { getFullFilePathFromVideoFile: () => __filename }), calls };
}
test('ページ境界で同じ話数の録画は分割されず一括取得される', async () => {
    const { model, calls } = fixture([row(1, 10, 1, 5), row(2, 10, 1, 5), row(3, 11, 2, 6)]);
    const result = await model.list(1, 0, 1);
    assert.equal(result.total, 2);
    assert.equal(result.episodes.length, 1);
    assert.deepEqual(result.episodes[0].broadcasts[0].recordings.map(x => x.recordedId), [1, 2]);
    assert.equal(result.episodes[0].broadcasts[0].broadcastComment, '放送コメント');
    assert.equal(result.episodes[0].thumbnail, './api/thumbnails/101');
    assert.equal(result.episodes[0].watchStatus, 'watching');
    assert.deepEqual(calls, { series: 1, rows: 1, details: 1, broadcasts: 1 });
    assert.equal((await model.list(1, 1, 1)).episodes[0].number, 2);
});
test('話数不明を最後にまとめ放送回不明を独立グループにする', async () => {
    const { model } = fixture([row(1, 1, 1, null), row(2, null, null, null), row(3, null, null, 8)]);
    const result = await model.list(1, 0, 10);
    assert.equal(result.total, 2);
    assert.equal(result.episodes[0].broadcasts[0].broadcastId, null);
    assert.equal(result.episodes[1].episodeId, null);
    assert.deepEqual(result.episodes[1].broadcasts.map(x => x.broadcastId), [null, 8]);
});
test('未存在と機能無効を区別する', async () => {
    const { model } = fixture([]);
    model.db.getSeries = async () => null;
    assert.equal(await model.list(1, 0, 1), null);
    model.config.getConfig = () => ({ featureFlags: { seriesLibrary: false } });
    await assert.rejects(model.list(1, 0, 1), /SeriesLibraryFeatureIsDisabled/);
});

test('存在しない動画と保存先不明を除き、存在する候補は返す', async () => {
    const { model } = fixture([row(1, 1, 1), row(2, 1, 1), row(3, 1, 1), row(4, 1, 1)]);
    model.videoUtil.getFullFilePathFromVideoFile = file => file.id === 1 ? __filename : file.id === 2 ? path.join(os.tmpdir(), 'no-such-epgstation-video-file') : file.id === 3 ? null : os.tmpdir();
    const result = await model.list(1, 0, 10);
    assert.deepEqual(result.episodes[0].broadcasts[0].recordings.map(item => item.recordedId), [1]);
});
