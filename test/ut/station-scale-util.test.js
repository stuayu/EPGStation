'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { compareStationScale } = require('../../dist/util/StationScaleUtil');

const station = (name, region, networkId, key, sub = 0) => ({
    name,
    serviceId: (region << 10) + sub,
    networkId,
    remoteControlKeyId: key,
});

test('代表局は関東広域のキー局、近畿、中京、北海道、ほかの地域、BS、CS の順', () => {
    const stations = [
        { name: 'CS', serviceId: 296, networkId: 6 },
        { name: 'BS', serviceId: 101, networkId: 4 },
        station('サガテレビ', 61, 32000, 3),
        station('北海道文化放送', 4, 32400, 8),
        station('東海テレビ', 3, 32706, 1),
        station('関西テレビ', 2, 32724, 8),
        station('フジテレビ副', 1, 32739, 8, 9),
        station('フジテレビ', 1, 32739, 8, 8),
        station('TOKYO MX', 23, 32391, 9),
    ];
    assert.deepEqual(
        stations.sort(compareStationScale).map(row => row.name),
        [
            'フジテレビ',
            'フジテレビ副',
            'TOKYO MX',
            '関西テレビ',
            '東海テレビ',
            '北海道文化放送',
            'サガテレビ',
            'BS',
            'CS',
        ],
    );
});

test('局の情報が無いものは末尾にする', () => {
    const rows = [undefined, station('日テレ', 1, 32738, 4)];
    assert.equal(rows.sort(compareStationScale)[0].name, '日テレ');
});
