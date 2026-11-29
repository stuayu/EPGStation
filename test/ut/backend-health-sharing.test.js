'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const Monitor = require('../../dist/model/backend/BackendHealthMonitor').default;
const Router = require('../../dist/model/backend/BackendRouter').default;

const entry = id => ({
    provider: { id, getStatus: async () => ({}) },
    policy: {
        id,
        isDefault: id === 'default',
        enabled: true,
        useForLive: true,
        useForRecording: true,
        channels: null,
        priority: id === 'default' ? 0 : 1,
        maxConcurrent: null,
    },
});
function setup(extra = true) {
    const entries = [entry('default'), ...(extra ? [entry('other')] : [])];
    const registry = { getEntries: () => entries, get: id => entries.find(e => e.provider.id === id)?.provider };
    const logger = { getLogger: () => ({ system: { debug() {}, warn() {} } }) };
    const monitor = new Monitor(registry, logger);
    const router = new Router(registry, monitor);
    return { monitor, router, entries };
}
const msg = (overrides = {}) => ({
    origin: 'operator',
    instanceId: 'first',
    backendId: 'default',
    breakerState: 'open',
    openedAt: 1000,
    streamFailedAt: 1000,
    streamSucceededAt: null,
    activeUpstreams: 0,
    sequence: 1,
    at: 1000,
    ...overrides,
});

test('障害後の成功は同じ障害の heartbeat より優先する', t => {
    let now = 1000;
    t.mock.method(Date, 'now', () => now);
    const { monitor, router } = setup();
    monitor.configureSharing('service', () => {});
    monitor.receiveSharedHealth(msg());
    now += 1000;
    monitor.reportStreamSuccess('default');
    now += 14000;
    monitor.receiveSharedHealth(msg({ sequence: 2, at: now }));
    assert.equal(monitor.isRemoteOpen('default'), false);
    assert.deepEqual(ids(router, 'record'), ['default', 'other']);
    monitor.receiveSharedHealth(msg({ sequence: 3, at: now, openedAt: now }));
    assert.equal(monitor.isRemoteOpen('default'), true);
    monitor.stop();
});

test('現在受信中のローカル上流は相手の open で後回しにしない', t => {
    t.mock.method(Date, 'now', () => 1000);
    const { monitor, router } = setup();
    monitor.configureSharing('service', () => {});
    monitor.retainUpstream('default');
    monitor.receiveSharedHealth(msg());
    assert.deepEqual(ids(router, 'record'), ['default', 'other']);
    assert.deepEqual(ids(router, 'live'), ['default', 'other']);
    monitor.releaseUpstream('default');
    assert.deepEqual(ids(router, 'record'), ['other', 'default']);
    monitor.stop();
});

test('退役した instance は直近 8 件まで保持する', t => {
    t.mock.method(Date, 'now', () => 1000);
    const { monitor } = setup();
    monitor.configureSharing('service', () => {});
    for (let i = 0; i < 12; i++) monitor.receiveSharedHealth(msg({ instanceId: String(i) }));
    assert.equal(monitor.retiredInstances.size, 8);
    monitor.receiveSharedHealth(msg({ instanceId: '10', sequence: 2, breakerState: 'closed' }));
    assert.equal(monitor.isRemoteOpen('default'), true);
    monitor.stop();
});

test('通知の遮断開始時刻は open の遮断器のうち新しい時刻を送り、heartbeat でも変わらない', async t => {
    let now = 1000;
    t.mock.method(Date, 'now', () => now);
    const { monitor, entries } = setup();
    entries[0].provider.getStatus = async () => {
        throw Error('status failure');
    };
    const sent = [];
    monitor.configureSharing('service', message => sent.push(message));
    for (let i = 0; i < 3; i++) monitor.reportStreamFailure('default', 'stream failure');
    assert.equal(sent.at(-1).openedAt, 1000);
    now = 2000;
    for (let i = 0; i < 3; i++) await monitor.probeAll();
    assert.equal(sent.filter(message => message.backendId === 'default').at(-1).openedAt, 2000);
    now = 17000;
    monitor.sendAll();
    assert.equal(sent.filter(message => message.backendId === 'default').at(-1).openedAt, 2000);
    now = 61000;
    monitor.sendAll();
    assert.equal(sent.filter(message => message.backendId === 'default').at(-1).openedAt, 2000);
    now = 62000;
    monitor.sendAll();
    assert.equal(sent.filter(message => message.backendId === 'default').at(-1).openedAt, null);
    monitor.stop();
});

