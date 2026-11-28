'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const planner = require('../../dist/model/series/SeriesCommentRepairPlanner');

const { broadcastKey, toRepairLookup, planSeriesCommentRepair, countSeriesCommentRepairPlans } = planner;

// 自局の放送予定 (照会結果の match に相当する値)
const match = (overrides = {}) => ({
    tid: 100,
    count: 3,
    subTitle: '第3話のサブ',
    comment: '定刻放送',
    startAt: 1000,
    endAt: 2000,
    exactStart: true,
    isRerun: false,
    isFirstEpisode: false,
    isFinalEpisode: false,
    viaKeyStation: false,
    chId: 20,
    pid: 7,
    revision: 2,
    externalUpdatedAt: 5,
    ...overrides,
});

const ownLookup = (overrides = {}) => toRepairLookup({ match: match(overrides), detail: '放送予定から特定' });
const noneLookup = (detail = '放送予定なし') => ({ kind: 'none', detail });
const pendingLookup = () => ({ kind: 'unavailable', detail: '取得失敗' });

const recording = (recordedId, episodeId, lookup, extra = {}) => ({
    recordedId,
    episodeId,
    channelId: 20,
    startAt: 1000,
    currentBroadcastId: null,
    lookup,
    ...extra,
});

const input = (overrides = {}) => ({
    seriesId: 1,
    seriesSyobocalTid: 100,
    episodes: [],
    recordings: [],
    existingBroadcasts: new Map(),
    ...overrides,
});

test('toRepairLookup: 照会失敗は unavailable、該当なしは none、キー局の代用は放送回にしない', () => {
    assert.deepEqual(toRepairLookup({ match: null, detail: '失敗', unavailable: true }), {
        kind: 'unavailable',
        detail: '失敗',
    });
    assert.deepEqual(toRepairLookup({ match: null, detail: '該当なし' }), { kind: 'none', detail: '該当なし' });

    const viaKey = toRepairLookup({ match: match({ viaKeyStation: true }), detail: '代用' });
    assert.equal(viaKey.kind, 'none');
    assert.match(viaKey.detail, /系列キー局/u);
});

test('toRepairLookup: 自局の放送は確度つきで own になり、開始時刻がずれた場合は確度を下げる', () => {
    const exact = toRepairLookup({ match: match({ exactStart: true }), detail: '' });
    assert.equal(exact.kind, 'own');
    assert.equal(exact.program.tid, 100);
    assert.equal(exact.program.comment, '定刻放送');
    assert.equal(exact.program.confidence, 0.98);

    const contained = toRepairLookup({ match: match({ exactStart: false }), detail: '' });
    assert.equal(contained.program.confidence, 0.92);
});

test('broadcastKey: 局と放送開始時刻で一意になる', () => {
    assert.equal(broadcastKey(20, 1000), '20:1000');
    assert.notEqual(broadcastKey(20, 1000), broadcastKey(30, 1000));
});

test('自局の放送が引けた録画は放送回を新規作成して紐付け、話数コメントが一致すれば移行する', () => {
    const plan = planSeriesCommentRepair(
        input({
            episodes: [{ episodeId: 10, comment: '定刻放送', commentSource: 'dictionary' }],
            recordings: [recording(1, 10, ownLookup())],
        }),
    );

    const r = plan.recordings[0];
    assert.equal(r.outcome, 'linked');
    assert.equal(r.linkChanged, true);
    assert.equal(r.broadcast.action, 'create');
    assert.equal(r.broadcast.existingId, null);
    assert.equal(r.broadcast.draft.channelId, 20);
    assert.equal(r.broadcast.draft.startAt, 1000);
    assert.equal(r.broadcast.draft.airType, 'first');
    assert.equal(r.broadcast.draft.confidence, 0.98);

    const e = plan.episodes[0];
    assert.equal(e.action, 'migrate');
    assert.equal(e.expectedComment, '定刻放送');
    assert.equal(e.expectedCommentSource, 'dictionary');
});

