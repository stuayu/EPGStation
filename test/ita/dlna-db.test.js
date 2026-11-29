'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { DataSource } = require('typeorm');
const ExternalDevice = require('../../dist/db/entities/ExternalDevice').default;
const ExternalItem = require('../../dist/db/entities/ExternalItem').default;
const DlnaDB = require('../../dist/model/db/DlnaDB').default;
const { AddDlnaExternal1794000000000 } = require('../../dist/db/migrations/sqlite/1794000000000-AddDlnaExternal');
const { AddDlnaExternal1794000020000 } = require('../../dist/db/migrations/mysql/1794000020000-AddDlnaExternal');

test('MySQL migration は外部キーを作成し、削除時に先に外部キーを解除する', async () => {
    const statements = [];
    const runner = { query: async sql => statements.push(sql) };
    const migration = new AddDlnaExternal1794000020000();
    await migration.up(runner);
    assert.equal(statements.length, 3);
    assert.match(statements[2], /FOREIGN KEY.*REFERENCES `external_device`/);
    statements.length = 0;
    await migration.down(runner);
    assert.match(statements[0], /DROP FOREIGN KEY/);
    assert.match(statements[1], /DROP TABLE `external_item`/);
    assert.match(statements[2], /DROP TABLE `external_device`/);
});

test('DLNA migration は SQLite で up/down/up でき、制約と既定値が機能する', async () => {
    const source = await new DataSource({ type: 'better-sqlite3', database: ':memory:' }).initialize();
    const runner = source.createQueryRunner();
    const migration = new AddDlnaExternal1794000000000();
    try {
        await migration.up(runner);
        await runner.query("INSERT INTO external_device (udn, friendlyName, location, profile, capabilities, createdAt, updatedAt) VALUES ('uuid:1', 'recorder', 'http://host', 'generic', '{}', 1, 1)");
        assert.equal((await runner.query('SELECT online FROM external_device'))[0].online, 0);
        await assert.rejects(runner.query("INSERT INTO external_device (udn, friendlyName, location, profile, capabilities, createdAt, updatedAt) VALUES ('uuid:1', 'x', 'x', 'x', '{}', 1, 1)"));
        await runner.query("INSERT INTO external_item (deviceId, objectId, parentId, kind, title, metadata, resources, lastSeenSyncId, updatedAt) VALUES (1, 'a', '0', 'item', 'A', '{}', '[]', 1, 1)");
        assert.equal((await runner.query('SELECT stale FROM external_item'))[0].stale, 0);
        await assert.rejects(runner.query("INSERT INTO external_item (deviceId, objectId, parentId, kind, title, metadata, resources, lastSeenSyncId, updatedAt) VALUES (1, 'a', '0', 'item', 'A', '{}', '[]', 1, 1)"));
        await assert.rejects(runner.query("INSERT INTO external_item (deviceId, objectId, parentId, kind, title, metadata, resources, lastSeenSyncId, updatedAt) VALUES (99, 'x', '0', 'item', 'X', '{}', '[]', 1, 1)"));
        await migration.down(runner);
        assert.deepEqual(await runner.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'external_%'"), []);
        await migration.up(runner);
    } finally {
        await runner.release();
        await source.destroy();
    }
});

test('DLNA DB は機器とアイテムを保持し、同期済み以外だけ stale にする', async () => {
    const source = await new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [ExternalDevice, ExternalItem] }).initialize();
    const runner = source.createQueryRunner();
    await new AddDlnaExternal1794000000000().up(runner);
    const db = new DlnaDB({ getConnection: async () => source });
    try {
        const device = await db.saveDevice(Object.assign(new ExternalDevice(), { udn: 'uuid:1', friendlyName: 'R', location: 'url', profile: 'generic', capabilities: '{}', online: true, createdAt: 1, updatedAt: 1 }));
        assert.equal((await db.findDeviceById(device.id)).udn, 'uuid:1');
        assert.equal((await db.findDeviceByUdn('uuid:1')).id, device.id);
        assert.equal((await db.findDevices()).length, 1);
        const item = (id, syncId) => Object.assign(new ExternalItem(), { deviceId: device.id, objectId: id, parentId: '0', kind: 'item', title: id, metadata: '{}', resources: '[]', lastSeenSyncId: syncId, updatedAt: 1 });
        await db.insertItems([item('a', 1), item('b', 1)]);
        let rows = await db.findItemsByObjectIds(device.id, ['a', 'b']);
        await db.markItemsSeen([rows.find(row => row.objectId === 'a').id], 2);
        await db.markItemsStaleExcept(device.id, 2);
        assert.equal(await db.countItems(device.id, true), 1);
        assert.equal((await db.findItemPage(device.id, '0', 0, 1)).total, 2);
        rows = await db.findItemsByObjectIds(device.id, ['b']);
        rows[0].title = 'changed';
        await db.updateItems(rows);
        assert.equal((await db.findItemsByObjectIds(device.id, ['b']))[0].title, 'changed');
        await db.updateDeviceSyncedAt(device.id, 3);
        await db.markDevicesOfflineExcept([], 4);
        const saved = await db.findDeviceById(device.id);
        assert.equal(saved.lastSyncedAt, 3);
        assert.equal(saved.online, false);
        assert.equal(await db.countItems(device.id, null), 2);
    } finally {
        await runner.release();
        await source.destroy();
    }
});
