const test = require('node:test');
const assert = require('node:assert/strict');
const { planReserveImport } = require('../../dist/util/EdcbMatcher');

test('視聴予約 (recMode 4) は取り込まない', () => {
    const reserve = { id: 1, networkId: 4, serviceId: 211, startAt: 1000, endAt: 2000, enabled: true, recMode: 4 };
    const [plan] = planReserveImport([reserve], [{ id: 9, networkId: 4, serviceId: 211 }], [], 0);
    assert.equal(plan.status, 'disabled');
});
