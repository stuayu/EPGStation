'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const SeriesCommentRepairModel = require('../../dist/model/series/SeriesCommentRepairModel').default;

const noopLogger = { system: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } };
const logger = { getLogger: () => noopLogger };

// 照会結果 (SyobocalProgramLookupResult) を作る
const own = (tid, comment, startAt, channelId = 20) => ({
    match: {
        tid,
        count: 1,
        subTitle: 'サブ',
        comment,
        startAt,
        endAt: startAt + 1800000,
        exactStart: true,
        isRerun: false,
        isFirstEpisode: false,
        isFinalEpisode: false,
        viaKeyStation: false,
        chId: channelId,
        pid: 11,
        revision: 1,
        externalUpdatedAt: 1,
    },
    detail: '放送予定から特定',
});
const none = { match: null, detail: '該当なし' };
const failed = { match: null, detail: '取得失敗', unavailable: true };

// 放送回・話数・録画・照会結果を持つインメモリの世界。SQLite の条件付き更新と同じ条件で書き換える
function createWorld({ series = [], episodes = [], links = [], lookups = {}, backfillState = 'idle', settings = {} }) {
    const world = {
        series: new Map(series.map(s => [s.id, { ...s }])),
        episodes: new Map(episodes.map(e => [e.id, { ...e }])),
        links: new Map(links.map(l => [l.recordedId, { broadcastId: null, ...l }])),
        broadcasts: new Map(),
        nextBroadcastId: 100,
        lookups,
        backfillState,
        settings: JSON.parse(JSON.stringify(settings)),
        journalEntries: new Map(),
        lookupCalls: 0,
    };

    const seriesDB = {
        getSeries: async id => (world.series.has(id) ? { ...world.series.get(id) } : null),
        listEpisodesBySeriesId: async seriesId =>
            [...world.episodes.values()].filter(e => e.seriesId === seriesId).map(e => ({ ...e })),
        listLinksForCommentRepair: async seriesId =>
            [...world.links.values()]
                .filter(l => l.seriesId === seriesId)
                .sort((a, b) => a.recordedId - b.recordedId)
                .map(l => ({ ...l })),
        listSeriesIdsWithLinks: async () =>
            [...new Set([...world.links.values()].map(l => l.seriesId))].sort((a, b) => a - b),
        findLink: async recordedId => (world.links.has(recordedId) ? { ...world.links.get(recordedId) } : null),
        updateLinkBroadcastId: async (recordedId, broadcastId) => {
            world.links.get(recordedId).broadcastId = broadcastId;
        },
        findEpisodeById: async id => (world.episodes.has(id) ? { ...world.episodes.get(id) } : null),
        clearEpisodeCommentIfUnchanged: async (episodeId, expectedComment) => {
            const e = world.episodes.get(episodeId);
            if (e.comment !== expectedComment || e.commentSource === 'manual') return false;
            e.comment = null;
            e.commentSource = null;
            return true;
        },
        restoreEpisodeComment: async (episodeId, value) => {
            const e = world.episodes.get(episodeId);
            if (e.comment !== null || e.commentSource !== null) return false;
            e.comment = value.comment;
            e.commentSource = value.commentSource;
            return true;
        },
        countLinksByBroadcastId: async broadcastId =>
            [...world.links.values()].filter(l => l.broadcastId === broadcastId).length,
    };

    const broadcastDB = {
        findByChannelAndStart: async (channelId, startAt) => {
            const row = [...world.broadcasts.values()].find(b => b.channelId === channelId && b.startAt === startAt);
            return row ? { ...row } : null;
        },
        findById: async id => (world.broadcasts.has(id) ? { ...world.broadcasts.get(id) } : null),
        upsertFromSyobocal: async (draft, now) => {
            const found = [...world.broadcasts.values()].find(
                b => b.channelId === draft.channelId && b.startAt === draft.startAt,
            );
            if (found === undefined) {
                const id = world.nextBroadcastId++;
                const row = {
                    id,
                    seriesId: draft.seriesId,
                    episodeId: draft.episodeId,
                    channelId: draft.channelId,
                    startAt: draft.startAt,
                    endAt: draft.endAt,
                    comment: draft.comment,
                    subTitle: draft.subTitle,
                    airType: draft.airType,
                    manualLock: false,
                    source: 'syobocal',
                    lastSyncedAt: now,
                    confidence: draft.confidence,
                    revision: null,
                    externalUpdatedAt: null,
                    syobocalPid: null,
                    syobocalTid: null,
                    syobocalChId: null,
                    updatedAt: now,
                };
                world.broadcasts.set(id, row);
                return { ...row };
            }
            if (found.manualLock !== true) {
                Object.assign(found, {
                    seriesId: draft.seriesId,
                    episodeId: draft.episodeId,
                    comment: draft.comment,
                    subTitle: draft.subTitle,
                    airType: draft.airType,
                    updatedAt: now,
                });
            }
            return { ...found };
        },
        updateById: async (id, value) => {
            Object.assign(world.broadcasts.get(id), value);
        },
        deleteById: async id => {
            world.broadcasts.delete(id);
        },
    };

    const settingsDB = {
        getAll: async () => JSON.parse(JSON.stringify(world.settings)),
        upsert: async values => {
            for (const [k, v] of Object.entries(values)) world.settings[k] = JSON.parse(JSON.stringify(v));
        },
    };

    const programLookup = {
        lookup: async (channelId, startAt) => {
            world.lookupCalls++;
            const value = world.lookups[`${channelId}:${startAt}`];
            if (typeof value === 'function') return value();
            if (value === 'throw') throw new Error('network down');
            return value ?? none;
        },
    };

    const journal = {
        append: async (runId, entries) => {
            world.journalEntries.set(runId, [...(world.journalEntries.get(runId) ?? []), ...entries]);
        },
        readAll: async runId => [...(world.journalEntries.get(runId) ?? [])],
        remove: async runId => {
            world.journalEntries.delete(runId);
        },
    };

    const backfill = { getStatus: async () => ({ state: world.backfillState }) };

    // 保守ジョブの排他 (SeriesMaintenanceLock と同じ振る舞い)
    let holder = null;
    const maintenanceLock = {
        tryAcquire: owner => (holder !== null ? false : ((holder = owner), true)),
        release: owner => {
            if (holder === owner) holder = null;
        },
        current: () => holder,
    };
    world.deps = [logger, seriesDB, broadcastDB, settingsDB, programLookup, journal, backfill, maintenanceLock];
    return world;
}

