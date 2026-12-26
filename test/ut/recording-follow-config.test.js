'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveRecordingFollowConfig } = require('../../dist/model/operator/recording/RecordingFollowConfig');
const { extendUndefinedDurationEndAt } = require('../../dist/util/ProgramDuration');
const RecorderModel = require('../../dist/model/operator/recording/RecorderModel').default;

const defaults = { extensionMs: 1800000, extensionLeadMs: 60000, eventRelayLeadMs: 20000, eventRelayTimeToleranceMs: 10800000 };

test('absent and invalid settings fall back to defaults in milliseconds', () => {
    for (const v of [undefined, null, {}, 'x', 42]) assert.deepEqual(resolveRecordingFollowConfig(v), defaults);
    for (const v of [null, '5', NaN, Infinity, -1, 0, 4.9, 999]) {
        assert.deepEqual(resolveRecordingFollowConfig({
            undefinedDurationExtensionMinutes: v, undefinedDurationExtensionLeadSec: v, eventRelayCheckLeadSec: v,
        }), defaults);
    }
});

test('valid settings are rounded and converted to milliseconds', () => {
    assert.deepEqual(resolveRecordingFollowConfig({
        undefinedDurationExtensionMinutes: 5.4, undefinedDurationExtensionLeadSec: 10.6, eventRelayCheckLeadSec: 30,
    }), { extensionMs: 300000, extensionLeadMs: 11000, eventRelayLeadMs: 30000, eventRelayTimeToleranceMs: 10800000 });
    assert.deepEqual(resolveRecordingFollowConfig({
        undefinedDurationExtensionMinutes: 60, undefinedDurationExtensionLeadSec: 240, eventRelayCheckLeadSec: 300,
    }), { extensionMs: 3600000, extensionLeadMs: 240000, eventRelayLeadMs: 300000, eventRelayTimeToleranceMs: 10800000 });
});

test('out-of-range values are rejected before rounding', () => {
    assert.deepEqual(resolveRecordingFollowConfig({
        undefinedDurationExtensionMinutes: 60.1, undefinedDurationExtensionLeadSec: 240.1, eventRelayCheckLeadSec: 300.1,
    }), defaults);
});

test('extension applies only within lead, capped by hard end', () => {
    const cfg = resolveRecordingFollowConfig({ undefinedDurationExtensionMinutes: 5, undefinedDurationExtensionLeadSec: 60 });
    const planned = 1000000, hard = 1200000;
    assert.equal(extendUndefinedDurationEndAt(939999, planned, hard, cfg), null);
    assert.equal(extendUndefinedDurationEndAt(940000, planned, hard, cfg), hard);
    assert.equal(extendUndefinedDurationEndAt(940000, planned, 2000000, cfg), 1300000);
    assert.equal(extendUndefinedDurationEndAt(hard, planned, hard, cfg), null);
    assert.equal(extendUndefinedDurationEndAt(hard + 1, planned, hard, cfg), null);
    assert.equal(extendUndefinedDurationEndAt(940000, NaN, hard, cfg), null);
});

test('recorder reads the latest relay lead when scheduling the timer', t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000000 });
    const model = Object.create(RecorderModel.prototype);
    let lead = 20;
    const delays = [];
    model.configuration = { getConfig: () => ({ recording: { eventRelayCheckLeadSec: lead } }) };
    model.eventRelayTimer = { set: (_fn, time) => delays.push(time) };
    const reserve = { endAt: 1100000, isSkip: false, isOverlap: false };
    model.setEventRelayTimer(reserve);
    lead = 60;
    model.setEventRelayTimer(reserve);
    lead = 300;
    model.setEventRelayTimer(reserve);
    assert.deepEqual(delays, [80000, 40000, 0]);
});

test('recorder reads updated extension settings and preserves the hard cap', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000000 });
    const model = Object.create(RecorderModel.prototype);
    let minutes = 5;
    const updates = [];
    model.configuration = { getConfig: () => ({ recording: {
        undefinedDurationExtensionMinutes: minutes, undefinedDurationExtensionLeadSec: 60,
    } }) };
    model.reserve = { id: 1, programId: 100, channelId: 10, updateTime: 1, isTimeUndefined: true,
        startAt: 900000, plannedEndAt: 1060000, endAt: 2000000 };
    model.reserveDB = { updatePlannedEndAt: async (id, endAt) => {
        updates.push([id, endAt]);
        return true;
    } };
    model.log = { system: { info() {}, error() {} } };
    await model.extendUndefinedDurationPlan();
    assert.equal(model.reserve.plannedEndAt, 1360000);
    minutes = 30;
    t.mock.timers.tick(300000);
    await model.extendUndefinedDurationPlan();
    assert.equal(model.reserve.plannedEndAt, 2000000);
    assert.deepEqual(updates, [[1, 1360000], [1, 2000000]]);
});

const makeExtensionRecorder = () => {
    const model = Object.create(RecorderModel.prototype);
    model.reserve = {
        id: 1, channelId: 10, programId: 100, startAt: 900000, endAt: 3000000,
        plannedEndAt: 1060000, updateTime: 1, isTimeUndefined: true,
    };
    model.configuration = { getConfig: () => ({ recording: { undefinedDurationExtensionMinutes: 5 } }) };
    model.log = { system: { info() {}, error() {} } };
    return model;
};

test('failed or rejected DB persistence leaves the old plan intact and permits retry', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000000 });
    const model = makeExtensionRecorder();
    let replans = 0;
    model.reservationManage = { recalculatePlanForReserve: async () => { replans++; } };
    for (const update of [async () => false, async () => { throw new Error('DB offline'); }]) {
        model.reserveDB = { updatePlannedEndAt: update };
        await model.extendUndefinedDurationPlan();
        assert.equal(model.reserve.plannedEndAt, 1060000);
        assert.equal(model.plannedEndExtensionInFlight, false);
        assert.equal(replans, 0);
    }
    model.reserveDB = { updatePlannedEndAt: async () => true };
    await model.extendUndefinedDurationPlan();
    assert.equal(model.reserve.plannedEndAt, 1360000);
    assert.equal(replans, 1);
});

test('reservation changed during next-program lookup cannot persist an old plan', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000000 });
    const model = makeExtensionRecorder();
    model.reserve.plannedEndAt = null;
    let writes = 0;
    model.programDB = { findSchedule: async () => {
        model.reserve = { ...model.reserve, updateTime: 2, endAt: 2000000 };
        return [{ startAt: 1060000 }];
    } };
    model.reserveDB = { updatePlannedEndAt: async () => { writes++; return true; } };
    await model.extendUndefinedDurationPlan();
    assert.equal(writes, 0);
    assert.equal(model.reserve.plannedEndAt, null);
    assert.equal(model.plannedEndExtensionInFlight, false);
});

test('reservation changed during successful persistence is not overwritten in memory', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000000 });
    const model = makeExtensionRecorder();
    const replans = [];
    model.reserveDB = { updatePlannedEndAt: async (_id, _end, expected) => {
        assert.equal(expected.plannedEndAt, 1060000);
        model.reserve = { ...model.reserve, updateTime: 2, plannedEndAt: null };
        return true;
    } };
    model.reservationManage = { recalculatePlanForReserve: async id => replans.push(id) };
    await model.extendUndefinedDurationPlan();
    assert.equal(model.reserve.plannedEndAt, null);
    assert.deepEqual(replans, [1]);
});
