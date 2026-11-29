'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const SeriesRepairManageModel = require('../../dist/model/operator/series/SeriesRepairManageModel').default;
const SeriesMaintenanceLock = require('../../dist/model/operator/series/SeriesMaintenanceLock').default;

const noopLogger = { system: { info() {}, warn() {}, error() {} } };
const logger = { getLogger: () => noopLogger };
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const waitUntil = async predicate => {
    for (let i = 0; i < 800; i++) {
        if ((await predicate()) === true) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('timeout waiting for condition');
};

/**
 * 録画・修復状態・補完結果・設定を持つ一式のスタブ。
 * recordedDB.findForSeriesRepair は「不完全 (incomplete) かつ再試行期限内でない」録画だけを返す。
 * 補完が揃った録画は incomplete から外れる (実 DB の条件と同じ振る舞い)
 */
function makeWorld({ rows = [], outcomes = {}, settings = {}, recordingCount = 0, lock = new SeriesMaintenanceLock(), onRepair = null } = {}) {
    const incomplete = new Set(rows.map(r => r.id));
    const states = new Map();
    const repairCalls = [];
    const findCalls = [];
    const upserts = [];
    let now = 1_700_000_000_000;
    const clock = { now: () => now };
    const config = {
        getConfig: () => ({ featureFlags: {}, seriesRepair: { chunkSize: 2, chunkIntervalMs: 1, intervalMs: 3600000, ...settings } }),
    };
    const recordedDB = {
        findForSeriesRepair: async (afterId, limit, filter) => {
            findCalls.push({ afterId, limit, filter });
            return rows
                .filter(r => r.id > afterId && incomplete.has(r.id))
                .filter(r => {
                    const s = states.get(r.id);
                    if (!s) return true;
                    if (s.state === 'excluded') return false;
                    if (filter.ignoreBackoff === true) return true;
                    if ((s.state === 'transient-failed' || s.state === 'no-data') && s.nextAttemptAt > filter.now) return false;
                    return true;
                })
                .sort((a, b) => a.id - b.id)
                .slice(0, limit);
        },
        countForSeriesRepair: async (afterId, filter) =>
            rows.filter(r => r.id > afterId && incomplete.has(r.id)).length,
    };
    const stateDB = {
        findByRecordedId: async id => (states.has(id) ? { ...states.get(id) } : null),
        save: async (id, patch, at) => {
            states.set(id, { recordedId: id, ...patch, updatedAt: at });
        },
        resetRunning: async () => {
            let n = 0;
            for (const s of states.values()) {
                if (s.state === 'running') {
                    s.state = 'pending';
                    n++;
                }
            }
            return n;
        },
        countByState: async () => {
            const result = { pending: 0, running: 0, succeeded: 0, 'transient-failed': 0, 'no-data': 0, 'manual-locked': 0, excluded: 0 };
            for (const s of states.values()) result[s.state]++;
            return result;
        },
    };
    const repairer = {
        repair: async id => {
            repairCalls.push(id);
            if (onRepair) await onRepair(id);
            const outcome = outcomes[id] ?? { state: 'succeeded', reason: null };
            if (outcome.state === 'succeeded' || outcome.state === 'excluded' || outcome.state === 'manual-locked') {
                incomplete.delete(id);
            }
            return outcome;
        },
    };
    const recording = { getPowerCounts: () => ({ recordingCount, recordingPreparationCount: 0 }) };
    const settingsDB = {
        getAll: async () => ({}),
        upsert: async values => {
            upserts.push(values);
        },
    };

    const model = new SeriesRepairManageModel(logger, config, recordedDB, stateDB, repairer, lock, recording, settingsDB);
    return {
        model,
        lock,
        states,
        repairCalls,
        findCalls,
        upserts,
        incomplete,
        advance: ms => {
            now += ms;
        },
        clock,
    };
}

const rowsOf = ids => ids.map(id => ({ id, name: `作品 #${id}`, channelId: 10, startAt: id * 1000 }));

test('不完全な録画だけを候補にし、通常の定期実行では再試行期限内の録画を含めない', async () => {
    const world = makeWorld({ rows: rowsOf([1, 2, 3]) });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');

    assert.deepEqual(world.repairCalls, [1, 2, 3]);
    assert.ok(world.findCalls.every(call => call.filter.ignoreBackoff === false), '定期実行は再試行期限を守る');
    assert.equal(world.findCalls[0].filter.seriesIds, undefined);
});

test('補完結果を修復状態へ保存する (成功は 0 回、判定不能は 14 日後、一時失敗は 1 時間後)', async () => {
    const world = makeWorld({
        rows: rowsOf([1, 2, 3]),
        outcomes: {
            1: { state: 'succeeded', reason: null },
            2: { state: 'no-data', reason: 'source-no-data' },
            3: { state: 'transient-failed', reason: 'network' },
        },
    });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');

    const now = Date.now();
    const ok = world.states.get(1);
    assert.equal(ok.state, 'succeeded');
    assert.equal(ok.attemptCount, 0);
    assert.equal(ok.nextAttemptAt, null);

    const noData = world.states.get(2);
    assert.equal(noData.state, 'no-data');
    assert.equal(noData.reason, 'source-no-data');
    assert.equal(noData.attemptCount, 1);
    assert.ok(Math.abs(noData.nextAttemptAt - (now + 14 * DAY)) < 60 * 1000, '判定不能は既定 14 日後に再確認');

    const transient = world.states.get(3);
    assert.equal(transient.state, 'transient-failed');
    assert.equal(transient.reason, 'network');
    assert.ok(Math.abs(transient.nextAttemptAt - (now + HOUR)) < 60 * 1000, '一時失敗は 1 時間後');

    const status = await world.model.getStatus();
    assert.equal(status.succeeded, 1);
    assert.equal(status.noData, 1);
    assert.equal(status.transientFailed, 1);
    assert.equal(status.stateCounts.succeeded, 1);
});

test('一時失敗が上限 (5 回) を超えたら、無限に即時再試行せず判定不能の再確認期限へ移す', async () => {
    const world = makeWorld({
        rows: rowsOf([1]),
        outcomes: { 1: { state: 'transient-failed', reason: 'timeout' } },
    });
    // 再試行期限を無視して 6 回連続で失敗させる (期限内の再試行は実 DB の条件が止める)
    for (let i = 0; i < 6; i++) {
        world.states.set(1, { ...(world.states.get(1) ?? {}), recordedId: 1, state: 'transient-failed', nextAttemptAt: 0, attemptCount: i });
        await world.model.start({ scope: 'recorded', recordedIds: [1] });
        await waitUntil(async () => (await world.model.getStatus()).state !== 'running');
    }
    const last = world.states.get(1);
    assert.equal(last.state, 'no-data');
    assert.equal(last.reason, 'retry-exhausted');
    assert.ok(last.nextAttemptAt - Date.now() > 13 * DAY, '次の再確認は 2 週間程度後');
});

test('同じ状態で 2 回流しても結果は変わらない (冪等)', async () => {
    const world = makeWorld({
        rows: rowsOf([1, 2]),
        outcomes: { 2: { state: 'no-data', reason: 'source-no-data' } },
    });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    const first = JSON.stringify([...world.states.values()].map(s => [s.recordedId, s.state, s.reason, s.attemptCount]));

    // 次回の定期実行: 完了済みは候補に出ず、判定不能は期限内なので再試行しない
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    const second = JSON.stringify([...world.states.values()].map(s => [s.recordedId, s.state, s.reason, s.attemptCount]));

    assert.equal(second, first);
    assert.equal(world.repairCalls.length, 2, '2 回目は 1 件も補完を試みない');
});

test('保守ジョブ (バックフィル等) が保持中は開始を拒否し、録画を書き換えない', async () => {
    const lock = new SeriesMaintenanceLock();
    const world = makeWorld({ rows: rowsOf([1]), lock });
    assert.equal(lock.tryAcquire('backfill'), true);

    await assert.rejects(world.model.start({ scope: 'all' }), { message: 'SeriesMaintenanceIsBusy' });
    assert.equal(world.repairCalls.length, 0);
    assert.equal(lock.current(), 'backfill', '他のジョブの保持を解放しない');
});

test('開始が 2 回同時に呼ばれても補完は 1 回だけ走る (二重起動の防止)', async () => {
    const world = makeWorld({ rows: rowsOf([1, 2, 3]) });
    const [a, b] = await Promise.all([
        world.model.start({ scope: 'all' }),
        world.model.start({ scope: 'all' }),
    ]);
    assert.equal(a.state, 'running');
    assert.equal(b.state, 'running');
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');

    assert.deepEqual(world.repairCalls, [1, 2, 3], '1 本だけが各録画を 1 回ずつ処理する');
    assert.equal(world.lock.current(), null, '終わったら排他を解放する');
});

test('実行中のキャンセルは処理中の 1 件で止まり、状態は保存済み。次回は続きから処理する', async () => {
    let world;
    world = makeWorld({
        rows: rowsOf([1, 2, 3, 4]),
        onRepair: async id => {
            if (id === 2) await world.model.cancel();
        },
    });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state !== 'running');

    let status = await world.model.getStatus();
    assert.equal(status.state, 'canceled');
    assert.deepEqual(world.repairCalls, [1, 2], 'キャンセル後は次の録画へ進まない');
    assert.equal(world.lock.current(), null);

    // 続きから: 完了済みの 1, 2 は候補から外れ、3 と 4 だけが処理される
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');
    assert.deepEqual(world.repairCalls, [1, 2, 3, 4]);
});

