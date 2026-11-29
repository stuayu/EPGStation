'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const DlnaSyncModel = require('../../dist/model/dlna/sync/DlnaSyncModel').default;

function setup(enabled = true) {
    const devices = [];
    const items = [];
    const calls = [];
    let pages = {};
    const sidecar = {
        restartCount: 0, running: false,
        start(option) { this.running = true; calls.push(['start', option]); },
        async stop() { this.running = false; calls.push(['stop']); },
        isRunning() { return this.running; },
        async call(method, params) {
            calls.push([method, params]);
            if (method === 'ping') return { protocolVersion: 1, pydtcpipVersion: '1' };
            if (method === 'discover') return { devices: [] };
            if (method === 'browse') {
                const value = pages[params.objectId];
                if (value instanceof Error) throw value;
                return value || { objects: [], numberReturned: 0, totalMatches: 0, updateId: null };
            }
            throw Error(method);
        },
    };
    const db = {
        async findDevices() { return devices; },
        async markDevicesOfflineExcept() {},
        async findDeviceById(id) { return devices.find(d => d.id === id) || null; },
        async findItemsByObjectIds(id, ids) { return items.filter(i => i.deviceId === id && ids.includes(i.objectId)); },
        async insertItems(rows) { for (const row of rows) { row.id = items.length + 1; items.push(row); } },
        async updateItems(rows) { for (const row of rows) Object.assign(items.find(i => i.id === row.id), row); },
        async markItemsSeen(ids, syncId) { for (const row of items.filter(i => ids.includes(i.id))) Object.assign(row, { lastSeenSyncId: syncId, stale: false }); },
        async markItemsStaleExcept(id, syncId) { for (const row of items.filter(i => i.deviceId === id && i.lastSeenSyncId !== syncId)) row.stale = true; },
        async updateDeviceSyncedAt() {},
        async countItems(id, stale) { return items.filter(i => i.deviceId === id && i.stale === stale).length; },
    };
    const model = new DlnaSyncModel({ getConfig: () => ({ dlna: { enabled } }) }, sidecar, db, { async getActiveCredentialsEnv() { return null; } });
    return { model, sidecar, devices, items, calls, setPages(value) { pages = value; } };
}
const folder = (id, title = id) => ({ kind: 'container', objectId: id, parentId: '0', title, childCount: 0 });
const page = objects => ({ objects, numberReturned: objects.length, totalMatches: objects.length, updateId: null });

test('無効時は起動せず状態を返し操作を拒否する', async () => {
    const s = setup(false);
    await s.model.start();
    assert.equal((await s.model.getStatus()).state, 'disabled');
    await assert.rejects(s.model.discoverNow(), /DLNA_DISABLED/);
    await assert.rejects(s.model.syncDevice(1), /DLNA_DISABLED/);
    await s.model.stop();
    assert.equal(s.calls.length, 0);
});

test('完全同期は差分を反映し消えた項目のみ stale にする', async () => {
    const s = setup();
    s.devices.push({ id: 1, location: 'http://example/' });
    s.setPages({ 0: page([folder('a'), folder('b')]) });
    let result = await s.model.syncDevice(1);
    assert.equal(result.status, 'completed');
    assert.equal(result.addedCount, 2);
    s.setPages({ 0: page([folder('a', 'changed')]) });
    result = await s.model.syncDevice(1);
    assert.equal(result.updatedCount, 1);
    assert.equal(result.staleCount, 1);
    assert.equal(s.items.find(i => i.objectId === 'a').title, 'changed');
    assert.equal(s.items.find(i => i.objectId === 'b').stale, true);
});

test('browse 失敗および階層上限では stale を変更しない', async () => {
    const s = setup();
    s.devices.push({ id: 1, location: 'http://example/' });
    s.items.push({ id: 1, deviceId: 1, objectId: 'old', stale: false, lastSeenSyncId: 0 });
    s.setPages({ 0: new Error('offline') });
    assert.equal((await s.model.syncDevice(1)).status, 'failed');
    assert.equal(s.items[0].stale, false);
    const pages = { 0: page([folder('1')]) };
    for (let i = 1; i < 34; i++) pages[String(i)] = page([folder(String(i + 1))]);
    s.setPages(pages);
    const result = await s.model.syncDevice(1);
    assert.equal(result.reason, 'DEPTH_LIMIT');
    assert.equal(result.truncated, true);
    assert.equal(s.items[0].stale, false);
});

test('有効時は sidecar を指定ディレクトリで起動して停止する', async () => {
    const s = setup();
    await s.model.start();
    assert.equal(s.calls[0][0], 'start');
    assert.deepEqual(s.calls[0][1].args, ['-m', 'epgstation_dlna_sidecar']);
    assert.equal((await s.model.getStatus()).state, 'running');
    await s.model.stop();
    assert.equal(s.sidecar.running, false);
});
