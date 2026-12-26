'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const Monitor = require('../../dist/model/backend/BackendHealthMonitor').default;

function makeMonitor() {
    let ok = true;
    const provider = { id: 'one', getStatus: async () => { if (!ok) throw Error('offline'); return {}; } };
    const registry = { getEntries: () => [{ provider, policy: { enabled: true } }] };
    const logger = { getLogger: () => ({ system: { debug() {}, warn() {} } }) };
    return { monitor: new Monitor(registry, logger), setOk: value => { ok = value; } };
}

test('状態確認の成功を挟んだ失敗は連続と数えない', async () => {
    const {monitor, setOk} = makeMonitor();
    setOk(false); await monitor.probeAll(); await monitor.probeAll();
    setOk(true); await monitor.probeAll();
    setOk(false); await monitor.probeAll(); await monitor.probeAll();
    assert.equal(monitor.getSnapshot('one').breaker.state, 'closed');
    assert.equal(monitor.getSnapshot('one').breaker.consecutiveFailures, 2);
    await monitor.probeAll();
    assert.equal(monitor.getSnapshot('one').breaker.state, 'open');
});

test('状態確認の成功でストリームの遮断や試行中を解除しない', async t => {
    let now = 1000;
    t.mock.method(Date, 'now', () => now);
    const {monitor} = makeMonitor();
    for (let i = 0; i < 3; i++) monitor.reportStreamFailure('one', 'failed');
    await monitor.probeAll();
    assert.equal(monitor.getSnapshot('one').breaker.state, 'open');
    now += 60000;
    assert.equal(monitor.beginStreamAttempt('one'), true);
    await monitor.probeAll();
    assert.equal(monitor.beginStreamAttempt('one'), false);
    monitor.reportStreamSuccess('one');
    assert.equal(monitor.getSnapshot('one').breaker.state, 'closed');
});

test('キャンセルで両遮断器の自分の試行だけを解放し失敗回数を変えない', async t => {
    let now = 1000;
    t.mock.method(Date, 'now', () => now);
    const {monitor, setOk} = makeMonitor();
    setOk(false);
    for (let i = 0; i < 3; i++) {
        monitor.reportStreamFailure('one', 'failed');
        await monitor.probeAll();
    }
    now += 60000;
    const owner = Symbol(), other = Symbol();
    assert.equal(monitor.beginStreamAttempt('one', owner), true);
    assert.equal(monitor.beginStreamAttempt('one', other), false);
    monitor.cancelStreamAttempt('one', other);
    assert.equal(monitor.beginStreamAttempt('one', other), false);
    monitor.cancelStreamAttempt('one', owner);
    assert.equal(monitor.getSnapshot('one').breaker.consecutiveFailures, 3);
    assert.equal(monitor.beginStreamAttempt('one', other), true);
    monitor.cancelStreamAttempt('one', owner);
    assert.equal(monitor.beginStreamAttempt('one', Symbol()), false);
});

test('期限切れの古い所有者は後続の試行権を解放できない', () => {
    const Breaker = require('../../dist/model/backend/BackendCircuitBreaker').default;
    const breaker = new Breaker();
    for (let i = 0; i < 3; i++) breaker.recordFailure(0);
    const old = Symbol(), current = Symbol();
    assert.equal(breaker.beginAttempt(60000, old), true);
    assert.equal(breaker.beginAttempt(120000, current), true);
    assert.equal(breaker.cancelAttempt(old), false);
    assert.equal(breaker.canAttempt(120000), false);
    assert.equal(breaker.cancelAttempt(current), true);
    assert.equal(breaker.canAttempt(120000), true);
});
