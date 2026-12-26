'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const RecorderModel = require('../../dist/model/operator/recording/RecorderModel').default;

const now = Date.now();
const related = (overrides = {}) => ({ type: 'relay', networkId: 1, serviceId: 10, eventId: 20, ...overrides });
const target = (overrides = {}) => ({
    id: 200, networkId: 1, serviceId: 10, eventId: 20, startAt: now, endAt: now + 3600000, ...overrides,
});

const make = (items, db, parent = {}) => {
    const emitted = [];
    const calls = [];
    const model = Object.create(RecorderModel.prototype);
    model.reserve = { id: 1, programId: 100, channelId: 100001, startAt: now - 3600000, endAt: now + 60000, updateTime: 1 };
    model.configuration = { getConfig: () => ({}) };
    model.log = { system: { debug() {}, info() {}, warn() {}, error() {} } };
    model.mirakurunClientModel = { getClient: () => ({
        getProgram: async () => ({ id: 100, networkId: 1, serviceId: 1, eventId: 100, startAt: now - 3600000, duration: 3660000, relatedItems: items, ...parent }),
    }) };
    model.programDB = { findEventRelayProgram: async (...args) => {
        calls.push(args);
        return db(...args);
    } };
    model.recordingEvent = { emitEventRelay: list => emitted.push(...list) };
    return { model, emitted, calls };
};

test('normal relay resolves missing networkId and snapshots the parent', async () => {
    const { model, emitted, calls } = make([related({ networkId: null })], async () => target());
    await model.checkEventRelay();
    assert.deepEqual(calls, [[1, 10, 20]]);
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].programId, 200);
    assert.deepEqual(emitted[0].parentReserve, model.reserve);
    assert.notEqual(emitted[0].parentReserve, model.reserve);
});

test('duplicate target is emitted only once', async () => {
    const { model, emitted } = make([related(), related()], async () => target());
    await model.checkEventRelay();
    assert.deepEqual(emitted.map(e => e.programId), [200]);
});

test('self, expired, invalid timestamps and mismatching identities are rejected', async () => {
    for (const invalid of [
        { id: 100 }, { endAt: now - 1, startAt: now - 3600000 },
        { startAt: NaN }, { endAt: Infinity }, { startAt: null },
        { endAt: now }, { networkId: 2 }, { serviceId: 11 }, { eventId: 21 }, { id: NaN },
    ]) {
        const { model, emitted } = make([related()], async () => target(invalid));
        await model.checkEventRelay();
        assert.deepEqual(emitted, [], JSON.stringify(invalid));
    }
});

test('one rejected DB lookup does not block a later valid target', async () => {
    const { model, emitted } = make([related({ eventId: 19 }), related()], async (_n, _s, e) => {
        if (e === 19) throw new Error('lookup failed');
        return target();
    });
    await model.checkEventRelay();
    assert.deepEqual(emitted.map(e => e.programId), [200]);
});

test('a reservation changed during lookup cannot emit a stale relay', async () => {
    const { model, emitted } = make([related()], async () => {
        model.reserve.updateTime++;
        return target();
    });
    await model.checkEventRelay();
    assert.deepEqual(emitted, []);
});

test('a mismatched backend parent program cannot emit a relay', async () => {
    const { model, emitted, calls } = make([related()], async () => target(), { id: 999 });
    await model.checkEventRelay();
    assert.deepEqual(emitted, []);
    assert.deepEqual(calls, []);
});

test('a late relay check may still record a valid unexpired target', async () => {
    const { model, emitted } = make([related()], async () => target());
    model.reserve.endAt = now - 1000;
    await model.checkEventRelay();
    assert.deepEqual(emitted.map(e => e.programId), [200]);
});

test('invalid relatedItems does not crash the relay timer', async () => {
    const { model, emitted } = make({}, async () => target());
    await model.checkEventRelay();
    assert.deepEqual(emitted, []);
});

test('same event ID reused the next day is rejected in parent and target lookup', async () => {
    const parent = make([related()], async () => target(), { startAt: now + 86400000 });
    await parent.model.checkEventRelay();
    assert.deepEqual(parent.emitted, []);
    assert.deepEqual(parent.calls, []);

    const future = make([related()], async () => target({ startAt: now + 86400000, endAt: now + 90000000 }));
    await future.model.checkEventRelay();
    assert.deepEqual(future.emitted, []);
});

test('backend parent identity must match the reserved service and event', async () => {
    for (const invalid of [{ networkId: 2 }, { serviceId: 2 }, { eventId: 101 }, { duration: NaN }]) {
        const { model, emitted, calls } = make([related()], async () => target(), invalid);
        await model.checkEventRelay();
        assert.deepEqual(emitted, []);
        assert.deepEqual(calls, []);
    }
});

test('relay timing tolerance is read from config at each check', async () => {
    const { model, emitted } = make([related()], async () => target({ startAt: now + 1800000, endAt: now + 3600000 }));
    let minutes = 5;
    model.configuration = { getConfig: () => ({ recording: { eventRelayTimeToleranceMinutes: minutes } }) };
    await model.checkEventRelay();
    assert.deepEqual(emitted, []);
    minutes = 60;
    await model.checkEventRelay();
    assert.deepEqual(emitted.map(item => item.programId), [200]);
});

test('recorder rejects relay to a persisted ancestor before emission', async () => {
    const { model, emitted } = make([related()], async () => target());
    model.reserve.relayAncestorProgramIds = '[200]';
    await model.checkEventRelay();
    assert.deepEqual(emitted, []);
});
