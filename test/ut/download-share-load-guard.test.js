'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DownloadShareLoadGuard } = require('../../dist/model/downloadShare/DownloadShareLoadGuard');
const flush = () => new Promise(resolve => setImmediate(resolve));

test('dynamic guard defaults to disabled and caps unknown/unlimited/global-small cases safely', async () => {
    let calls = 0;
    const g = new DownloadShareLoadGuard(async () => { calls++; return false; }, () => 0);
    assert.deepEqual(g.rate(0), { effectiveTotalMbps: 0, loadState: 'disabled' });
    await flush();
    assert.equal(calls, 0);
    assert.deepEqual(g.rate(0, 3), { effectiveTotalMbps: 3, loadState: 'unknown' });
    assert.deepEqual(g.rate(2, 3), { effectiveTotalMbps: 2, loadState: 'unknown' });
    await flush();
    assert.equal(calls, 1);
    assert.deepEqual(g.rate(100, 3), { effectiveTotalMbps: 3, loadState: 'busy' });
    assert.deepEqual(new DownloadShareLoadGuard().rate(0, 3), { effectiveTotalMbps: 3, loadState: 'unknown' });
});
test('idle only when fresh; one outstanding probe; stale completions never authorize uncap', async () => {
    let time = 0, calls = 0, resolve;
    const g = new DownloadShareLoadGuard(() => { calls++; return new Promise(r => { resolve = r; }); }, () => time);
    assert.equal(g.rate(10, 1).effectiveTotalMbps, 1);
    await flush();
    resolve(true);
    await flush();
    assert.deepEqual(g.rate(10, 1), { effectiveTotalMbps: 10, loadState: 'idle' });
    time = 2000;
    assert.equal(g.rate(10, 1).effectiveTotalMbps, 1);
    await flush();
    time = 8000;
    assert.equal(g.rate(10, 1).effectiveTotalMbps, 1);
    assert.equal(calls, 2);
    resolve(true);
    await flush();
    assert.deepEqual(g.rate(10, 1), { effectiveTotalMbps: 1, loadState: 'unknown' });
    await flush();
    assert.equal(calls, 3);
    resolve(false);
    await flush();
    assert.deepEqual(g.rate(10, 1), { effectiveTotalMbps: 1, loadState: 'busy' });
});
test('probe rejection never authorizes unlimited transfer', async () => {
    const g = new DownloadShareLoadGuard(async () => { throw Error('database unavailable'); }, () => 0);
    assert.equal(g.rate(0, 1).effectiveTotalMbps, 1);
    await flush();
    assert.deepEqual(g.rate(0, 1), { effectiveTotalMbps: 1, loadState: 'unknown' });
});
