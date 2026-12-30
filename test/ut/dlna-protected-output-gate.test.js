const assert = require('node:assert/strict');
const { test } = require('node:test');
const { ProtectedOutputGate } = require('../../dist/model/dlna/protected/core/ProtectedOutputGate');

const request = { receiverRef: 'fixture-receiver', assetRef: 'fixture-asset', installationRef: 'fixture-install', productRef: 'fixture-product' };
const handoff = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
};
function fixture({ grant, match = request, expiresAtMs = 60, admissionExpiresAtMs, stop = async () => true, open, acquisition, valid = true } = {}) {
    const calls = [];
    const invalidation = new AbortController();
    let current = valid;
    let ms = 1;
    let id = 0;
    const timers = new Map();
    const lease = {
        target: match,
        expiresAtMs,
        invalidation: invalidation.signal,
        isCurrent: () => current,
        release: () => { calls.push('release'); },
    };
    const authority = { acquire: async (value, cancel) => {
        assert.deepEqual(value, request);
        assert.equal(Object.isFrozen(value), true);
        calls.push('authenticate');
        return acquisition ? acquisition(cancel, lease) : (grant === null ? null : lease);
    } };
    const output = { openProtected: async (value, signal) => {
        assert.equal(value, lease);
        assert.equal(signal.aborted, false);
        calls.push('open');
        if (open) return open(value, signal);
        return { status: 'opened', transfer: { stop: async () => { calls.push('stop'); return stop(); } } };
    } };
    const gate = new ProtectedOutputGate({ authority, output, admissionExpiresAtMs, now: () => ms, schedule: (delay, callback) => {
        const key = ++id;
        timers.set(key, { at: ms + delay, callback });
        return () => timers.delete(key);
    } });
    return {
        gate, calls, invalidation, timers,
        failRefresh() { current = false; },
        advance(time) {
            ms = time;
            for (const [key, value] of timers) {
                if (value.at <= time) {
                    timers.delete(key);
                    value.callback();
                }
            }
        },
    };
}
const drain = () => new Promise(resolve => setImmediate(resolve));

test('no Source authority or output configured: do not start or pretend device authentication succeeded', async () => {
    assert.equal(await new ProtectedOutputGate().start(request), 'not-configured');
});

test('no bound authenticated lease: protected output is never invoked', async () => {
    const f = fixture({ grant: null });
    assert.equal(await f.gate.start(request), 'denied');
    assert.deepEqual(f.calls, ['authenticate']);
});

test('required receiver, content and installation bindings are compared; unsafe target never queried', async () => {
    const invalid = fixture();
    assert.equal(await invalid.gate.start({ ...request, receiverRef: 'https://example.invalid' }), 'invalid-request');
    assert.deepEqual(invalid.calls, []);
    for (const key of Object.keys(request)) {
        const f = fixture({ match: { ...request, [key]: 'different' } });
        assert.equal(await f.gate.start(request), 'denied');
        assert.deepEqual(f.calls, ['authenticate', 'release']);
    }
});

test('expired, invalid expiry and failed authority status cannot reach open', async () => {
    for (const opts of [{ expiresAtMs: 1 }, { expiresAtMs: Infinity }, { valid: false }]) {
        const f = fixture(opts);
        assert.equal(await f.gate.start(request), 'denied');
        assert.deepEqual(f.calls, ['authenticate', 'release']);
        assert.equal(f.timers.size, 0);
    }
});

test('same trusted lease reaches protected output; a single stream stays open until ended', async () => {
    const f = fixture();
    assert.equal(await f.gate.start(request), 'started');
    assert.equal(await f.gate.start(request), 'busy');
    f.advance(25);
    assert.deepEqual(f.calls, ['authenticate', 'open']);
    assert.deepEqual(await Promise.all([f.gate.stop(), f.gate.stop()]), ['stopped', 'stopped']);
    assert.deepEqual(f.calls, ['authenticate', 'open', 'stop', 'release']);
    assert.equal(f.timers.size, 0);
    assert.equal(await f.gate.stop(), 'idle');
});

