'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { resolveReservationRuntimeConfig } = require('../../dist/model/operator/reservation/ReservationRuntimeConfig');

const defaults = { samePriorityOrder: 'earlier', tunerHandoffMaxTailLossMs: 15000, tunerHandoffEpgTimeoutMs: 3000, allowedHeadLossMs: 15000, onAirReserveWindowMs: 900000, broadcastStatusFallbackTtlMs: 300000, broadcastStatusFallbackTimeoutMs: 3000 };

test('予約の運用設定は未指定・不正値で従来値を維持する', () => {
    assert.deepEqual(resolveReservationRuntimeConfig({}), defaults);
    for (const value of [null, undefined, NaN, Infinity, -1, 0, '30', 999999]) {
        assert.deepEqual(resolveReservationRuntimeConfig({ reservation: {
            onAirReserveWindowMinutes: value, broadcastStatusFallbackTtlSec: value, broadcastStatusFallbackTimeoutMs: value,
        } }), defaults);
    }
});

test('予約の運用設定は単位変換と整数丸めを行う', () => {
    assert.deepEqual(resolveReservationRuntimeConfig({ reservation: {
        onAirReserveWindowMinutes: 30.4, broadcastStatusFallbackTtlSec: 60.7, broadcastStatusFallbackTimeoutMs: 250.2,
    } }), { ...defaults, onAirReserveWindowMs: 1800000, broadcastStatusFallbackTtlMs: 61000, broadcastStatusFallbackTimeoutMs: 250 });
});

test('上限・下限は有効で範囲外の値は既定に戻す', () => {
    assert.deepEqual(resolveReservationRuntimeConfig({ reservation: {
        onAirReserveWindowMinutes: 10, broadcastStatusFallbackTtlSec: 3600, broadcastStatusFallbackTimeoutMs: 100,
    } }), { ...defaults, onAirReserveWindowMs: 600000, broadcastStatusFallbackTtlMs: 3600000, broadcastStatusFallbackTimeoutMs: 100 });
    assert.deepEqual(resolveReservationRuntimeConfig({ reservation: {
        onAirReserveWindowMinutes: 121, broadcastStatusFallbackTtlSec: 9, broadcastStatusFallbackTimeoutMs: 3001,
    } }), defaults);
});

test('同優先度・欠け上限・EPG待ち時間は独立に解決する', () => {
    const config = resolveReservationRuntimeConfig({ reservation: {
        samePriorityOrder: 'later', tunerHandoffMaxTailLossSec: 0,
        tunerHandoffEpgTimeoutMs: 5000, allowedHeadLossSec: 60,
    } });
    assert.equal(config.samePriorityOrder, 'later');
    assert.equal(config.tunerHandoffMaxTailLossMs, 0);
    assert.equal(config.tunerHandoffEpgTimeoutMs, 5000);
    assert.equal(config.allowedHeadLossMs, 60000);
    assert.deepEqual(resolveReservationRuntimeConfig({ reservation: {
        samePriorityOrder: 'invalid', tunerHandoffMaxTailLossSec: 61,
        tunerHandoffEpgTimeoutMs: 99, allowedHeadLossSec: -1,
    } }), defaults);
});
