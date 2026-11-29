'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const DlnaSyncModel = require('../../dist/model/dlna/sync/DlnaSyncModel').default;

function setup({ browseError = false, linkError = false } = {}) {
    const calls = [];
    const warnings = [];
    const sidecar = {
        async call() {
            if (browseError) throw new Error('browse failed');
            return { objects: [], numberReturned: 0, totalMatches: 0, updateId: null };
        },
    };
    const db = {
        async findDeviceById(id) {
            return { id, location: 'http://example.invalid' };
        },
        async findItemsByObjectIds() {
            return [];
        },
        async insertItems() {},
        async updateItems() {},
        async markItemsSeen() {},
        async markItemsStaleExcept() {},
        async updateDeviceSyncedAt() {},
        async countItems() {
            return 0;
        },
    };
    const linker = {
        async linkDevice(id) {
            calls.push(id);
            if (linkError) throw new Error('link failed');
        },
    };
    const logger = {
        getLogger() {
            return {
                system: {
                    warn(message) {
                        warnings.push(message);
                    },
                },
            };
        },
    };
    const model = new DlnaSyncModel(
        { getConfig: () => ({ dlna: { enabled: true } }) },
        sidecar,
        db,
        {},
        linker,
        logger,
    );
    return { model, calls, warnings };
}

test('同期成功後に対象機器のシリーズ紐付けを実行する', async () => {
    const { model, calls } = setup();
    assert.equal((await model.syncDevice(42)).status, 'completed');
    assert.deepEqual(calls, [42]);
});

test('同期失敗時はシリーズ紐付けを実行しない', async () => {
    const { model, calls } = setup({ browseError: true });
    assert.equal((await model.syncDevice(42)).status, 'failed');
    assert.deepEqual(calls, []);
});

test('シリーズ紐付け失敗を警告し同期は成功のままにする', async () => {
    const { model, calls, warnings } = setup({ linkError: true });
    assert.equal((await model.syncDevice(42)).status, 'completed');
    assert.deepEqual(calls, [42]);
    assert.equal(warnings.length, 1);
});
