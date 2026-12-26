'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { validateAppSettings } = require('../../dist/model/api/config/AppSettingApiModel');
const { validateAppSettingValue, appSettingRequiresRestart } = require('../../dist/model/api/config/AppSettingSchema');

test('settings accepts known sections', () => assert.doesNotThrow(() => validateAppSettings({ notifications: {} })));
test('settings rejects unknown sections', () =>
    assert.throws(() => validateAppSettings({ danger: true }), /UnknownAppSetting/));

test('validateAppSettingValue rejects an unknown top-level key', () => {
    assert.throws(() => validateAppSettingValue('danger', {}), /UnknownAppSetting/);
});

test('validateAppSettingValue rejects a wrong type', () => {
    assert.throws(
        () => validateAppSettingValue('metadata', { cacheTtlMs: 'not-a-number' }),
        /expected number but got string/,
    );
});

test('validateAppSettingValue enforces numeric boundaries (inclusive)', () => {
    assert.doesNotThrow(() => validateAppSettingValue('series', { matchThreshold: 0 }));
    assert.doesNotThrow(() => validateAppSettingValue('series', { matchThreshold: 1 }));
    assert.throws(() => validateAppSettingValue('series', { matchThreshold: 1.01 }), /must be <= 1/);
    assert.throws(() => validateAppSettingValue('series', { matchThreshold: -0.01 }), /must be >= 0/);
});

test('validateAppSettingValue rejects non-finite numbers', () => {
    assert.throws(() => validateAppSettingValue('series', { matchThreshold: NaN }), /must be finite number/);
    assert.throws(() => validateAppSettingValue('series', { matchThreshold: Infinity }), /must be finite number/);
});

test('validateAppSettingValue enforces string maxLength', () => {
    const tooLong = 'a'.repeat(501);
    assert.throws(
        () => validateAppSettingValue('notifications', { targets: [{ name: 'x', type: 'webhook', url: 'u', secret: tooLong }] }),
        /string too long/,
    );
});

test('validateAppSettingValue enforces enum values', () => {
    assert.throws(
        () => validateAppSettingValue('notifications', { targets: [{ name: 'x', type: 'unknown-type', url: 'u' }] }),
        /must be one of/,
    );
});

test('validateAppSettingValue requires notification target required fields', () => {
    assert.throws(
        () => validateAppSettingValue('notifications', { targets: [{ type: 'webhook' }] }),
        /required/,
    );
});

test('validateAppSettingValue rejects an oversized value (256KB cap)', () => {
    const huge = { targets: [{ name: 'x', type: 'webhook', url: 'u', events: new Array(20000).fill('recording.started') }] };
    assert.throws(() => validateAppSettingValue('notifications', huge), /value too large/);
});

test('appSettingRequiresRestart reflects the schema declarations (currently none require a restart)', () => {
    assert.equal(appSettingRequiresRestart('notifications'), false);
    assert.equal(appSettingRequiresRestart('metadata'), false);
    assert.equal(appSettingRequiresRestart('unknown-key'), false);
});

test('new reservation and recording ranges are enforced by the API', () => {
    for (const [section, field, min, max] of [
        ['reservation', 'tunerHandoffMaxTailLossSec', 0, 60],
        ['reservation', 'tunerHandoffEpgTimeoutMs', 100, 5000],
        ['reservation', 'allowedHeadLossSec', 0, 60],
        ['reservation', 'onAirReserveWindowMinutes', 10, 120],
        ['recording', 'eventRelayTimeToleranceMinutes', 5, 360],
        ['recording', 'undefinedDurationExtensionLeadSec', 5, 240],
    ]) {
        for (const value of [min, max, null]) assert.doesNotThrow(() =>
            validateAppSettingValue('config', { [section]: { [field]: value } }));
        for (const value of [min - 1, max + 1, '5', NaN]) assert.throws(() =>
            validateAppSettingValue('config', { [section]: { [field]: value } }));
    }
    assert.throws(() => validateAppSettingValue('config', { reservation: { samePriorityOrder: 'bad' } }));
    assert.doesNotThrow(() => validateAppSettingValue('config', { reservation: { samePriorityOrder: 'later' } }));
});

test('EPG取得制御の設定値と曜日配列を検証する',()=>{
    const validate=value=>validateAppSettingValue('config',{epgPolling:value});
    assert.doesNotThrow(()=>validate({periodicRefreshWeekdays:[0,1,6],periodicRefreshStartHour:22,periodicRefreshEndHour:3,requestTimeoutMs:1000}));
    for(const value of [{periodicRefreshWeekdays:[7]},{periodicRefreshWeekdays:['1']},{periodicRefreshStartHour:24},{fullRefreshRetrySec:9},{requestTimeoutMs:999}])
        assert.throws(()=>validate(value));
});

test('ストレージマーカー名と一時保存先切替設定を検証する',()=>{
    const valid={recorded:[{name:'NAS',path:'/nas',mountMarker:'.epgstation-volume'}],recording:{storageTmpMountMarker:'.local',storageTmpRequireCapacity:true,storageTmpFallbackEnabled:false}};
    assert.doesNotThrow(()=>validateAppSettingValue('config',valid));
    for(const invalid of [{recorded:[{mountMarker:'../bad'}]},{recording:{storageTmpMountMarker:123}},{recording:{storageTmpFallbackEnabled:'true'}}])
        assert.throws(()=>validateAppSettingValue('config',invalid));
});
