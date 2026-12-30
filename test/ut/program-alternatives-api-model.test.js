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
function createModel(rows, { reserves = [], recorded = [], links = new Map(), channels = [] } = {}) {
    const calls = { findSameTime: [] };
    const programs = {
        findId: async id => rows.find(row => row.id === id) ?? null,
        findSameTime: async (startAt, endAt) => {
            calls.findSameTime.push([startAt, endAt]);
            return rows.filter(row => row.startAt === startAt && row.endAt === endAt);
        },
        findByTitleKeyword: async (channelIds, from, to, keyword) =>
            rows.filter(
                row =>
                    channelIds.includes(row.channelId) &&
                    row.startAt >= from &&
                    row.startAt <= to &&
                    (row.halfWidthName ?? row.name).toLowerCase().includes(keyword),
            ),
    };
    const reserveDB = { findProgramIds: async ids => reserves.filter(row => ids.includes(row.programId)) };
    const recordedDB = { findProgramIds: async ids => recorded.filter(row => ids.includes(row.programId)) };
    const schedules = {
        getSchedule: async id => {
            const row = rows.find(item => item.id === id);
            return row === undefined ? null : { ...row };
        },
    };
    const channelDB = {
        findId: async id => channels.find(channel => channel.id === id) ?? null,
        findAll: async () => channels,
    };
    const affiliation = {
        getAffiliation: ({ networkId }) => networkId === 1 ? { id: 'ntv', name: '日テレ系', order: 1 } : null,
    };
    const programSeries = { get: async id => links.get(id) ?? null };
    return { model: new ProgramAlternativesApiModel(programs, reserveDB, recordedDB, schedules, channelDB, affiliation, programSeries), calls };
}

test('同じ番組名・説明・ジャンル・時刻の別局の放送を同時放送の候補にする', async () => {
    const rows = [base(1, 101), base(2, 202)];
    const { model, calls } = createModel(rows);
    const result = await model.get(1, false);
    assert.deepEqual(result.items.map(item => item.channelId), [101, 202]);
    assert.deepEqual(result.items.map(item => item.program.id), [1, 2]);
    assert.deepEqual(result.items.map(item => item.relation), ['simulcast', 'simulcast']);
    assert.deepEqual(calls.findSameTime, [[START, END]]);
});

test('保存済みシリーズと話数が一致する遅れネットを確実として返す', async () => {
    const target = base(1, 101, { name: '作品 第1話', description: '本編' });
    const delayed = base(2, 202, { name: '作品 第1話', description: '別表記', startAt: START + 86_400_000, endAt: END + 86_400_000 });
    const channels = [
        { id: 101, networkId: 1, channelType: 'GR', name: 'キー局' },
        { id: 202, networkId: 1, channelType: 'GR', name: '系列局' },
    ];
    const links = new Map([[1, { seriesId: 9, episodeId: 4 }], [2, { seriesId: 9, episodeId: 4 }]]);
    const { model } = createModel([target, delayed], { channels, links });
    const result = await model.get(1, false);
    assert.deepEqual(result.items.map(item => [item.program.id, item.relation, item.certainty, item.evidence]), [
        [1, 'simulcast', null, null],
        [2, 'delayed', 'certain', '話数が一致'],
    ]);
});

test('番組名・説明・長さだけで一致する遅れネットは候補として返す', async () => {
    const target = base(1, 101, { name: '作品 第1話', description: '本編' });
    const delayed = base(2, 202, { name: '作品 第1話', description: '本編', startAt: START + 86_400_000, endAt: END + 86_400_000 });
    const channels = [
        { id: 101, networkId: 1, channelType: 'GR', name: 'キー局' },
        { id: 202, networkId: 1, channelType: 'GR', name: '系列局' },
    ];
    const { model } = createModel([target, delayed], { channels });
    const result = await model.get(1, false);
    assert.deepEqual(result.items.map(item => [item.program.id, item.certainty, item.evidence]), [
        [1, null, null],
        [2, 'candidate', '番組名と説明が一致'],
    ]);
});

test('説明が空の場合は番組名と長さだけを候補にする', async () => {
    const target = base(1, 101, { name: '作品 第1話', description: null });
    const delayed = base(2, 202, { name: '作品 第1話', description: null, startAt: START + 86_400_000, endAt: END + 86_400_000 });
    const channels = [
        { id: 101, networkId: 1, channelType: 'GR', name: 'キー局' },
        { id: 202, networkId: 1, channelType: 'GR', name: '系列局' },
    ];
    const { model } = createModel([target, delayed], { channels });
    const result = await model.get(1, false);
    assert.deepEqual(result.items.map(item => [item.program.id, item.certainty, item.evidence]), [
        [1, null, null],
        [2, 'candidate', '番組名と長さが一致'],
    ]);
});

test('遅れネット候補は放送時間の長さが違えば返さない', async () => {
    const target = base(1, 101, { name: '作品 第1話', description: '本編' });
    const delayed = base(2, 202, { name: '作品 第1話', startAt: START + 86_400_000, endAt: END + 86_400_000 + 60_000 });
    const channels = [
        { id: 101, networkId: 1, channelType: 'GR', name: 'キー局' },
        { id: 202, networkId: 1, channelType: 'GR', name: '系列局' },
    ];
    const { model } = createModel([target, delayed], { channels });
    assert.deepEqual((await model.get(1, false)).items, []);
});

test('説明が違う番組は候補にしない', async () => {
    const rows = [base(1, 101), base(2, 202, { description: '第2話の説明' })];
    const { model } = createModel(rows);
    assert.deepEqual((await model.get(1, false)).items, []);
});

test('開始・終了時刻が違い説明も異なる番組は候補にしない', async () => {
    const rows = [base(1, 101), base(2, 202, { description: '別番組', startAt: START + 60_000, endAt: END + 60_000 })];
    const { model, calls } = createModel(rows);
    assert.deepEqual((await model.get(1, false)).items, []);
    // 時刻違いは同時放送にならず、説明も違うため遅れネット候補にもならない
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
    // 局ごとに書き方が違う詳細・ジャンル・字幕などの記号は見ない (全国のトル数合算と揃える)
    assert.equal(rankingBroadcastKey(base(2, 202, { genre1: 1, extended: '局ごとの告知' })), same);
    assert.equal(rankingBroadcastKey(base(2, 202, { name: `${base(1, 101).name}[字][二][デ]` })), same);
    assert.notEqual(rankingBroadcastKey(base(1, 101, { description: null })), same);
});

test('判定キー: 全角半角と連続する空白の差は一致とみなす', () => {
    const a = rankingBroadcastKey(base(1, 101, { name: 'ＡＢＣ  ニュース' }));
    const b = rankingBroadcastKey(base(2, 202, { name: 'ABC ニュース' }));
    assert.equal(a, b);
});
