'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const Router = require('../../dist/model/backend/BackendRouter').default;
const Manager = require('../../dist/model/service/stream/manager/LiveStreamSourceManageModel').default;
const log = { getLogger: () => ({ stream: { info() {}, debug() {}, warn() {} }, system: { error() {} } }) };
const entry = (id, priority) => ({provider: { id }, policy: { id, priority, enabled: true, useForLive: true, channels: null, maxConcurrent: null, isDefault: id === 'default' }});

test('優先度順で候補を選び遮断中の候補を返さない', () => {
    const entries = [entry('default', 0), entry('fast', -1)];
    const router = new Router({getEntries: () => entries}, {ensureStarted() {}, canAttempt: id => id !== 'default'});
    assert.deepEqual(router.selectForStream(1, 'live').map(p => p.id), ['fast']);
    const allOpen = new Router({getEntries: () => entries}, {ensureStarted() {}, canAttempt: () => false});
    assert.deepEqual(allOpen.selectForStream(1, 'live'), []);
});

test('切替後30秒内は今の系を優先し、今の系が落ちたときだけ別の候補へ移る', async () => {
    let now = 100000;
    const original = Date.now;
    Date.now = () => now;
    const streams = [];
    let firstFails = true;
    let secondFails = false;
    const providers = ['default', 'other'].map(id => ({id, getServiceStream: async () => {
        if ((id === 'default' && firstFails) || (id === 'other' && secondFails)) throw Error('failed');
        const stream = new PassThrough(); streams.push(stream); process.nextTick(() => stream.write('data')); return stream;
    }}));
    const router = {selectForStream: () => providers, beginStreamAttempt() {}, reportStreamSuccess() {}, reportStreamFailure() {}, retainUpstream() {}, releaseUpstream() {}};
    const manager = new Manager(log, {}, router);
    try {
        const lease = await manager.acquire(1, 0); assert.equal(lease.getStats().backendId, 'other'); lease.release();
        // 優先度の高い default が復旧しても、30 秒以内は今の系に留まる (往復しない)
        firstFails = false; now += 1000;
        const stay = await manager.acquire(1, 0); assert.equal(stay.getStats().backendId, 'other'); stay.release();
        // 今の系が落ちたら、30 秒以内でも健全な候補へ移る
        secondFails = true; now += 1000;
        const moved = await manager.acquire(1, 0); assert.equal(moved.getStats().backendId, 'default'); moved.release();
    } finally { Date.now = original; streams.forEach(s => s.destroy()); }
});

test('前回と同じ予備への再切替も各 open で一度通知し相乗りは通知しない', async () => {
    let now = 100000;
    const original = Date.now;
    Date.now = () => now;
    const streams = [];
    const providers = [
        { id: 'default', getServiceStream: async () => { throw Error('failed'); } },
        { id: 'other', getServiceStream: async () => { const stream = new PassThrough(); streams.push(stream); process.nextTick(() => stream.write('data')); return stream; } },
    ];
    const manager = new Manager(log, {}, { selectForStream: () => providers });
    const events = [];
    manager.onBackendSwitch(e => events.push(e));
    try {
        const first = await manager.acquire(1, 0);
        first.release();
        now += 31000;
        const second = await manager.acquire(1, 0);
        const shared = await manager.acquire(1, 0);
        assert.deepEqual(events.map(e => [e.fromBackendId, e.toBackendId]), [['default', 'other'], ['default', 'other']]);
        second.release(); shared.release();
    } finally { Date.now = original; streams.forEach(s => s.destroy()); }
});

test('応答待ちの接続を期限で打ち切り次のバックエンドを使う', async () => {
    const previous = Manager.FIRST_DATA_TIMEOUT_MS;
    Manager.FIRST_DATA_TIMEOUT_MS = 20;
    let signal;
    const stream = new PassThrough();
    const providers = [
        {id: 'default', getServiceStream: async req => { signal = req.signal; return new Promise(() => {}); }},
        {id: 'other', getServiceStream: async () => { process.nextTick(() => stream.write('data')); return stream; }},
    ];
    const router = {selectForStream: () => providers, beginStreamAttempt() {}, reportStreamSuccess() {}, reportStreamFailure() {}, retainUpstream() {}, releaseUpstream() {}};
    try {
        const lease = await new Manager(log, {}, router).acquire(2, 0);
        assert.equal(lease.getStats().backendId, 'other');
        assert.equal(signal.aborted, true);
        lease.release();
    } finally { Manager.FIRST_DATA_TIMEOUT_MS = previous; stream.destroy(); }
});

test('half-open の試行は同時に一つだけ許される', () => {
    const Breaker = require('../../dist/model/backend/BackendCircuitBreaker').default;
    const breaker = new Breaker();
    for (let i = 0; i < 3; i++) breaker.recordFailure(0);
    assert.equal(breaker.beginAttempt(60000), true);
    assert.equal(breaker.beginAttempt(60000), false);
    breaker.recordSuccess();
    assert.equal(breaker.beginAttempt(60000), true);
});

test('初回データが届かない上流を閉じて次の候補を使う', async () => {
    const previous = Manager.FIRST_DATA_TIMEOUT_MS;
    Manager.FIRST_DATA_TIMEOUT_MS = 20;
    const stalled = new PassThrough();
    const good = new PassThrough();
    const providers = [
        {id: 'default', getServiceStream: async () => stalled},
        {id: 'other', getServiceStream: async () => { process.nextTick(() => good.write('data')); return good; }},
    ];
    const router = {selectForStream: () => providers, beginStreamAttempt() {}, reportStreamSuccess() {}, reportStreamFailure() {}, retainUpstream() {}, releaseUpstream() {}};
    try {
        const lease = await new Manager(log, {}, router).acquire(3, 0);
        assert.equal(lease.getStats().backendId, 'other');
        assert.equal(stalled.destroyed, true);
        lease.release();
    } finally { Manager.FIRST_DATA_TIMEOUT_MS = previous; stalled.destroy(); good.destroy(); }
});

test('複数登録中に候補が一つでも初回データ期限を適用する', async () => {
    const previous = Manager.FIRST_DATA_TIMEOUT_MS;
    Manager.FIRST_DATA_TIMEOUT_MS = 20;
    const stalled = new PassThrough();
    const router = {hasAdditionalBackends: () => true, selectForStream: () => [{id: 'other', getServiceStream: async () => stalled}], beginStreamAttempt() {}, reportStreamSuccess() {}, reportStreamFailure() {}, retainUpstream() {}, releaseUpstream() {}};
    try {
        await assert.rejects(new Manager(log, {}, router).acquire(4, 0), /NoDataWithin/);
        assert.equal(stalled.destroyed, true);
    } finally { Manager.FIRST_DATA_TIMEOUT_MS = previous; stalled.destroy(); }
});
