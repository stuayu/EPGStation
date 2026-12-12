'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
require('reflect-metadata');

const EdcbTakeoverModel = require('../../dist/model/api/edcb/EdcbTakeoverModel').default;

const stub = impl => {
    const fn = async (...args) => {
        fn.calls.push(args);
        return impl ? impl(...args) : undefined;
    };
    fn.calls = [];
    return fn;
};

const create = (overrides = {}) => {
    const logs = { info: [], error: [] };
    const deps = {
        edcbApi: { takeoverImport: stub(overrides.takeoverImport ?? (async ids => ({ results: ids.map(id => ({ reserveId: id, imported: true, addedReserveId: 900 + id })) }))) },
        control: {
            getReserves: stub(overrides.getReserves ?? (async () => ({ reserves: [{ reserveId: 5 }] }))),
            chgReserve: stub(overrides.chgReserve),
            addReserve: stub(overrides.addReserve ?? (async () => ({ reserveId: 77 }))),
            delReserve: stub(overrides.delReserve),
        },
        reserveApi: { cancel: stub(overrides.cancel) },
        reserveDB: { findId: stub(overrides.findId ?? (async id => ({ id, programId: 4001 }))) },
        logger: { getLogger: () => ({ system: { info: m => logs.info.push(m), error: m => logs.error.push(m) } }) },
    };
    const model = new EdcbTakeoverModel(deps.edcbApi, deps.control, deps.reserveApi, deps.reserveDB, deps.logger);
    return { model, deps, logs };
};

test('EDCB → EPGStation: 取り込んでから EDCB の予約を無効にする', async () => {
    const { model, deps } = create();
    const result = await model.takeoverToEpgstation(5);
    assert.deepEqual(result, { takenOver: true, createdReserveId: 905, failure: null });
    assert.deepEqual(deps.edcbApi.takeoverImport.calls[0][0], [5]);
    assert.deepEqual(deps.control.chgReserve.calls[0], [5, { enabled: false }]);
    assert.equal(deps.reserveApi.cancel.calls.length, 0);
});

test('EDCB → EPGStation: 取り込みに失敗したら EDCB には何もしない', async () => {
    const failed = create({ takeoverImport: async () => ({ results: [{ reserveId: 5, imported: false, reason: 'duplicate' }] }) });
    const result = await failed.model.takeoverToEpgstation(5);
    assert.deepEqual(result, { takenOver: false, createdReserveId: null, failure: 'ImportFailed', reason: 'duplicate' });
    assert.equal(failed.deps.control.chgReserve.calls.length, 0);

    const thrown = create({ takeoverImport: async () => { throw new Error('EdcbRequestFailed: x'); } });
    assert.equal((await thrown.model.takeoverToEpgstation(5)).failure, 'ImportFailed');
    assert.equal(thrown.deps.control.chgReserve.calls.length, 0);
});

test('EDCB → EPGStation: EDCB を無効にできなければ取り込んだ予約を取り消して元に戻す。取り消せなければ DuplicateRisk', async () => {
    const rolled = create({ chgReserve: async () => { throw new Error('EdcbRequestFailed: down'); } });
    const r1 = await rolled.model.takeoverToEpgstation(5);
    assert.deepEqual({ takenOver: r1.takenOver, failure: r1.failure, id: r1.createdReserveId }, { takenOver: false, failure: 'RolledBack', id: null });
    assert.deepEqual(rolled.deps.reserveApi.cancel.calls[0], [905]);

    const risky = create({
        chgReserve: async () => { throw new Error('EdcbRequestFailed: down'); },
        cancel: async () => { throw new Error('cancel failed'); },
    });
    const r2 = await risky.model.takeoverToEpgstation(5);
    assert.equal(r2.failure, 'DuplicateRisk');
    assert.equal(r2.createdReserveId, 905); // 残っている予約を知らせる
    assert.match(r2.reason, /cancel failed/);
    assert.ok(risky.logs.error.some(m => m.includes('rollback failed')));
});

