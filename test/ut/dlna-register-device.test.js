'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const DlnaSyncModel = require('../../dist/model/dlna/sync/DlnaSyncModel').default;
const { isValidDeviceLocation } = require('../../dist/model/dlna/sync/DlnaSyncModel');
const { DlnaSidecarError } = require('../../dist/model/dlna/sidecar/DlnaSidecarProtocol');

const dlnaDevice = (udn, location, overrides = {}) => ({
    location,
    udn,
    friendlyName: `機器 ${udn}`,
    manufacturer: 'M',
    modelName: 'MODEL',
    modelNumber: null,
    profile: { name: 'generic', unverified: false },
    ...overrides,
});

function setup({ enabled = true, running = true, discovered = [], describe = null, stored = [] } = {}) {
    const calls = [];
    const devices = stored.map((device, index) => ({ id: index + 1, online: true, lastSeenAt: 1, ...device }));
    const offlineMarks = [];
    const sidecar = {
        restartCount: 0,
        isRunning: () => running,
        async call(method, params) {
            calls.push({ method, params });
            if (method === 'discover') return { devices: discovered };
            if (method === 'describe') {
                const value = describe === null ? { device: dlnaDevice('uuid:new', params.location) } : describe(params);
                if (value instanceof Error) throw value;
                return value;
            }
            throw new Error(method);
        },
    };
    const db = {
        // 本物の DB と同じく、読んだ行は保存済みの行とは別のオブジェクト
        async findDevices() { return devices.map(device => ({ ...device })); },
        async findDeviceByUdn(udn) {
            const found = devices.find(device => device.udn === udn);
            return found === undefined ? null : { ...found };
        },
        async saveDevice(row) {
            const found = row.id === undefined ? undefined : devices.find(device => device.id === row.id);
            if (found !== undefined) {
                Object.assign(found, row);
                return found;
            }
            row.id = devices.length + 1;
            devices.push(row);
            return row;
        },
        async markDevicesOfflineExcept(ids) {
            offlineMarks.push([...ids]);
            for (const device of devices) if (!ids.includes(device.id)) device.online = false;
        },
    };
    const model = new DlnaSyncModel({ getConfig: () => ({ dlna: { enabled } }) }, sidecar, db, { async getActiveCredentialsEnv() { return null; } }, null, { getLogger: () => ({ system: { warn() {}, info() {}, error() {} } }) });
    return { model, calls, devices, offlineMarks };
}

test('isValidDeviceLocation: http/https でホストがあり、認証情報を含まない URL だけ通す', () => {
    for (const ok of ['http://192.168.0.20:8080/desc.xml', 'https://nas.local/device.xml', 'http://[fe80::1]/d.xml']) {
        assert.equal(isValidDeviceLocation(ok), true, ok);
    }
    for (const bad of ['', 'ftp://192.168.0.1/x', 'file:///etc/passwd', 'javascript:alert(1)', 'http://user:pass@192.168.0.1/x', 'http://:80/x', 'not a url', 'http://192.168.0.1/' + 'a'.repeat(2100), null, undefined, 123, {}]) {
        assert.equal(isValidDeviceLocation(bad), false, String(bad).slice(0, 40));
    }
});

test('登録: 機器記述を取得できたら新規に保存し、オンラインにする', async () => {
    const s = setup();
    const result = await s.model.registerDevice('http://192.168.0.20:8080/desc.xml');
    assert.deepEqual(result, { deviceId: 1, created: true });
    assert.equal(s.devices.length, 1);
    assert.equal(s.devices[0].udn, 'uuid:new');
    assert.equal(s.devices[0].online, true);
    assert.equal(s.devices[0].location, 'http://192.168.0.20:8080/desc.xml');
    assert.deepEqual(s.calls.map(c => c.method), ['describe']);
});

test('登録: UDN が同じ機器は重複させず、場所などを更新する', async () => {
    const s = setup({
        stored: [{ udn: 'uuid:new', friendlyName: '古い名前', location: 'http://192.168.0.5/old.xml', manufacturer: 'M', modelName: 'MODEL', modelNumber: null, profile: 'generic', capabilities: '{}', online: false }],
    });
    const result = await s.model.registerDevice('http://192.168.0.20:8080/desc.xml');
    assert.deepEqual(result, { deviceId: 1, created: false });
    assert.equal(s.devices.length, 1);
    assert.equal(s.devices[0].location, 'http://192.168.0.20:8080/desc.xml');
    assert.equal(s.devices[0].online, true);
});

