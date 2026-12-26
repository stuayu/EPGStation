'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { isRelayParentCurrent, isRelayTargetCurrent } = require('../../dist/model/operator/recording/EventRelayTiming');
const { resolveRecordingFollowConfig } = require('../../dist/model/operator/recording/RecordingFollowConfig');

const reserve = { startAt: 3600000, endAt: 7200000 };
const tolerance = 300000;
const now = 7000000;
test('relay parent timing accepts exact tolerance and undefined duration but rejects reuse', () => {
    assert.equal(isRelayParentCurrent(reserve, { startAt: reserve.startAt + tolerance, duration: 1 }, tolerance), true);
    assert.equal(isRelayParentCurrent(reserve, { startAt: reserve.startAt - tolerance - 1, duration: 1 }, tolerance), false);
    assert.equal(isRelayParentCurrent(reserve, { startAt: reserve.startAt + 86400000, duration: 60000 }, tolerance), false);
    assert.equal(isRelayParentCurrent(reserve, { startAt: reserve.startAt, duration: -1 }, tolerance), false);
});
test('relay timing accepts handover and overlapping target, rejects expired or distant program', () => {
    const valid = { startAt: reserve.endAt + tolerance, endAt: reserve.endAt + tolerance + 60000 };
    assert.equal(isRelayTargetCurrent(reserve, valid, now, tolerance), true);
    assert.equal(isRelayTargetCurrent(reserve, { ...valid, startAt: valid.startAt + 1 }, now, tolerance), false);
    assert.equal(isRelayTargetCurrent(reserve, { startAt: reserve.startAt, endAt: reserve.endAt + 60000 }, now, tolerance), true);
    assert.equal(isRelayTargetCurrent(reserve, { startAt: reserve.startAt, endAt: now }, now, tolerance), false);
    assert.equal(isRelayTargetCurrent(reserve, { startAt: reserve.startAt, endAt: NaN }, now, tolerance), false);
    assert.equal(isRelayTargetCurrent({ startAt: 1, endAt: 0 }, valid, now, tolerance), false);
});
test('relay tolerance respects bounds and uses minutes, not milliseconds', () => {
    for (const v of [undefined, null, NaN, 4.9, 360.1, '5']) {
        assert.equal(resolveRecordingFollowConfig({ eventRelayTimeToleranceMinutes: v }).eventRelayTimeToleranceMs, 10800000);
    }
    for (const v of [5, 180, 360]) {
        assert.equal(resolveRecordingFollowConfig({ eventRelayTimeToleranceMinutes: v }).eventRelayTimeToleranceMs, v * 60000);
    }
});
