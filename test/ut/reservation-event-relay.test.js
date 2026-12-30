'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const ReservationManageModel = require('../../dist/model/operator/reservation/ReservationManageModel').default;
const Reserve = require('../../dist/db/entities/Reserve').default;

const noopLogger = {
    getLogger: () => ({
        system: { info: () => {}, debug: () => {}, warn: () => {}, error: () => {}, fatal: () => {} },
    }),
};

/**
 * イベントリレー予約の並行処理を動かす最小構成を作る
 * @return { model, reserves, getUnlockCount }
 */
const createModel = () => {
    const reserves = [];
    let unlockCount = 0;
    let nextExecution = Promise.resolve();
    const reserveDB = {
        findProgramId: async programId => reserves.filter(reserve => reserve.programId === programId),
        findTimeRanges: async () => [],
        insertOnce: async reserve => {
            reserves.push(reserve);

            return reserves.length;
        },
    };
    const executeManagementModel = {
        getExecution: async () => {
            let unlock;
            const previous = nextExecution;
            nextExecution = new Promise(resolve => {
                unlock = resolve;
            });
            await previous;

            return { unlock };
        },
        unLockExecution: execution => {
            unlockCount++;
            execution.unlock();
        },
    };
    const model = new ReservationManageModel(
        noopLogger,
        { getConfig: () => ({}) },
        executeManagementModel,
        {},
        reserveDB,
        {},
        {},
        {},
        { emitUpdated: () => {} },
    );

    model.createEventRelayReserve = async programId => {
        const reserve = new Reserve();
        reserve.programId = programId;
        reserve.channelId = Math.floor(programId / 100000);
        reserve.startAt = Date.now();
        reserve.endAt = Date.now() + 3600000;

        return reserve;
    };
    model.checkSingleReserveConflict = async () => {};

    return { model, reserves, getUnlockCount: () => unlockCount };
};

test('同じ番組への並行イベントリレー予約は 1 件だけ作成し、後発は null を返す', async () => {
    const { model, reserves, getUnlockCount } = createModel();
    const parentReserve = new Reserve();
    parentReserve.programId = 99;
    parentReserve.id = 1;
    parentReserve.startAt = Date.now() - 3600000;
    parentReserve.endAt = Date.now() + 60000;

    const results = await Promise.all([
        model.addEventRelay(100, parentReserve),
        model.addEventRelay(100, parentReserve),
    ]);

    assert.equal(reserves.length, 1);
    assert.equal(results.filter(result => result !== null).length, 1);
    assert.deepEqual(results.filter(result => result === null), [null]);
    assert.equal(getUnlockCount(), 2);
});

test('イベントリレー予約の生成失敗時も実行権を解放する', async () => {
    const { model, getUnlockCount } = createModel();
    model.createEventRelayReserve = async () => {
        throw new Error('CreateReserveError');
    };
    const parentReserve = new Reserve();
    parentReserve.programId = 99;

    await assert.rejects(model.addEventRelay(100, parentReserve), /CreateReserveError/);
    assert.equal(getUnlockCount(), 1);
});

test('イベントリレー先にも個別マージンを継承する (0 秒の明示指定を含む)', async () => {
    const { model } = createModel();
    delete model.createEventRelayReserve;
    model.programDB = { findId: async id => ({ id, startAt: 1000, endAt: 2000, duration: 1000 }) };
    const parent = new Reserve();
    parent.startMarginSec = 0;
    parent.endMarginSec = 12;
    const relay = await model.createEventRelayReserve(100, parent);
    assert.equal(relay.startMarginSec, 0);
    assert.equal(relay.endMarginSec, 12);
    assert.equal(relay.isEventRelay, true);
    assert.equal(relay.programId, 100);

    parent.startMarginSec = null;
    parent.endMarginSec = null;
    const inherited = await model.createEventRelayReserve(200, parent);
    assert.equal(inherited.startMarginSec, null);
    assert.equal(inherited.endMarginSec, null);
});

test('リレー予約を追加する直前に翌日の番組への置き換わりを拒否する', async () => {
    const { model, reserves, getUnlockCount } = createModel();
    const parentReserve = new Reserve();
    parentReserve.programId = 99;
    parentReserve.id = 1;
    parentReserve.startAt = Date.now() - 3600000;
    parentReserve.endAt = Date.now() + 60000;
    const create = model.createEventRelayReserve;
    model.createEventRelayReserve = async programId => {
        const reserve = await create(programId);
        reserve.startAt += 86400000;
        reserve.endAt += 86400000;
        return reserve;
    };
    assert.equal(await model.addEventRelay(100, parentReserve), null);
    assert.equal(reserves.length, 0);
    assert.equal(getUnlockCount(), 1);
});

test('多段リレーの祖先がDBから削除された後も循環予約を拒否する', async () => {
    const { model, reserves } = createModel();
    const root = new Reserve();
    root.id = 99;
    root.programId = 99;
    root.startAt = Date.now() - 3600000;
    root.endAt = Date.now() + 60000;
    assert.equal(await model.addEventRelay(100, root), 1);
    assert.equal(reserves[0].relayAncestorProgramIds, '[99]');
    assert.equal(await model.addEventRelay(101, reserves[0]), 2);
    const latest = JSON.parse(JSON.stringify(reserves[1]));
    assert.equal(latest.relayAncestorProgramIds, '[99,100]');
    reserves.splice(0, 1); // リレー元が終了して予約が消えた場合
    assert.equal(await model.addEventRelay(99, latest), null);
    assert.equal(await model.addEventRelay(100, latest), null);
    assert.equal(await model.addEventRelay(101, latest), null);
    assert.equal(reserves.length, 1);
});
