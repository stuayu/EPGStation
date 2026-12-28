'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
require('reflect-metadata');
const ProgramAlternativesApiModel = require('../../dist/model/api/schedule/ProgramAlternativesApiModel').default;
const { rankingBroadcastKey } = require('../../dist/model/api/toru/RankingBroadcastKey');

const START = 1_700_000_000_000;
const END = START + 1_800_000;
const base = (id, channelId, overrides = {}) => ({
    id,
    channelId,
    startAt: START,
    endAt: END,
    name: '同じ番組',
    description: '第1話の説明',
    extended: null,
    genre1: 7,
    ...overrides,
});

/**
 * 判定に使う依存を差し替えて作る。findSameTime は渡された行をそのまま返す
 * (時刻での絞り込みは DB の役目。ここでは判定ロジックだけを見る)
 */
function createModel(rows, { reserves = [], recorded = [] } = {}) {
    const calls = { findSameTime: [] };
    const programs = {
        findId: async id => rows.find(row => row.id === id) ?? null,
        findSameTime: async (startAt, endAt) => {
            calls.findSameTime.push([startAt, endAt]);
            return rows.filter(row => row.startAt === startAt && row.endAt === endAt);
        },
    };
    const reserveDB = { findProgramIds: async ids => reserves.filter(row => ids.includes(row.programId)) };
    const recordedDB = { findProgramIds: async ids => recorded.filter(row => ids.includes(row.programId)) };
    const schedules = {
        getSchedule: async id => {
            const row = rows.find(item => item.id === id);
            return row === undefined ? null : { ...row };
        },
    };
    return { model: new ProgramAlternativesApiModel(programs, reserveDB, recordedDB, schedules), calls };
}

test('同じ番組名・説明・ジャンル・時刻の別局の放送を同時放送の候補にする', async () => {
    const rows = [base(1, 101), base(2, 202)];
    const { model, calls } = createModel(rows);
    const result = await model.get(1, false);
    assert.deepEqual(result.items.map(item => item.channelId), [101, 202]);
    assert.deepEqual(result.items.map(item => item.program.id), [1, 2]);
    assert.deepEqual(calls.findSameTime, [[START, END]]);
});

test('説明が違う番組は候補にしない', async () => {
    const rows = [base(1, 101), base(2, 202, { description: '第2話の説明' })];
    const { model } = createModel(rows);
    assert.deepEqual((await model.get(1, false)).items, []);
});

test('開始・終了時刻が違う番組は候補にしない', async () => {
    const rows = [base(1, 101), base(2, 202, { startAt: START + 60_000, endAt: END + 60_000 })];
    const { model, calls } = createModel(rows);
    assert.deepEqual((await model.get(1, false)).items, []);
    // 時刻が違う行は DB の絞り込みで外れる。ここでは同じ時刻の行だけが判定に入ることを確かめる
    assert.deepEqual(calls.findSameTime, [[START, END]]);
});

test('説明と詳細が両方とも空の番組は、同じ名前でも候補にしない', async () => {
    const rows = [base(1, 101, { description: null }), base(2, 202, { description: null })];
    const { model } = createModel(rows);
    assert.deepEqual((await model.get(1, false)).items, []);
});

test('詳細だけがある番組は、説明が空でも判定に使う', async () => {
    const rows = [
        base(1, 101, { description: null, extended: '詳細' }),
        base(2, 202, { description: null, extended: '詳細' }),
    ];
    const { model } = createModel(rows);
    assert.equal((await model.get(1, false)).items.length, 2);
});

test('同じ局だけで重なる番組は、局が 2 つそろうまで候補にしない', async () => {
    const rows = [base(1, 101), base(2, 101)];
    const { model } = createModel(rows);
    assert.deepEqual((await model.get(1, false)).items, []);
});

test('番組表に無い番組 (録画済みなど) は空を返す', async () => {
    const { model, calls } = createModel([base(2, 202)]);
    assert.deepEqual(await model.get(99, false), { items: [] });
    assert.deepEqual(calls.findSameTime, []);
});

test('候補ごとに予約状態を付ける', async () => {
    const rows = [base(1, 101), base(2, 202)];
    const { model } = createModel(rows, {
        reserves: [{ id: 8, programId: 2, ruleId: null, isConflict: false, isSkip: false, isOverlap: false }],
    });
    const result = await model.get(1, false);
    assert.deepEqual(
        result.items.map(item => [item.channelId, item.reservation.status, item.reservation.reserveIds]),
        [
            [101, 'unreserved', []],
            [202, 'manual', [8]],
        ],
    );
});

test('判定キー: 番組名・説明・時刻・ジャンルが同じなら一致、どれかが違えば不一致', () => {
    const same = rankingBroadcastKey(base(1, 101));
    assert.equal(rankingBroadcastKey(base(2, 202)), same);
    assert.notEqual(rankingBroadcastKey(base(2, 202, { description: '別' })), same);
    assert.notEqual(rankingBroadcastKey(base(2, 202, { endAt: END + 1 })), same);
    assert.notEqual(rankingBroadcastKey(base(2, 202, { genre1: 1 })), same);
    assert.notEqual(rankingBroadcastKey(base(1, 101, { description: null })), same);
});

test('判定キー: 全角半角と連続する空白の差は一致とみなす', () => {
    const a = rankingBroadcastKey(base(1, 101, { name: 'ＡＢＣ  ニュース' }));
    const b = rankingBroadcastKey(base(2, 202, { name: 'ABC ニュース' }));
    assert.equal(a, b);
});
