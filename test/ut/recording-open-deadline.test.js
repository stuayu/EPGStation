'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { waitForRecordingOpen } = require('../../dist/model/operator/recording/RecordingOpenDeadline');

test('timeout rejects an unresponsive request and disposes late resolution once', async () => {
    let resolve;
    const disposed = [];
    const request = new Promise(r => { resolve = r; });
    await assert.rejects(waitForRecordingOpen(request, 5, undefined, x => disposed.push(x)), /RecordingConnectTimeout:5ms/);
    resolve(42);
    await Promise.resolve();
    assert.deepEqual(disposed, [42]);
});
test('abort promptly rejects even when provider ignores cancellation', async () => {
    let resolve;
    const disposed = [];
    const controller = new AbortController();
    const request = new Promise(r => { resolve = r; });
    const pending = waitForRecordingOpen(request, null, controller.signal, x => disposed.push(x));
    controller.abort();
    await assert.rejects(pending, /aborted/);
    resolve(42);
    await Promise.resolve();
    assert.deepEqual(disposed, [42]);
});
test('original backend error object and status are preserved', async () => {
    const error = Object.assign(new Error('busy'), { status: 503 });
    await assert.rejects(waitForRecordingOpen(Promise.reject(error), 100, undefined, () => {}), e => e === error);
});
test('pre-aborted request with late rejection or throwing disposal does not leak rejection', async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(waitForRecordingOpen(Promise.reject(new Error('late')), 10, controller.signal, () => {}), /aborted/);
    await assert.rejects(waitForRecordingOpen(Promise.resolve(42), 10, controller.signal, () => { throw new Error('dispose'); }), /aborted/);
});
