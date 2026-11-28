'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { summarizeEpisodeWatch } = require('../../dist/model/series/EpisodeWatchStatus');

const file = (recordedId, status, position, duration, updatedAt = 100, videoFileId = recordedId * 10) => ({
    recordedId,
    videoFileId,
    status,
    position,
    duration,
    updatedAt,
});

test('録画が無く手動設定も無い話数は未視聴で、履歴なしとして扱われる', () => {
    const s = summarizeEpisodeWatch([], null);
    assert.equal(s.status, 'unwatched');
    assert.equal(s.autoStatus, 'unwatched');
    assert.equal(s.hasState, false);
    assert.equal(s.progress, null);
    assert.equal(s.bestRecordedId, null);
    assert.equal(s.updatedAt, null);
});

test('別局の録画 (TS) を最後まで見れば、もう一方の録画が未視聴でも視聴済みになる', () => {
    const s = summarizeEpisodeWatch([file(1, 'watching', 300, 1440), file(2, 'watched', 1400, 1440, 200)], null);
    assert.equal(s.status, 'watched');
    assert.equal(s.autoStatus, 'watched');
    assert.equal(s.manual, false);
    assert.equal(s.hasState, true);
});

test('視聴中のファイルが複数あれば最大進捗のファイルで進捗と位置を表す', () => {
    const s = summarizeEpisodeWatch(
        [file(1, 'watching', 300, 1440), file(2, 'watching', 900, 1440), file(3, 'unwatched', 0, 1440)],
        null,
    );
    assert.equal(s.status, 'watching');
    assert.equal(s.bestRecordedId, 2);
    assert.equal(s.bestVideoFileId, 20);
    assert.equal(s.position, 900);
    assert.equal(s.duration, 1440);
    assert.equal(Math.round(s.progress * 1000) / 1000, 0.625);
});

test('進捗が同じなら更新が新しいファイルを最大進捗として採る', () => {
    const s = summarizeEpisodeWatch([file(1, 'watching', 500, 1000, 100), file(2, 'watching', 500, 1000, 300)], null);
    assert.equal(s.bestRecordedId, 2);
});

test('duration が 0 のファイルは進捗の算出から外す', () => {
    const s = summarizeEpisodeWatch([file(1, 'watching', 10, 0), file(2, 'watching', 50, 100)], null);
    assert.equal(s.bestRecordedId, 2);
    assert.equal(s.progress, 0.5);
    const none = summarizeEpisodeWatch([file(1, 'unwatched', 0, 0)], null);
    assert.equal(none.progress, null);
    assert.equal(none.bestRecordedId, null);
});

test('手動で視聴済みにした後にファイル履歴が更新されていなければ、手動設定が優先される', () => {
    const s = summarizeEpisodeWatch([file(1, 'watching', 300, 1440, 100)], { status: 'watched', updatedAt: 500 });
    assert.equal(s.status, 'watched');
    assert.equal(s.autoStatus, 'watching');
    assert.equal(s.manual, true);
});

test('録画が無くても手動設定だけで話数の状態を持つ', () => {
    const s = summarizeEpisodeWatch([], { status: 'watched', updatedAt: 500 });
    assert.equal(s.status, 'watched');
    assert.equal(s.manual, true);
    assert.equal(s.hasState, true);
    assert.equal(s.updatedAt, 500);
});

test('手動で未視聴にした後に録画を見切れば、新しい視聴結果が表示に反映される', () => {
    // 手動 "未視聴" (t=500) の後に視聴完了 (t=900) したなら、完了が見える
    const s = summarizeEpisodeWatch([file(1, 'watched', 1400, 1440, 900)], { status: 'unwatched', updatedAt: 500 });
    assert.equal(s.status, 'watched');
    assert.equal(s.manual, false);
    assert.equal(s.updatedAt, 900);
});

test('手動設定と同時刻のファイル履歴は手動設定を採る', () => {
    const s = summarizeEpisodeWatch([file(1, 'watched', 1400, 1440, 500)], { status: 'unwatched', updatedAt: 500 });
    assert.equal(s.status, 'unwatched');
    assert.equal(s.manual, true);
});

test('進捗は 0〜1 に丸め、位置が長さを超えても 1 とする', () => {
    const s = summarizeEpisodeWatch([file(1, 'watched', 2000, 1440)], null);
    assert.equal(s.progress, 1);
    const negative = summarizeEpisodeWatch([file(1, 'watching', -5, 1440)], null);
    assert.equal(negative.progress, 0);
});
