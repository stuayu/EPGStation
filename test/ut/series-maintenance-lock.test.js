'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const SeriesMaintenanceLock = require('../../dist/model/operator/series/SeriesMaintenanceLock').default;

test('保守ジョブの排他は 1 つの保持者だけが取れる (取れなければ待たずに false)', () => {
    const lock = new SeriesMaintenanceLock();
    assert.equal(lock.current(), null);
    assert.equal(lock.tryAcquire('backfill'), true);
    assert.equal(lock.tryAcquire('repair'), false, '別のジョブは取れない');
    assert.equal(lock.tryAcquire('backfill'), false, '同じジョブの二重取得も取れない');
    assert.equal(lock.current(), 'backfill');
});

test('解放は保持者だけができ、他のジョブの保持を外さない', () => {
    const lock = new SeriesMaintenanceLock();
    lock.tryAcquire('repair');
    lock.release('comment-repair');
    assert.equal(lock.current(), 'repair', '別のジョブの解放は無視する');
    lock.release('repair');
    assert.equal(lock.current(), null);
    assert.equal(lock.tryAcquire('comment-repair'), true, '解放後は他のジョブが取れる');
});