test('キャンセルは実行中でなければ何もしない', async () => {
    const world = makeWorld({ rows: rowsOf([1]) });
    await world.model.cancel();
    assert.equal((await world.model.getStatus()).state, 'idle');
});

test('1 回の上限件数に達したら止まり、limitReached を立てる (残りは次回の定期実行)', async () => {
    const world = makeWorld({ rows: rowsOf([1, 2, 3, 4, 5]), settings: { maxItemsPerRun: 2 } });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');

    const status = await world.model.getStatus();
    assert.equal(status.processed, 2);
    assert.equal(status.limitReached, true);
    assert.deepEqual(world.repairCalls, [1, 2]);
});

test('録画中は負荷を抑えるため待ちを延ばし、件数に数える (録画は止めない)', async () => {
    const world = makeWorld({ rows: rowsOf([1, 2]), recordingCount: 1, settings: { chunkSize: 1 } });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');

    const status = await world.model.getStatus();
    assert.ok(status.throttled >= 1);
    assert.equal(status.processed, 2);
});

test('録画単位の指定は再試行期限を無視して、指定した録画だけを処理する', async () => {
    const world = makeWorld({ rows: rowsOf([1, 2, 3]) });
    await world.model.start({ scope: 'recorded', recordedIds: [3, 1, 3] });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');

    assert.deepEqual(world.repairCalls, [3, 1], '重複を除き、指定された録画だけ');
    assert.equal(world.findCalls.length, 0, '録画単位の指定は候補の検索を使わない');
});