test('登録: 不正な URL は sidecar に問い合わせず拒否する', async () => {
    const s = setup();
    for (const bad of ['', 'ftp://192.168.0.1/x', 'http://user:pw@192.168.0.1/x', 'x'.repeat(10)]) {
        await assert.rejects(s.model.registerDevice(bad), { message: 'INVALID_LOCATION' }, bad);
    }
    assert.equal(s.calls.length, 0);
    assert.equal(s.devices.length, 0);
});

test('登録: DLNA 無効・sidecar 停止は問い合わせない', async () => {
    const disabled = setup({ enabled: false });
    await assert.rejects(disabled.model.registerDevice('http://192.168.0.20/d.xml'), { message: 'DLNA_DISABLED' });
    const stopped = setup({ running: false });
    await assert.rejects(stopped.model.registerDevice('http://192.168.0.20/d.xml'), { message: 'SIDECAR_UNAVAILABLE' });
    assert.equal(disabled.calls.length + stopped.calls.length, 0);
});

test('登録: 私的アドレス以外は LOCATION_NOT_ALLOWED、届かない・不正な応答は理由だけ返し、機器 URL を含めない', async () => {
    const notAllowed = setup({ describe: () => new DlnaSidecarError('URL_NOT_ALLOWED', 'x') });
    await assert.rejects(notAllowed.model.registerDevice('http://8.8.8.8/d.xml'), { message: 'LOCATION_NOT_ALLOWED' });

    const unreachable = setup({ describe: () => new Error('connect ECONNREFUSED http://192.168.0.20/secret') });
    await assert.rejects(unreachable.model.registerDevice('http://192.168.0.20/d.xml'), error => {
        assert.equal(error.message, 'DEVICE_UNREACHABLE');
        assert.doesNotMatch(error.message, /192\.168|secret/);
        return true;
    });

    const badUdn = setup({ describe: params => ({ device: dlnaDevice('', params.location) }) });
    await assert.rejects(badUdn.model.registerDevice('http://192.168.0.20/d.xml'), { message: 'INVALID_UDN' });
    const longUdn = setup({ describe: params => ({ device: dlnaDevice('u'.repeat(200), params.location) }) });
    await assert.rejects(longUdn.model.registerDevice('http://192.168.0.20/d.xml'), { message: 'INVALID_UDN' });
    for (const s of [notAllowed, unreachable, badUdn, longUdn]) assert.equal(s.devices.length, 0);
});

test('定期探索: SSDP に応答しなくても機器記述に届く機器 (手動登録) はオンラインのまま', async () => {
    const manual = { udn: 'uuid:manual', location: 'http://192.168.0.30/desc.xml', friendlyName: '手動', manufacturer: null, modelName: null, modelNumber: null, profile: 'generic', capabilities: '{}' };
    const s = setup({
        stored: [manual],
        discovered: [],
        describe: params => ({ device: dlnaDevice('uuid:manual', params.location) }),
    });
    const result = await s.model.discoverNow();
    assert.equal(s.devices[0].online, true);
    assert.equal(result.offlineCount, 0);
    assert.deepEqual(s.offlineMarks, [[1]]);
    assert.ok(s.devices[0].lastSeenAt > 1, '最終応答時刻を更新する');
});

test('定期探索: 届かない機器・別の機器に入れ替わった場所はオフラインにする', async () => {
    const base = { friendlyName: 'x', manufacturer: null, modelName: null, modelNumber: null, profile: 'generic', capabilities: '{}' };
    const s = setup({
        stored: [
            { ...base, udn: 'uuid:gone', location: 'http://192.168.0.31/desc.xml' },
            { ...base, udn: 'uuid:swapped', location: 'http://192.168.0.32/desc.xml' },
            { ...base, udn: 'uuid:alive', location: 'http://192.168.0.33/desc.xml' },
        ],
        describe: params => {
            if (params.location.includes('.31/')) return new DlnaSidecarError('DLNA_ERROR', 'timeout');
            if (params.location.includes('.32/')) return { device: dlnaDevice('uuid:other', params.location) };
            return { device: dlnaDevice('uuid:alive', params.location) };
        },
    });
    const result = await s.model.discoverNow();
    assert.deepEqual(s.devices.map(d => [d.udn, d.online]), [['uuid:gone', false], ['uuid:swapped', false], ['uuid:alive', true]]);
    assert.equal(result.offlineCount, 2);
});

test('定期探索: すでにオフラインの機器には到達確認をしない', async () => {
    const s = setup({
        stored: [{ udn: 'uuid:off', location: 'http://192.168.0.40/d.xml', friendlyName: 'x', manufacturer: null, modelName: null, modelNumber: null, profile: 'generic', capabilities: '{}', online: false }],
    });
    await s.model.discoverNow();
    assert.deepEqual(s.calls.map(c => c.method), ['discover']);
});