test('expiry, disconnect and authority refresh failure each stop and release independently', async () => {
    for (const [trigger, expiresAtMs] of [
        [f => f.advance(60), 60],
        [f => f.invalidation.abort(), 60],
        [f => { f.failRefresh(); f.advance(1001); }, 5000],
    ]) {
        const f = fixture({ expiresAtMs });
        assert.equal(await f.gate.start(request), 'started');
        trigger(f);
        f.advance(1001);
        await drain();
        assert.deepEqual(f.calls, ['authenticate', 'open', 'stop', 'release']);
        assert.equal(f.timers.size, 0);
        assert.equal(await f.gate.stop(), 'idle');
    }
});

test('stop during authentication, then response arrives: deny without opening', async () => {
    const pending = handoff();
    const f = fixture({ acquisition: async (_cancel, lease) => { await pending.promise; return lease; } });
    const start = f.gate.start(request);
    assert.equal(await f.gate.stop(), 'stopping');
    pending.resolve();
    assert.equal(await start, 'denied');
    assert.deepEqual(f.calls, ['authenticate', 'release']);
});

test('disconnect while provider is opening: cancel immediately and close any late handle', async () => {
    const entered = handoff();
    const pending = handoff();
    let stopped = 0;
    const f = fixture({ open: async (_lease, signal) => {
        entered.resolve(signal);
        await pending.promise;
        return { status: 'opened', transfer: { stop: async () => { stopped++; return true; } } };
    } });
    const start = f.gate.start(request);
    const signal = await entered.promise;
    f.invalidation.abort();
    assert.equal(signal.aborted, true);
    assert.equal(await f.gate.stop(), 'stopping');
    pending.resolve();
    assert.equal(await start, 'denied');
    assert.equal(stopped, 1);
    assert.equal(f.timers.size, 0);
    assert.deepEqual(f.calls, ['authenticate', 'open', 'release']);
});

test('output refusal releases the lease; an ambiguous provider error or stop locks out retries', async () => {
    const refused = fixture({ open: async () => ({ status: 'refused' }) });
    assert.equal(await refused.gate.start(request), 'denied');
    assert.deepEqual(refused.calls, ['authenticate', 'open', 'release']);
    const uncertain = fixture({ open: async () => { throw new Error('synthetic'); } });
    assert.equal(await uncertain.gate.start(request), 'stop-unconfirmed');
    assert.equal(await uncertain.gate.start(request), 'stop-unconfirmed');
    assert.equal(uncertain.timers.size, 0);
    const failed = fixture({ stop: async () => false });
    assert.equal(await failed.gate.start(request), 'started');
    assert.equal(await failed.gate.stop(), 'stop-unconfirmed');
    assert.equal(await failed.gate.start(request), 'stop-unconfirmed');
    assert.deepEqual(failed.calls, ['authenticate', 'open', 'stop', 'release']);
});

test('effective deadline is the earlier authority and existing profile expiry; state retires only on confirmed stop', async () => {
    const f = fixture({ expiresAtMs: 500, admissionExpiresAtMs: 20 });
    assert.equal(f.gate.state(), 'idle');
    assert.equal(await f.gate.start(request), 'started');
    assert.equal(f.gate.state(), 'active');
    f.advance(20);
    assert.equal(f.gate.state(), 'pending');
    await drain();
    assert.equal(f.gate.state(), 'idle');
    assert.deepEqual(f.calls, ['authenticate', 'open', 'stop', 'release']);
});

test('missing evidence after a non-finite profile expiry cannot open a transfer', async () => {
    const f = fixture({ expiresAtMs: 500, admissionExpiresAtMs: Infinity });
    assert.equal(await f.gate.start(request), 'denied');
    assert.equal(f.gate.state(), 'idle');
    assert.deepEqual(f.calls, ['authenticate', 'release']);
});

test('only a later explicit attempt can confirm that retained transfer stopped', async () => {
    let confirmations = 0;
    const f = fixture({ stop: async () => ++confirmations > 1 });
    assert.equal(await f.gate.start(request), 'started');
    assert.equal(await f.gate.stop(), 'stop-unconfirmed');
    assert.equal(await f.gate.start(request), 'stop-unconfirmed');
    assert.equal(confirmations, 1);
    assert.equal(await f.gate.stop(), 'stopped');
    assert.equal(confirmations, 2);
    assert.deepEqual(f.calls, ['authenticate', 'open', 'stop', 'release', 'stop']);
    assert.equal(f.gate.state(), 'idle');
});