test('シリーズ指定は seriesIds を候補の絞り込みに渡し、再試行期限を無視する', async () => {
    const world = makeWorld({ rows: rowsOf([1, 2]) });
    await world.model.start({ scope: 'series', seriesIds: [7] });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');

    assert.deepEqual(world.findCalls[0].filter.seriesIds, [7]);
    assert.equal(world.findCalls[0].filter.ignoreBackoff, true);
});

test('範囲の指定が不正なら InvalidRequestBody で拒否し、排他は取らない', async () => {
    const world = makeWorld({ rows: rowsOf([1]) });
    await assert.rejects(world.model.start({ scope: 'series' }), { message: 'InvalidRequestBody' });
    await assert.rejects(world.model.start({ scope: 'recorded', recordedIds: [] }), { message: 'InvalidRequestBody' });
    await assert.rejects(world.model.start({ scope: 'bogus' }), { message: 'InvalidRequestBody' });
    assert.equal(world.lock.current(), null);
});

test('補完の進行で通常バックフィルの永続カーソル (seriesBackfill) を書かない', async () => {
    const world = makeWorld({ rows: rowsOf([1, 2]) });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');

    const keys = world.upserts.flatMap(values => Object.keys(values));
    assert.ok(keys.every(key => key === 'seriesRepair'), `書いたのは修復の要約だけ: ${keys.join(',')}`);
    const summary = world.upserts[world.upserts.length - 1].seriesRepair;
    assert.equal(summary.lastState, 'completed');
    assert.equal(summary.processed, 2);
});

test('補完処理が例外で落ちた録画は transient-failed (error) として記録し、残りは続ける', async () => {
    const world = makeWorld({ rows: rowsOf([1, 2]), onRepair: async id => {
        if (id === 1) throw new Error('db is locked');
    } });
    await world.model.start({ scope: 'all' });
    await waitUntil(async () => (await world.model.getStatus()).state === 'completed');

    assert.equal(world.states.get(1).state, 'transient-failed');
    assert.equal(world.states.get(1).reason, 'error');
    assert.equal(world.states.get(2).state, 'succeeded');
});

test('定期実行は既定で有効、enable: false なら予約しない', () => {
    const enabled = makeWorld({ rows: rowsOf([1]) });
    enabled.model.schedule();
    return enabled.model.getStatus().then(status => {
        assert.ok(status.nextRunAt !== null, '初回の実行を予約する');
        assert.ok(status.nextRunAt - Date.now() > 9 * 60 * 1000 && status.nextRunAt - Date.now() <= 10 * 60 * 1000);
    });
});

test('enable: false のときは定期実行を予約しない (手動の開始は残る)', async () => {
    const disabled = makeWorld({ rows: rowsOf([1]), settings: { enable: false } });
    disabled.model.schedule();
    const status = await disabled.model.getStatus();
    assert.equal(status.nextRunAt, null);
    await disabled.model.start({ scope: 'all' });
    await waitUntil(async () => (await disabled.model.getStatus()).state === 'completed');
    assert.deepEqual(disabled.repairCalls, [1]);
});
