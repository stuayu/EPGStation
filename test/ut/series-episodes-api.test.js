'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const Model = require('../../dist/model/api/series/SeriesEpisodesApiModel').default;

const row = (recordedId, episodeId, episodeNumber, broadcastId = null) => ({ recordedId, episodeId, episodeNumber, broadcastId, episodeTitle: '副題', episodeComment: '共通', channelName: '局' });
const recording = id => ({ id, videoFiles: [{ id, type: 'ts', name: 'a.ts', size: 123 }], thumbnails: [{ id: 100 + id, filePath: '/private/image.jpg' }], dropLogFile: null });
function fixture(rows, { histories = null, manuals = [], inspectionRows = [] } = {}) {
    const calls = { series: 0, rows: 0, details: 0, broadcasts: 0, sessions: 0, manuals: [] };
    const quality = { calls: [] };
    const db = {
        getSeries: async () => { calls.series++; return { id: 1 }; },
        listRecorded: async () => { calls.rows++; return rows; },
        findEpisodeRecordingDetails: async ids => { calls.details++; return { recorded: ids.map(recording), histories: histories ?? [{ recordedId: ids[0], status: 'watching', updatedAt: 20 }] }; },
    };
    const broadcasts = { findByIds: async ids => { calls.broadcasts++; return ids.map(id => ({ id, channelId: 10, startAt: 1000, airType: 'rerun', comment: '放送コメント', manualLock: false })); } };
    const sessions = { findByRecordedIds: async () => { calls.sessions++; return []; } };
    const episodeWatch = { findManualStates: async (userId, ids) => { calls.manuals.push({ userId, ids }); return manuals; } };
    // 検査行は既定で無し。テストごとの検査行は inspectionRows から返す (呼び出し回数は inspectionCalls に積む)
    const qualityInspections = { findByVideoFileIds: async ids => { quality.calls.push(ids); return inspectionRows; } };
    return { model: new Model({ getConfig: () => ({}) }, db, broadcasts, { getFullFilePathFromVideoFile: () => __filename }, sessions, episodeWatch, qualityInspections), calls, quality };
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
    assert.deepEqual(calls, { series: 1, rows: 1, details: 1, broadcasts: 1, sessions: 1, manuals: [{ userId: null, ids: [10] }] });
    assert.equal((await model.list(1, 1, 1)).episodes[0].number, 2);
});
// 話数不明の録画は話数番号も話数 ID も無いので、エピソード側の共通タイトルは持たない (実 DB と同じ形)
const unknownRow = (recordedId, broadcastId = null, extra = {}) => ({ ...row(recordedId, null, null, broadcastId), episodeTitle: null, episodeComment: null, ...extra });
test('話数不明を最後にまとめ、放送回の無い録画は録画ごとに分ける (total は話数グループ数)', async () => {
    // 話数 1 の確定グループ、放送回不明の話数不明 (r:2)、放送回 8 の話数不明 (b:8) の 3 グループ
    const { model } = fixture([row(1, 1, 1, null), unknownRow(2, null), unknownRow(3, 8)]);
    const result = await model.list(1, 0, 10);
    assert.equal(result.total, 3);
    assert.equal(result.episodes[0].episodeId, 1);
    assert.equal(result.episodes[0].episodeGroupKey, 'e:1');
    assert.equal(result.episodes[1].episodeId, null);
    assert.equal(result.episodes[1].episodeGroupKey, 'r:2');
    assert.deepEqual(result.episodes[1].broadcasts.map(x => x.broadcastId), [null]);
    assert.equal(result.episodes[2].episodeGroupKey, 'b:8');
    assert.deepEqual(result.episodes[2].broadcasts.map(x => x.broadcastId), [8]);
});

test('話数不明の異なる録画は誤結合せず、キーも重複しない', async () => {
    const { model } = fixture([unknownRow(1), unknownRow(2), unknownRow(3)]);
    const result = await model.list(1, 0, 10);
    assert.equal(result.total, 3);
    assert.deepEqual(result.episodes.map(x => x.episodeGroupKey), ['r:1', 'r:2', 'r:3']);
    assert.deepEqual(result.episodes.map(x => x.broadcasts[0].recordings.map(r => r.recordedId)), [[1], [2], [3]]);
});