// 実行中の処理が終わるまで待つ
async function waitIdle(model) {
    for (let i = 0; i < 400; i++) {
        const status = await model.getStatus();
        if (status.running === false) return status;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('timeout waiting for the repair to finish');
}

// 標準の 1 作品 (話数コメントあり・放送回が引ける録画 1 件)
const basicWorld = (extra = {}) =>
    createWorld({
        series: [{ id: 1, syobocalTid: 100 }],
        episodes: [
            {
                id: 10,
                seriesId: 1,
                seasonNumber: 1,
                episodeNumber: 1,
                comment: '定刻放送',
                commentSource: 'dictionary',
            },
        ],
        links: [{ recordedId: 1, seriesId: 1, episodeId: 10, channelId: 20, startAt: 1000, broadcastId: null }],
        lookups: { '20:1000': own(100, '定刻放送', 1000) },
        ...extra,
    });

test('ドライランは DB を変えず、判定結果と明細だけを返す', async () => {
    const world = basicWorld();
    const model = new SeriesCommentRepairModel(...world.deps);

    const started = await model.start({ dryRun: true });
    assert.equal(started.dryRun.state, 'running');
    const status = await waitIdle(model);

    assert.equal(status.dryRun.state, 'completed');
    assert.equal(status.dryRun.counts.linked, 1);
    assert.equal(status.dryRun.counts.broadcastsCreated, 1);
    assert.equal(status.dryRun.counts.episodesMigrated, 1);
    assert.equal(status.dryRun.items.length, 2);
    assert.equal(status.run, null);
    // 変更は何も無い
    assert.equal(world.episodes.get(10).comment, '定刻放送');
    assert.equal(world.broadcasts.size, 0);
    assert.equal(world.links.get(1).broadcastId, null);
    assert.equal(world.journalEntries.size, 0);
});

test('本実行は放送回を作り、録画を紐付け、話数コメントを移行して、変更履歴を残す', async () => {
    const world = basicWorld();
    const model = new SeriesCommentRepairModel(...world.deps);

    await model.start({});
    const status = await waitIdle(model);
    const run = status.run;

    assert.equal(run.state, 'completed');
    assert.equal(run.resumable, false);
    assert.equal(run.seriesProcessed, 1);
    assert.equal(run.counts.broadcastsCreated, 1);
    assert.equal(run.counts.linked, 1);
    assert.equal(run.counts.episodesMigrated, 1);

    assert.equal(world.episodes.get(10).comment, null);
    assert.equal(world.episodes.get(10).commentSource, null);
    const broadcast = world.broadcasts.get(100);
    assert.equal(broadcast.comment, '定刻放送');
    assert.equal(world.links.get(1).broadcastId, 100);

    const kinds = world.journalEntries.get(run.runId).map(e => `${e.kind}:${e.action ?? ''}`);
    assert.deepEqual(kinds, ['broadcast:created', 'link:', 'episode:']);
});

test('ロールバックは変更前の状態へ戻し、修復で作った放送回を削除する (二度目は拒否)', async () => {
    const world = basicWorld();
    const model = new SeriesCommentRepairModel(...world.deps);
    await model.start({});
    const runId = (await waitIdle(model)).run.runId;

    const result = await model.rollback(runId);

    assert.equal(result.rolledBackAt !== null, true);
    assert.deepEqual(
        {
            restored: result.rollback.restored,
            deletedBroadcasts: result.rollback.deletedBroadcasts,
            conflicts: result.rollback.conflicts,
        },
        { restored: 2, deletedBroadcasts: 1, conflicts: [] },
    );
    assert.equal(world.episodes.get(10).comment, '定刻放送');
    assert.equal(world.episodes.get(10).commentSource, 'dictionary');
    assert.equal(world.links.get(1).broadcastId, null);
    assert.equal(world.broadcasts.size, 0);
    assert.equal(world.journalEntries.has(runId), false);

    await assert.rejects(model.rollback(runId), /CommentRepairAlreadyRolledBack/u);
});

test('ロールバック時、修復後に手で編集された話数コメントは戻さず conflicts に残す', async () => {
    const world = basicWorld();
    const model = new SeriesCommentRepairModel(...world.deps);
    await model.start({});
    const runId = (await waitIdle(model)).run.runId;

    // 修復後にユーザーが話数コメントを書いた
    world.episodes.get(10).comment = '手動で書いた';
    world.episodes.get(10).commentSource = 'manual';

    const result = await model.rollback(runId);

    assert.equal(result.rollback.conflicts.length, 1);
    assert.match(result.rollback.conflicts[0], /話数 10/u);
    assert.equal(world.episodes.get(10).comment, '手動で書いた');
});

test('ロールバックは最新の実行だけ可能で、実行中は拒否する', async () => {
    const world = basicWorld();
    const model = new SeriesCommentRepairModel(...world.deps);
    await model.start({});
    const firstRunId = (await waitIdle(model)).run.runId;

    // 後から別の実行を始めると、古い実行は最新でなくなる (ロールバックできない)
    world.episodes.get(10).comment = '別のコメント';
    world.episodes.get(10).commentSource = 'dictionary';
    world.lookups['20:1000'] = own(100, '別のコメント', 1000);
    await model.start({ restart: true });
    await waitIdle(model);

    await assert.rejects(model.rollback(firstRunId), /OnlyLatestCommentRepairCanBeRolledBack/u);
    await assert.rejects(model.rollback('run-unknown'), /CommentRepairRunIsNotFound/u);
});

test('中断すると完了した作品までを保存し、再開すると続きから処理する', async () => {
    let model;
    let calls = 0;
    const world = createWorld({
        series: [
            { id: 1, syobocalTid: 100 },
            { id: 2, syobocalTid: 200 },
            { id: 3, syobocalTid: 300 },
        ],
        episodes: [
            { id: 101, seriesId: 1, comment: 'C1', commentSource: 'dictionary' },
            { id: 201, seriesId: 2, comment: 'C2', commentSource: 'dictionary' },
            { id: 301, seriesId: 3, comment: 'C3', commentSource: 'dictionary' },
        ],
        links: [
            { recordedId: 1001, seriesId: 1, episodeId: 101, channelId: 20, startAt: 1000, broadcastId: null },
            { recordedId: 2001, seriesId: 2, episodeId: 201, channelId: 20, startAt: 2000, broadcastId: null },
            { recordedId: 2002, seriesId: 2, episodeId: 201, channelId: 20, startAt: 3000, broadcastId: null },
            { recordedId: 3001, seriesId: 3, episodeId: 301, channelId: 20, startAt: 4000, broadcastId: null },
        ],
        lookups: {
            '20:1000': own(100, 'C1', 1000),
            // 作品 2 の 1 件目の照会中に中断を要求する
            '20:2000': () => {
                calls++;
                if (calls === 1) void model.cancel();
                return own(200, 'C2', 2000);
            },
            '20:3000': own(200, 'C2', 3000),
            '20:4000': own(300, 'C3', 4000),
        },
    });
    model = new SeriesCommentRepairModel(...world.deps);

    await model.start({});
    const interrupted = await waitIdle(model);
    assert.equal(interrupted.run.state, 'canceled');
    assert.equal(interrupted.run.resumable, true);
    assert.equal(interrupted.run.lastSeriesId, 1);
    assert.equal(interrupted.resumableRunId, interrupted.run.runId);
    // 作品 1 は適用済み、作品 2 は途中で打ち切ったので触っていない
    assert.equal(world.episodes.get(101).comment, null);
    assert.equal(world.episodes.get(201).comment, 'C2');

    const resumed = await model.start({});
    assert.equal(resumed.run.runId, interrupted.run.runId);
    const finished = await waitIdle(model);
    assert.equal(finished.run.state, 'completed');
    assert.equal(finished.run.resumable, false);
    assert.equal(finished.run.lastSeriesId, 3);
    assert.equal(finished.run.seriesProcessed, 3);
    assert.equal(world.episodes.get(201).comment, null);
    assert.equal(world.episodes.get(301).comment, null);
});

// 作品 2 件。作品 1 の照会中に中断を要求する (作品 1 は完了、作品 2 は未処理のまま残る)
const interruptibleWorld = world_ => {
    let model;
    let calls = 0;
    const cancelOnce = () => {
        calls++;
        if (calls === 1) void model.cancel();
    };
    const world = createWorld({
        series: [
            { id: 1, syobocalTid: 100 },
            { id: 2, syobocalTid: 200 },
        ],
        episodes: [
            { id: 10, seriesId: 1, comment: 'C1', commentSource: 'dictionary' },
            { id: 20, seriesId: 2, comment: 'C2', commentSource: 'dictionary' },
        ],
        links: [
            { recordedId: 1, seriesId: 1, episodeId: 10, channelId: 20, startAt: 1000, broadcastId: null },
            { recordedId: 2, seriesId: 2, episodeId: 20, channelId: 20, startAt: 2000, broadcastId: null },
        ],
        lookups: {
            '20:1000': () => {
                cancelOnce();
                return own(100, 'C1', 1000);
            },
            '20:2000': own(200, 'C2', 2000),
        },
        ...world_,
    });
    model = new SeriesCommentRepairModel(...world.deps);
    return { model, world };
};

test('restart を指定すると中断した実行を破棄し、新しい実行を始める', async () => {
    const { model, world } = interruptibleWorld();
    await model.start({});
    const first = (await waitIdle(model)).run;
    assert.equal(first.state, 'canceled');
    assert.equal(first.resumable, true);

    const restarted = await model.start({ restart: true });
    assert.notEqual(restarted.run.runId, first.runId);
    const done = await waitIdle(model);
    assert.equal(done.run.state, 'completed');
    assert.equal(done.runs.find(r => r.runId === first.runId).resumable, false);
    assert.equal(world.episodes.get(20).comment, null);
});

test('再開できる実行があるのに別の作品を指定すると拒否する。空の作品指定は不正', async () => {
    const { model } = interruptibleWorld();
    await model.start({});
    await waitIdle(model);

    await assert.rejects(model.start({ seriesIds: [1] }), /CommentRepairResumableRunExists/u);
    await assert.rejects(model.start({ seriesIds: [] }), /InvalidRequestBody/u);
    await assert.rejects(model.start({ seriesIds: 'x' }), /InvalidRequestBody/u);
});

test('他の保守ジョブ (自動メタデータ修復など) が保持中は修復を開始しない', async () => {
    const world = basicWorld();
    // 保守ジョブの排他が取れない状態にする
    world.deps[7] = { tryAcquire: () => false, release: () => {}, current: () => 'repair' };
    const model = new SeriesCommentRepairModel(...world.deps);
    await assert.rejects(model.start({}), { message: 'SeriesMaintenanceIsBusy' });
});

test('バックフィル実行中は修復を開始しない', async () => {
    const world = basicWorld({ backfillState: 'running' });
    const model = new SeriesCommentRepairModel(...world.deps);
    await assert.rejects(model.start({}), /SeriesBackfillIsRunning/u);
});

test('照会に失敗した録画は保留にし、同じ話数の旧データを消さない', async () => {
    const world = basicWorld({ lookups: { '20:1000': failed } });
    const model = new SeriesCommentRepairModel(...world.deps);
    await model.start({});
    const status = await waitIdle(model);

    assert.equal(status.run.state, 'completed');
    assert.equal(status.run.counts.pending, 1);
    assert.equal(status.run.counts.episodesDeferred, 1);
    assert.equal(world.episodes.get(10).comment, '定刻放送');
    assert.equal(world.broadcasts.size, 0);
});

test('照会が例外を投げた場合も保留として扱う', async () => {
    const world = basicWorld({ lookups: { '20:1000': 'throw' } });
    const model = new SeriesCommentRepairModel(...world.deps);
    await model.start({});
    const status = await waitIdle(model);

    assert.equal(status.run.counts.pending, 1);
    assert.equal(world.episodes.get(10).comment, '定刻放送');
});

test('起動時に running のまま残った実行は中断扱いにし、再開できるようにする', async () => {
    const world = createWorld({
        settings: {
            seriesCommentRepair: {
                runs: [
                    {
                        runId: 'run-stale',
                        state: 'running',
                        resumable: false,
                        seriesIds: null,
                        startedAt: 1,
                        finishedAt: null,
                        lastSeriesId: 0,
                        seriesTotal: 0,
                        seriesProcessed: 0,
                        counts: {},
                        error: null,
                        rolledBackAt: null,
                        rollback: null,
                    },
                ],
            },
        },
    });
    const model = new SeriesCommentRepairModel(...world.deps);
    const status = await model.getStatus();

    assert.equal(status.run.state, 'canceled');
    assert.equal(status.run.resumable, true);
    assert.equal(status.resumableRunId, 'run-stale');
});

test('実行履歴は 20 件までに保ち、超えた古い実行の変更履歴を捨てる', async () => {
    const old = [];
    for (let i = 0; i < 20; i++) {
        old.push({
            runId: `run-old-${i}`,
            state: 'completed',
            resumable: false,
            seriesIds: null,
            startedAt: i,
            finishedAt: i,
            lastSeriesId: 0,
            seriesTotal: 0,
            seriesProcessed: 0,
            counts: {},
            error: null,
            rolledBackAt: null,
            rollback: null,
        });
    }
    const world = basicWorld({ settings: { seriesCommentRepair: { runs: old } } });
    const model = new SeriesCommentRepairModel(...world.deps);
    world.journalEntries.set('run-old-19', [{ kind: 'link', recordedId: 1, before: null, after: 2 }]);

    await model.start({});
    const status = await waitIdle(model);

    assert.equal(status.runs.length, 20);
    assert.equal(status.runs[0].state, 'completed');
    assert.equal(world.journalEntries.has('run-old-19'), false);
});

test('ロールバック: 修復後に放送回の内容が変わっていれば削除しない (競合)', async () => {
    const world = basicWorld();
    const model = new SeriesCommentRepairModel(...world.deps);
    await model.start({});
    const runId = (await waitIdle(model)).run.runId;

    // 修復後に放送回が更新された (ロールバックは内容を戻さず、削除もしない)
    world.broadcasts.get(100).updatedAt = 999999;

    const result = await model.rollback(runId);

    assert.equal(result.rollback.deletedBroadcasts, 0);
    assert.equal(world.broadcasts.has(100), true);
    assert.equal(result.rollback.conflicts.length, 1);
    assert.match(result.rollback.conflicts[0], /放送回 100: 修復後に更新/u);
});

test('ロールバック: 作成した放送回を別の録画が参照していれば削除しない', async () => {
    const world = basicWorld();
    const model = new SeriesCommentRepairModel(...world.deps);
    await model.start({});
    const runId = (await waitIdle(model)).run.runId;

    // 修復とは無関係の録画がこの放送回を指している
    world.links.set(2, { recordedId: 2, seriesId: 1, episodeId: null, channelId: 20, startAt: 1000, broadcastId: 100 });

    const result = await model.rollback(runId);

    assert.equal(result.rollback.deletedBroadcasts, 0);
    assert.equal(world.broadcasts.has(100), true);
    assert.equal(result.rollback.conflicts.length, 1);
    assert.match(result.rollback.conflicts[0], /まだ録画から参照/u);
});

test('ロールバック: 変更前の放送回の内容へ戻す (既存の放送回を更新していた場合)', async () => {
    const world = basicWorld({
        // 修復前から同じ放送回が存在する (内容だけ古い)
        lookups: { '20:1000': own(100, '定刻放送', 1000) },
    });
    world.broadcasts.set(100, {
        id: 100,
        seriesId: 1,
        episodeId: 10,
        channelId: 20,
        startAt: 1000,
        endAt: null,
        comment: '古いコメント',
        subTitle: '古い',
        airType: 'unknown',
        manualLock: false,
        source: 'syobocal',
        lastSyncedAt: 1,
        confidence: 0.5,
        revision: null,
        externalUpdatedAt: null,
        syobocalPid: null,
        syobocalTid: null,
        syobocalChId: null,
        updatedAt: 1,
    });
    world.nextBroadcastId = 101;
    const model = new SeriesCommentRepairModel(...world.deps);
    await model.start({});
    const runId = (await waitIdle(model)).run.runId;
    assert.equal(world.broadcasts.get(100).comment, '定刻放送');

    const result = await model.rollback(runId);

    assert.equal(result.rollback.deletedBroadcasts, 0);
    assert.equal(world.broadcasts.get(100).comment, '古いコメント');
    assert.equal(world.broadcasts.get(100).updatedAt, 1);
});