test('話数コメントと一致する放送回が無ければ話数共通のまま残す (全録画へは割り当てない)', () => {
    const plan = planSeriesCommentRepair(
        input({
            episodes: [{ episodeId: 10, comment: '別の局の放送のコメント', commentSource: 'dictionary' }],
            recordings: [recording(1, 10, ownLookup({ comment: '定刻放送' }))],
        }),
    );
    assert.equal(plan.recordings[0].outcome, 'linked');
    assert.equal(plan.episodes[0].action, 'keep');
    assert.equal(plan.episodes[0].expectedComment, null);
});

test('自局の放送予定が無い録画は放送回を作らず、話数コメントを移行の根拠にもしない', () => {
    const plan = planSeriesCommentRepair(
        input({
            episodes: [{ episodeId: 10, comment: '定刻放送', commentSource: 'dictionary' }],
            recordings: [recording(1, 10, noneLookup())],
        }),
    );
    assert.equal(plan.recordings[0].outcome, 'noBroadcast');
    assert.equal(plan.recordings[0].broadcast, null);
    assert.equal(plan.episodes[0].action, 'keep');
});

test('照会に失敗した録画があると、同じ話数は判定できるまで話数コメントを消さない (保留)', () => {
    const plan = planSeriesCommentRepair(
        input({
            episodes: [{ episodeId: 10, comment: '定刻放送', commentSource: 'dictionary' }],
            recordings: [recording(1, 10, ownLookup()), recording(2, 10, pendingLookup(), { channelId: 30 })],
        }),
    );
    assert.equal(plan.recordings[0].outcome, 'linked');
    assert.equal(plan.recordings[1].outcome, 'pending');
    assert.equal(plan.recordings[1].broadcast, null);
    assert.equal(plan.episodes[0].action, 'deferred');
});

test('手動で編集した話数コメントは、その録画の紐付けも含めて一切変更しない', () => {
    const plan = planSeriesCommentRepair(
        input({
            episodes: [{ episodeId: 10, comment: '手動のコメント', commentSource: 'manual' }],
            recordings: [recording(1, 10, ownLookup({ comment: '手動のコメント' }))],
        }),
    );
    assert.equal(plan.recordings[0].outcome, 'manualSkipped');
    assert.equal(plan.recordings[0].broadcast, null);
    assert.equal(plan.episodes[0].action, 'manualSkipped');
});

test('話数コメントが無い話数と、紐付く録画が無い話数は何もしない', () => {
    const plan = planSeriesCommentRepair(
        input({
            episodes: [
                { episodeId: 10, comment: null, commentSource: null },
                { episodeId: 11, comment: '定刻放送', commentSource: 'dictionary' },
            ],
            recordings: [recording(1, 10, ownLookup({ comment: null }))],
        }),
    );
    assert.equal(plan.episodes.find(e => e.episodeId === 10).action, 'none');
    assert.equal(plan.episodes.find(e => e.episodeId === 11).action, 'none');
});

test('シリーズの TID が未確定なら放送回を作らない', () => {
    const plan = planSeriesCommentRepair(
        input({
            seriesSyobocalTid: null,
            recordings: [recording(1, null, ownLookup())],
        }),
    );
    assert.equal(plan.recordings[0].outcome, 'mismatched');
    assert.match(plan.recordings[0].detail, /TID が未確定/u);
    assert.equal(plan.recordings[0].broadcast, null);
});

test('放送予定の作品がシリーズと一致しなければ触らない', () => {
    const plan = planSeriesCommentRepair(
        input({
            recordings: [recording(1, null, ownLookup({ tid: 999 }))],
        }),
    );
    assert.equal(plan.recordings[0].outcome, 'mismatched');
    assert.match(plan.recordings[0].detail, /作品が一致しない/u);
});