test('同じ放送回を指す話数不明の録画は 1 グループへ束ね、放送回グループキーも揃える', async () => {
    const { model } = fixture([unknownRow(1, 8), unknownRow(2, 8), unknownRow(3, 9)]);
    const result = await model.list(1, 0, 10);
    assert.equal(result.total, 2);
    const [same, other] = result.episodes;
    assert.equal(same.episodeGroupKey, 'b:8');
    assert.equal(other.episodeGroupKey, 'b:9');
    assert.equal(same.broadcasts.length, 1);
    assert.equal(same.broadcasts[0].broadcastGroupKey, 'b:8');
    assert.deepEqual(same.broadcasts[0].recordings.map(r => r.recordedId), [1, 2]);
});

test('放送回が無くても録画由来の局・開始時刻を出し、metadataStatus は recording-only になる', async () => {
    const { model } = fixture([unknownRow(1, null, { channelId: 33, startAt: 5000 })]);
    const [broadcast] = (await model.list(1, 0, 10)).episodes[0].broadcasts;
    assert.equal(broadcast.broadcastId, null);
    assert.equal(broadcast.broadcastGroupKey, 'r:1');
    assert.equal(broadcast.metadataStatus, 'recording-only');
    assert.equal(broadcast.channelId, 33);
    assert.equal(broadcast.channelName, '局');
    assert.equal(broadcast.startAt, 5000);
    assert.equal(broadcast.airType, 'unknown');
    assert.equal(broadcast.broadcastComment, null);
    assert.equal(broadcast.subTitle, null);
});

test('放送回があれば metadataStatus は confirmed で、放送予定の局・開始時刻を使う', async () => {
    const { model } = fixture([row(1, 1, 1, 5)]);
    const [broadcast] = (await model.list(1, 0, 10)).episodes[0].broadcasts;
    assert.equal(broadcast.metadataStatus, 'confirmed');
    assert.equal(broadcast.broadcastGroupKey, 'b:5');
    assert.equal(broadcast.channelId, 10);
    assert.equal(broadcast.startAt, 1000);
});

test('局名が空の放送回は録画の局名を使い、両方とも無ければ null のまま', async () => {
    const withRecordingName = fixture([{ ...row(1, 1, 1, 5), channelName: '録画局' }]);
    assert.equal((await withRecordingName.model.list(1, 0, 10)).episodes[0].broadcasts[0].channelName, '録画局');
    const noName = fixture([{ ...row(1, 1, 1, 5), channelName: null }]);
    assert.equal((await noName.model.list(1, 0, 10)).episodes[0].broadcasts[0].channelName, null);
});

test('サブタイトルは空白を除いて判定し、空白だけなら話数共通のタイトルへ落とす', async () => {
    const rows = [{ ...row(1, 1, 1, 5), broadcastSubTitle: '   ', episodeTitle: '話共通' }];
    const { model } = fixture(rows);
    const result = await model.list(1, 0, 10);
    assert.equal(result.episodes[0].title, '話共通');
    assert.equal(result.episodes[0].broadcasts[0].subTitle, '話共通');

    const padded = fixture([{ ...row(1, 1, 1, 5), broadcastSubTitle: '  局サブ  ', episodeTitle: null }]);
    const paddedResult = await padded.model.list(1, 0, 10);
    assert.equal(paddedResult.episodes[0].broadcasts[0].subTitle, '局サブ');
});

test('他局の放送回固有のサブタイトルは話数の見出しへ採用しない', async () => {
    // 最良候補 (録画 1) は放送回 5 にサブタイトルが無い。録画 2 (放送回 6) だけが「局 B」を持つ
    const rows = [
        { ...row(1, 1, 1, 5), broadcastSubTitle: null, episodeTitle: null },
        { ...row(2, 1, 1, 6), broadcastSubTitle: '局 B', episodeTitle: null },
    ];
    const { model } = fixture(rows);
    const [episode] = (await model.list(1, 0, 10)).episodes;
    assert.equal(episode.title, null);
    const groups = episode.broadcasts;
    assert.equal(groups.find(x => x.broadcastId === 5).subTitle, null);
    assert.equal(groups.find(x => x.broadcastId === 6).subTitle, '局 B');
});

