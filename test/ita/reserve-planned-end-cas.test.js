'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { DataSource } = require('typeorm');
const Reserve = require('../../dist/db/entities/Reserve').default;
const ReserveDB = require('../../dist/model/db/ReserveDB').default;

test('planned end CAS preserves reservation updates and only extends within hard end', async t => {
    const source = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [Reserve], synchronize: true });
    await source.initialize();
    t.after(() => source.destroy());
    const db = new ReserveDB({ getConnection: async () => source }, { run: fn => fn() },
        { getLogger: () => ({ system: { error() {} } }) });
    const repo = source.getRepository(Reserve);
    const row = await repo.save({
        updateTime: 123, channelId: 10, channel: 'test', channelType: 'GR',
        startAt: 1000, endAt: 10000, programId: 100, isTimeUndefined: true,
        plannedEndAt: null,
    });
    const get = () => repo.findOneByOrFail({ id: row.id });
    assert.equal(await db.updatePlannedEndAt(row.id, 4000, row), true);
    assert.equal((await get()).plannedEndAt, 4000);
    assert.equal((await get()).updateTime, 123);
    assert.equal(await db.updatePlannedEndAt(row.id, 6000, row), false, 'stale null must not overwrite new plan');

    const snapshot = await get();
    await repo.update(row.id, { plannedEndAt: null });
    assert.equal(await db.updatePlannedEndAt(row.id, 6000, snapshot), false, 'reset null must not match non-null expected');
    const reset = await get();
    assert.equal(await db.updatePlannedEndAt(row.id, 10001, reset), false);
    assert.equal(await db.updatePlannedEndAt(row.id, 1000, reset), false);
    assert.equal(await db.updatePlannedEndAt(row.id, NaN, reset), false);

    for (const changed of [
        { updateTime: 124 }, { endAt: 9000 }, { startAt: 2000 },
        { programId: 101 }, { isSkip: true }, { isOverlap: true }, { isTimeUndefined: false },
    ]) {
        await repo.update(row.id, changed);
        assert.equal(await db.updatePlannedEndAt(row.id, 6000, reset), false, JSON.stringify(changed));
        assert.equal((await get()).plannedEndAt, null);
        await repo.update(row.id, {
            updateTime: 123, endAt: 10000, startAt: 1000, programId: 100,
            isSkip: false, isOverlap: false, isTimeUndefined: true,
        });
    }

    const results = await Promise.all([
        db.updatePlannedEndAt(row.id, 6000, reset),
        db.updatePlannedEndAt(row.id, 7000, reset),
    ]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.ok([6000, 7000].includes((await get()).plannedEndAt));
    const last = await get();
    assert.equal(await db.updatePlannedEndAt(row.id, last.plannedEndAt, last), false);
    assert.equal(await db.updatePlannedEndAt(row.id, 10000, last), true);
    assert.equal((await get()).plannedEndAt, 10000);
});