test('open 通知に遮断開始時刻が無い場合は無視する', t => {
    t.mock.method(Date, 'now', () => 1000);
    const { monitor } = setup();
    monitor.configureSharing('service', () => {});
    monitor.receiveSharedHealth(msg({ openedAt: null }));
    assert.equal(monitor.isRemoteOpen('default'), false);
    monitor.stop();
});
const ids = (router, purpose) => router.selectForStream(1, purpose).map(p => p.id);

test('相手の open はライブから一時除外し録画では後ろに回す', t => {
    let now = 1000;
    t.mock.method(Date, 'now', () => now);
    const { monitor, router } = setup();
    monitor.configureSharing('service', () => {});
    monitor.receiveSharedHealth(msg());
    assert.deepEqual(ids(router, 'live'), ['other']);
    assert.deepEqual(ids(router, 'record'), ['other', 'default']);
    now += 60001;
    assert.deepEqual(ids(router, 'live'), ['default', 'other']);
    monitor.stop();
});

test('通知より新しいローカル成功は共有 open を優先し、ローカル遮断器は書き換えない', t => {
    let now = 1000;
    t.mock.method(Date, 'now', () => now);
    const { monitor } = setup();
    monitor.configureSharing('service', () => {});
    monitor.receiveSharedHealth(msg());
    assert.equal(monitor.canAttempt('default'), false);
    assert.equal(monitor.getSnapshot('default').breaker.consecutiveFailures, 0);
    now++;
    monitor.reportStreamSuccess('default');
    assert.equal(monitor.canAttempt('default'), true);
    monitor.stop();
});

test('sequence 逆転と自己通知を無視し、instanceId の変更で再起動を受け入れる', t => {
    t.mock.method(Date, 'now', () => 1000);
    const { monitor } = setup();
    monitor.configureSharing('service', () => {});
    monitor.receiveSharedHealth(msg({ sequence: 2 }));
    monitor.receiveSharedHealth(msg({ sequence: 1, breakerState: 'closed' }));
    monitor.receiveSharedHealth(msg({ origin: 'service', sequence: 3, breakerState: 'closed' }));
    assert.equal(monitor.canAttempt('default'), false);
    monitor.receiveSharedHealth(msg({ instanceId: 'second', sequence: 1, breakerState: 'closed' }));
    assert.equal(monitor.canAttempt('default'), true);
    monitor.receiveSharedHealth(msg({ instanceId: 'first', sequence: 3 }));
    assert.equal(monitor.canAttempt('default'), true);
    monitor.stop();
});

test('全候補が相手の open でもライブと録画の元の候補を維持する', t => {
    t.mock.method(Date, 'now', () => 1000);
    const { monitor, router } = setup();
    monitor.configureSharing('service', () => {});
    monitor.receiveSharedHealth(msg());
    monitor.receiveSharedHealth(msg({ backendId: 'other', sequence: 2 }));
    assert.deepEqual(ids(router, 'live'), ['default', 'other']);
    assert.deepEqual(ids(router, 'record'), ['default', 'other']);
    assert.equal(router.beginStreamAttempt('default'), true);
    monitor.stop();
});

test('同時接続数は期限内の相手の上流数を加算する', t => {
    let now = 1000;
    t.mock.method(Date, 'now', () => now);
    const { monitor, router, entries } = setup();
    entries[0].policy.maxConcurrent = 2;
    monitor.configureSharing('service', () => {});
    monitor.retainUpstream('default');
    monitor.receiveSharedHealth(msg({ breakerState: 'closed', activeUpstreams: 1 }));
    assert.deepEqual(ids(router, 'live'), ['other']);
    now += 60001;
    assert.deepEqual(ids(router, 'live'), ['default', 'other']);
    monitor.stop();
});

test('送信例外と未接続時はローカルの候補選択を妨げない', () => {
    const { monitor, router } = setup();
    monitor.configureSharing('operator', () => {
        throw Error('disconnected');
    });
    monitor.reportStreamFailure('default', 'failure');
    assert.deepEqual(ids(router, 'record'), ['default', 'other']);
    assert.deepEqual(ids(router, 'live'), ['default', 'other']);
    monitor.stop();
});

test('既定構成では共有送信も共有判定も行わない', t => {
    t.mock.method(Date, 'now', () => 1000);
    const { monitor, router } = setup(false);
    let sent = 0;
    monitor.configureSharing('service', () => sent++);
    monitor.receiveSharedHealth(msg());
    monitor.reportStreamFailure('default', 'failure');
    assert.equal(sent, 0);
    assert.deepEqual(ids(router, 'live'), ['default']);
    assert.deepEqual(ids(router, 'record'), ['default']);
    monitor.stop();
});