test('最良候補にサブタイトルが無くても、確認済みの話数共通タイトルを見出しに使う', async () => {
    const rows = [
        { ...row(1, 1, 1, 5), broadcastSubTitle: null, episodeTitle: '話共通' },
        { ...row(2, 1, 1, 6), broadcastSubTitle: '局 B', episodeTitle: '話共通' },
    ];
    const { model } = fixture(rows);
    const [episode] = (await model.list(1, 0, 10)).episodes;
    assert.equal(episode.title, '話共通');
});

test('話数の一覧内では話数グループキーも放送回グループキーも重複しない', async () => {
    const rows = [row(1, 1, 1, 5), row(2, 1, 1, 6), row(3, 1, 1, null), unknownRow(4), unknownRow(5, 8), unknownRow(6, 8), row(7, 2, 2, 5)];
    const { model } = fixture(rows);
    const result = await model.list(1, 0, 100);
    const episodeKeys = result.episodes.map(x => x.episodeGroupKey);
    assert.equal(new Set(episodeKeys).size, episodeKeys.length);
    for (const episode of result.episodes) {
        const broadcastKeys = episode.broadcasts.map(x => x.broadcastGroupKey);
        assert.equal(new Set(broadcastKeys).size, broadcastKeys.length);
    }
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

test('録画セッションを一括取得し欠落と局別サブタイトルを反映する', async () => {
    const rows = [
        { ...row(1, 1, 1, 5), broadcastSubTitle: '局 A' },
        { ...row(2, 1, 1, 6), broadcastSubTitle: '局 B' },
    ];
    const { model } = fixture(rows);
    const calls = [];
    model.recordingSessions = {
        findByRecordedIds: async ids => { calls.push(['sessions', ids]); return [
            { id: 10, recordedId: 1, resultStatus: 'partial' },
            { id: 20, recordedId: 2, resultStatus: 'completed' },
        ]; },
        findAttemptsBySessionIds: async ids => { calls.push(['attempts', ids]); return []; },
    };
    const result = await model.list(1, 0, 10);
    assert.deepEqual(calls, [['sessions', [1, 2]], ['attempts', [10, 20]]]);
    const groups = result.episodes[0].broadcasts;
    assert.equal(groups.find(x => x.broadcastId === 5).subTitle, '局 A');
    assert.equal(groups.find(x => x.broadcastId === 6).subTitle, '局 B');
    assert.equal(groups.find(x => x.broadcastId === 5).recordings[0].qualityLevel, 'incomplete');
    assert.equal(groups.find(x => x.broadcastId === 6).recordings[0].qualityLevel, 'unknown');
});

test('話数の視聴状態は同じ話数の全録画の履歴から集約し、手動設定が新しければそれを使う', async () => {
    const rows = [row(1, 10, 1, 5), row(2, 10, 1, 6)];
    // 別局の録画 (2) を最後まで見ている。録画 1 は視聴途中
    const histories = [
        { recordedId: 1, videoFileId: 11, status: 'watching', position: 300, duration: 1440, updatedAt: 100 },
        { recordedId: 2, videoFileId: 21, status: 'watched', position: 1400, duration: 1440, updatedAt: 200 },
    ];
    const { model } = fixture(rows, { histories });
    assert.equal((await model.list(1, 0, 10)).episodes[0].watchStatus, 'watched');
    // 手動の未視聴 (時刻 300) は新しい → 未視聴として表示される
    const manual = [{ episodeId: 10, status: 'unwatched', updatedAt: 300 }];
    const { model: manualModel } = fixture(rows, { histories, manuals: manual });
    assert.equal((await manualModel.list(1, 0, 10)).episodes[0].watchStatus, 'unwatched');
});

test('話数に録画も手動設定も無ければ watchStatus は null のまま (未視聴と区別する)', async () => {
    const { model } = fixture([row(1, 10, 1, 5)], { histories: [] });
    assert.equal((await model.list(1, 0, 10)).episodes[0].watchStatus, null);
});

test('視聴状態の手動設定は利用者ごとに引く (認証無効・匿名は null)', async () => {
    const { model, calls } = fixture([row(1, 10, 1, 5)]);
    await model.list(1, 0, 10);
    await model.list(1, 0, 10, 7);
    assert.deepEqual(calls.manuals.map(x => x.userId), [null, 7]);
    assert.deepEqual(calls.manuals[1].ids, [10]);
});
