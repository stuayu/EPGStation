'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const SeriesBroadcastDB = require('../../dist/model/db/SeriesBroadcastDB').default;

// SeriesBroadcastDB が使う TypeORM の最小限のフェイク (findOne / create / save / update / find と QueryRunner)
function fakeOperator() {
    const rows = [];
    let nextId = 1;
    const matches = (row, where) => Object.entries(where).every(([key, value]) => row[key] === value);
    const repo = {
        findOne: async ({ where }) => rows.find(row => matches(row, where)) ?? null,
        create: value => ({ ...value }),
        save: async value => {
            if (repo.failNextSave === true) {
                repo.failNextSave = false;
                throw new Error('UNIQUE constraint failed');
            }
            const saved = { ...value, id: nextId++ };
            rows.push(saved);
            return saved;
        },
        update: async (where, patch) => {
            for (const row of rows) if (matches(row, where)) Object.assign(row, patch);
        },
        createQueryBuilder: () => {
            let patch, params;
            const builder = {
                update: () => builder,
                set: value => { patch = value; return builder; },
                where: (_sql, value) => { params = value; return builder; },
                andWhere: () => builder,
                execute: async () => {
                    const row = rows.find(item => item.id === params.id && item.seriesId === params.seriesId && item.manualLock === false);
                    if (row) Object.assign(row, patch);
                    return { affected: row ? 1 : 0 };
                },
            };
            return builder;
        },
        find: async () => rows.map(row => ({ ...row })),
    };
    const queryRunner = {
        startTransaction: async () => {},
        commitTransaction: async () => {},
        rollbackTransaction: async () => {},
        release: async () => {},
        manager: {
            createQueryBuilder: () => ({
                delete: () => ({
                    from: () => ({
                        execute: async () => {
                            rows.length = 0;
                        },
                    }),
                }),
            }),
            insert: async (_entity, item) => {
                rows.push({ ...item });
            },
        },
    };
    const connection = {
        getRepository: () => repo,
        createQueryRunner: () => queryRunner,
    };

    return { op: { getConnection: async () => connection }, rows, repo };
}

function draft(overrides = {}) {
    return {
        seriesId: 1,
        episodeId: 2,
        channelId: 20,
        startAt: 1000,
        endAt: 2000,
        syobocalPid: 777,
        syobocalTid: 100,
        syobocalChId: 19,
        subTitle: 'サブタイトル',
        comment: '定刻放送',
        airType: 'first',
        revision: 1,
        externalUpdatedAt: 5000,
        confidence: 0.98,
        ...overrides,
    };
}

test('upsertFromSyobocal creates a broadcast once and updates the same row afterwards', async () => {
    const { op, rows } = fakeOperator();
    const db = new SeriesBroadcastDB(op);

    const created = await db.upsertFromSyobocal(draft(), 10);
    assert.equal(rows.length, 1);
    assert.equal(created.manualLock, false);
    assert.equal(created.source, 'syobocal');
    assert.equal(created.createdAt, 10);

    const updated = await db.upsertFromSyobocal(draft({ comment: '30分繰り下げ' }), 20);
    assert.equal(rows.length, 1);
    assert.equal(updated.id, created.id);
    assert.equal(updated.comment, '30分繰り下げ');
    assert.equal(updated.seriesId, 1);
    assert.equal(updated.lastSyncedAt, 20);
    await assert.rejects(() => db.upsertFromSyobocal(draft({ seriesId: 3 }), 30), /SeriesBroadcastOwnershipConflict/);
    await assert.rejects(() => db.upsertFromSyobocal(draft({ episodeId: 3 }), 30), /SeriesBroadcastOwnershipConflict/);
});

test('upsertFromSyobocal keeps the content of a manually locked broadcast and only refreshes the sync time', async () => {
    const { op, rows } = fakeOperator();
    const db = new SeriesBroadcastDB(op);
    const created = await db.upsertFromSyobocal(draft(), 10);
    rows[0].manualLock = true;
    rows[0].manualComment = '手動のメモ';

    const result = await db.upsertFromSyobocal(draft({ comment: '放送予定の変更' }), 30);
    assert.equal(result.id, created.id);
    assert.equal(rows[0].comment, '定刻放送');
    assert.equal(rows[0].manualComment, '手動のメモ');
    assert.equal(rows[0].lastSyncedAt, 30);
});

test('upsertFromSyobocal reuses the row another request just created when the insert loses the race', async () => {
    const { op, rows, repo } = fakeOperator();
    const db = new SeriesBroadcastDB(op);
    // 別の録画が同じ放送回を先に作った状態を再現する
    rows.push({ id: 7, channelId: 20, startAt: 1000, manualLock: false, comment: null, seriesId: 1, episodeId: 2 });
    repo.failNextSave = true;

    const result = await db.upsertFromSyobocal(draft(), 40);
    assert.equal(result.id, 7);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].comment, '定刻放送');
});

test('upsertFromSyobocal rethrows when the insert fails and no row exists', async () => {
    const { op, repo } = fakeOperator();
    const db = new SeriesBroadcastDB(op);
    repo.failNextSave = true;

    await assert.rejects(() => db.upsertFromSyobocal(draft(), 50), /UNIQUE constraint failed/);
});

test('findById / findAll / restore read and replace the broadcast rows', async () => {
    const { op, rows } = fakeOperator();
    const db = new SeriesBroadcastDB(op);
    const created = await db.upsertFromSyobocal(draft(), 10);

    assert.equal((await db.findById(created.id)).comment, '定刻放送');
    assert.equal(await db.findById(999), null);
    assert.equal((await db.findAll()).length, 1);

    await db.restore([]);
    assert.deepEqual(rows, []);
    await db.restore([{ id: 9, channelId: 30, startAt: 2000, seriesId: 1 }]);
    assert.equal((await db.findAll())[0].id, 9);
});
