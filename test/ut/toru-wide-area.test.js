'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ToruCountMatcher = require('../../dist/model/torne/ToruCountMatcher').default;
const { toruRegionsOfService } = require('../../dist/model/torne/ToruRegion');

const program = serviceId => ({
    id: `p${serviceId}`,
    networkId: 32000,
    serviceId,
    eventId: 100,
    startAt: 1000,
    endAt: 2000,
    channelType: 'GR',
});

test('wide area stations map to the prefectures they cover', () => {
    assert.deepEqual(toruRegionsOfService(1040), [23, 24, 25, 26, 27, 28, 29]);
    assert.deepEqual(toruRegionsOfService(2088), [40, 41, 42, 43, 44, 45]);
    assert.deepEqual(toruRegionsOfService(3112), [33, 38, 39]);
    assert.deepEqual(toruRegionsOfService(21528), [21]);
    assert.deepEqual(toruRegionsOfService(221), []);
});

test('a count reported for a covered prefecture matches the wide area station', () => {
    const record = regionId => ({ group: 1, regionId, serviceId: 1040, eventId: 100, count: 179 });
    const matcher = new ToruCountMatcher();
    assert.equal(matcher.match([record(24)], [program(1040)]).length, 1);
    assert.equal(matcher.match([record(40)], [program(1040)]).length, 0);
});