test('EDCB → EPGStation: EDCB に無い予約は 404、不正な ID は 400、許可がなければ書かずに拒否する', async () => {
    const { model, deps } = create({ getReserves: async () => ({ reserves: [] }) });
    await assert.rejects(() => model.takeoverToEpgstation(5), err => err.message.startsWith('EdcbControlNotFound'));
    await assert.rejects(() => model.takeoverToEpgstation(0), err => err.message.startsWith('EdcbControlBadRequest'));
    assert.equal(deps.edcbApi.takeoverImport.calls.length, 0);

    const denied = create({ getReserves: async () => { throw new Error('EdcbControlNotAllowed'); } });
    await assert.rejects(() => denied.model.takeoverToEpgstation(5), err => err.message === 'EdcbControlNotAllowed');
    assert.equal(denied.deps.edcbApi.takeoverImport.calls.length, 0);
});

test('EPGStation → EDCB: EDCB に追加してから EPGStation の予約を取り消す', async () => {
    const { model, deps } = create();
    const result = await model.takeoverToEdcb(12);
    assert.deepEqual(result, { takenOver: true, createdReserveId: 77, failure: null });
    assert.deepEqual(deps.control.addReserve.calls[0][0], { programId: 4001 });
    assert.deepEqual(deps.reserveApi.cancel.calls[0], [12]);
});

test('EPGStation → EDCB: 追加に失敗したら EPGStation は変えない。許可がなければ例外のまま上位へ', async () => {
    const failed = create({ addReserve: async () => { throw new Error('EdcbControlConflict: reserve 3'); } });
    const r = await failed.model.takeoverToEdcb(12);
    assert.equal(r.failure, 'AddFailed');
    assert.equal(r.takenOver, false);
    assert.equal(failed.deps.reserveApi.cancel.calls.length, 0);

    const denied = create({ addReserve: async () => { throw new Error('EdcbControlNotAllowed'); } });
    await assert.rejects(() => denied.model.takeoverToEdcb(12), err => err.message === 'EdcbControlNotAllowed');
    assert.equal(denied.deps.reserveApi.cancel.calls.length, 0);
});

test('EPGStation → EDCB: 取り消せなければ追加した EDCB の予約を削除して元に戻す。削除もできなければ DuplicateRisk', async () => {
    const rolled = create({ cancel: async () => { throw new Error('cancel failed'); } });
    const r1 = await rolled.model.takeoverToEdcb(12);
    assert.equal(r1.failure, 'RolledBack');
    assert.deepEqual(rolled.deps.control.delReserve.calls[0], [77]);

    const risky = create({
        cancel: async () => { throw new Error('cancel failed'); },
        delReserve: async () => { throw new Error('del failed'); },
    });
    const r2 = await risky.model.takeoverToEdcb(12);
    assert.equal(r2.failure, 'DuplicateRisk');
    assert.equal(r2.createdReserveId, 77);

    // EDCB の予約 ID を引けなかったときは元に戻せないので DuplicateRisk
    const unknown = create({ addReserve: async () => ({ reserveId: null }), cancel: async () => { throw new Error('cancel failed'); } });
    assert.equal((await unknown.model.takeoverToEdcb(12)).failure, 'DuplicateRisk');
    assert.equal(unknown.deps.control.delReserve.calls.length, 0);
});

test('EPGStation → EDCB: 無い予約は 404、番組を指定していない予約は 400', async () => {
    const missing = create({ findId: async () => null });
    await assert.rejects(() => missing.model.takeoverToEdcb(12), err => err.message.startsWith('EdcbControlNotFound'));
    const manual = create({ findId: async id => ({ id, programId: null }) });
    await assert.rejects(() => manual.model.takeoverToEdcb(12), err => err.message.startsWith('EdcbControlBadRequest'));
    assert.equal(manual.deps.control.addReserve.calls.length, 0);
});
