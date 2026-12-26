'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { buildRelayAncestry } = require('../../dist/model/operator/recording/EventRelayAncestry');

test('A -> B -> C can be recorded but returning to A/B is refused', () => {
    const b = buildRelayAncestry({ programId: 100 }, 200);
    assert.equal(b, '[100]');
    const c = buildRelayAncestry({ programId: 200, relayAncestorProgramIds: b }, 300);
    assert.equal(c, '[100,200]');
    assert.equal(buildRelayAncestry({ programId: 300, relayAncestorProgramIds: c }, 100), null);
    assert.equal(buildRelayAncestry({ programId: 300, relayAncestorProgramIds: c }, 200), null);
    assert.equal(buildRelayAncestry({ programId: 300, relayAncestorProgramIds: c }, 300), null);
});

test('invalid IDs, corrupt lineage and excessively long chains fail closed', () => {
    for (const id of [0, -1, NaN, Infinity, 1.1, Number.MAX_SAFE_INTEGER + 1, '123', null]) {
        assert.equal(buildRelayAncestry({ programId: id }, 200), null);
        assert.equal(buildRelayAncestry({ programId: 100 }, id), null);
    }
    for (const raw of ['not json', '{}', '[1,1]', '[100]', '[200]', '["1"]', '[null]', '[0]', '[1.5]', ' '.repeat(1025)]) {
        assert.equal(buildRelayAncestry({ programId: 100, relayAncestorProgramIds: raw }, 200), null, raw);
    }
    const max = Array.from({ length: 31 }, (_, i) => i + 1);
    const last = buildRelayAncestry({ programId: 100, relayAncestorProgramIds: JSON.stringify(max) }, 200);
    assert.equal(JSON.parse(last).length, 32);
    assert.equal(buildRelayAncestry({ programId: 200, relayAncestorProgramIds: last }, 300), null);
});