test('別の作品の放送回と同じ放送は触らない', () => {
    const existing = new Map([[broadcastKey(20, 1000), { id: 5, seriesId: 2, manualLock: false }]]);
    const plan = planSeriesCommentRepair(
        input({
            existingBroadcasts: existing,
            recordings: [recording(1, null, ownLookup())],
        }),
    );
    assert.equal(plan.recordings[0].outcome, 'mismatched');
    assert.match(plan.recordings[0].detail, /別の作品/u);
});

test('既存の放送回は内容を更新して紐付ける。紐付けが同じなら linkChanged は false', () => {
    const existing = new Map([[broadcastKey(20, 1000), { id: 5, seriesId: 1, manualLock: false }]]);
    const plan = planSeriesCommentRepair(
        input({
            existingBroadcasts: existing,
            recordings: [
                recording(1, null, ownLookup(), { currentBroadcastId: null }),
                recording(2, null, ownLookup(), { currentBroadcastId: 5 }),
            ],
        }),
    );
    assert.equal(plan.recordings[0].broadcast.action, 'update');
    assert.equal(plan.recordings[0].broadcast.existingId, 5);
    assert.equal(plan.recordings[0].linkChanged, true);
    assert.equal(plan.recordings[1].linkChanged, false);
});

test('手動確定の放送回へは紐付けだけ行い、内容は変えない (keepManual)', () => {
    const existing = new Map([[broadcastKey(20, 1000), { id: 5, seriesId: 1, manualLock: true }]]);
    const plan = planSeriesCommentRepair(
        input({
            existingBroadcasts: existing,
            recordings: [recording(1, null, ownLookup())],
        }),
    );
    assert.equal(plan.recordings[0].outcome, 'linked');
    assert.equal(plan.recordings[0].broadcast.action, 'keepManual');
});

test('再放送フラグの立った放送予定は放送種別を rerun にする', () => {
    const plan = planSeriesCommentRepair(
        input({
            recordings: [recording(1, null, ownLookup({ isRerun: true }))],
        }),
    );
    assert.equal(plan.recordings[0].broadcast.draft.airType, 'rerun');
});

test('件数の集計: 放送回は同じ局・時刻を 1 件として数え、話数の判定ごとに数える', () => {
    const plan = planSeriesCommentRepair(
        input({
            episodes: [
                { episodeId: 10, comment: '定刻放送', commentSource: 'dictionary' },
                { episodeId: 11, comment: '手動', commentSource: 'manual' },
                { episodeId: 12, comment: '残す', commentSource: null },
                { episodeId: 13, comment: '保留', commentSource: null },
            ],
            recordings: [
                recording(1, 10, ownLookup()),
                recording(2, 10, ownLookup(), { currentBroadcastId: 7 }),
                recording(3, 11, ownLookup({ comment: '手動' })),
                recording(4, 12, noneLookup()),
                recording(5, 13, pendingLookup()),
                recording(6, null, ownLookup({ tid: 999 })),
            ],
        }),
    );
    const counts = countSeriesCommentRepairPlans([plan]);
    assert.equal(counts.recordings, 6);
    assert.equal(counts.linked, 2);
    assert.equal(counts.alreadyLinked, 0);
    assert.equal(counts.broadcastsCreated, 1);
    assert.equal(counts.broadcastsUpdated, 0);
    assert.equal(counts.noBroadcast, 1);
    assert.equal(counts.pending, 1);
    assert.equal(counts.manualSkipped, 1);
    assert.equal(counts.mismatched, 1);
    assert.equal(counts.episodesMigrated, 1);
    assert.equal(counts.episodesKept, 1);
    assert.equal(counts.episodesDeferred, 1);
    assert.equal(counts.episodesManualSkipped, 1);
});

test('件数の集計: 作品をまたいでも件数を合計できる (addSeriesCommentRepairCounts)', () => {
    const one = countSeriesCommentRepairPlans([
        planSeriesCommentRepair(input({ recordings: [recording(1, null, ownLookup())] })),
    ]);
    const sum = planner.addSeriesCommentRepairCounts(one, one);
    assert.equal(sum.recordings, 2);
    assert.equal(sum.broadcastsCreated, 2);
    assert.equal(one.recordings, 1);
});
