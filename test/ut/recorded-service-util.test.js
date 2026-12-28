'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {
    getRecordedAudioMapArgs,
    getRecordedServiceId,
    getRecordedServiceMapArgs,
    getRecordedVideoMapArgs,
} = require('../../dist/util/RecordedServiceUtil');

test('通常録画と移行前の録画は従来どおり追加の service map を持たない', () => {
    for (const recorded of [{ recordAllServices: false, recordedServiceId: 1024 }, {}]) {
        assert.deepEqual(getRecordedServiceMapArgs(recorded), []);
        assert.deepEqual(getRecordedVideoMapArgs(recorded), []);
        assert.deepEqual(getRecordedAudioMapArgs(recorded), []);
    }
});

test('全サービス録画は保存した本編 serviceId へ限定する map を作る', () => {
    const recorded = { recordAllServices: true, recordedServiceId: 1024 };
    assert.equal(getRecordedServiceId(recorded), 1024);
    assert.deepEqual(getRecordedServiceMapArgs(recorded), ['-map', '0:p:1024']);
    assert.deepEqual(getRecordedVideoMapArgs(recorded), ['-map', '0:p:1024:v:0']);
    assert.deepEqual(getRecordedAudioMapArgs(recorded), ['-map', '0:p:1024:a:0']);
});

test('不正な本編 serviceId は選択を省略せずエラーにする', () => {
    const recorded = { recordAllServices: true, recordedServiceId: 65536 };
    assert.equal(getRecordedServiceId(recorded), null);
    assert.throws(() => getRecordedServiceMapArgs(recorded), /RecordedMainServiceIdIsNotFound/);
});
