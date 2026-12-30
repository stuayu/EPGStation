'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { supportedRange } = require('../../scripts/ci/node-support');

const schedule = {
    v24: { end: '2028-04-30' },
    v25: { end: '2026-06-01' },
    v26: { end: '2029-04-30' },
};

test('サポート中の下限は変えない (終了日当日を含む)', () => {
    assert.strictEqual(supportedRange('>=24 <27', schedule, new Date('2028-04-30T00:00:00Z')), '>=24 <27');
});

test('終了した major と奇数 major を外して下限を引き上げる', () => {
    assert.strictEqual(supportedRange('>=24 <27', schedule, new Date('2028-05-01T00:00:00Z')), '>=26 <27');
});

test('残る major が無い・形式が違う・予定に無い場合は失敗する', () => {
    assert.throws(() => supportedRange('>=24 <27', schedule, new Date('2030-01-01T00:00:00Z')), /no supported/);
    assert.throws(() => supportedRange('^24', schedule, new Date()), /format/);
    assert.throws(() => supportedRange('>=22 <27', schedule, new Date()), /no entry/);
});
