'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const DlnaSyncModel = require('../../dist/model/dlna/sync/DlnaSyncModel').default;

function setup() {
    const device = { id: 1, online: true, location: 'http://10.0.0.1/device' };
    const item = { id: 2, deviceId: 1, kind: 'item', stale: false, objectId: 'abc' };
    const resource = {
        index: 1,
        url: 'http://10.0.0.1/private',
        isDtcp: false,
        protocolInfo: 'http-get:*:video/mp2t:*',
        sizeBytes: 123,
    };
    const object = { kind: 'item', isProtected: false, resources: [resource] };
    const sidecar = {
        isRunning: () => true,
        async call(method, args) {
            assert.equal(method, 'getMetadata');
            assert.equal(args.objectId, 'abc');
            return { object };
        },
    };
    const db = {
        async findDeviceById(id) {
            return id === 1 ? device : null;
        },
        async findItemById(id) {
            return id === 2 ? item : null;
        },
    };
    const model = new DlnaSyncModel({ getConfig: () => ({ dlna: { enabled: true } }) }, sidecar, db, {});
    return { model, device, item, object, resource, sidecar };
}

test('保護の明示的な否定が両方必要で DTCP protocolInfo も拒否する', async () => {
    const s = setup();
    assert.equal((await s.model.getPlaybackResource(1, 2, 1)).status, 'ok');
    for (const value of [true, null, undefined]) {
        s.object.isProtected = value;
        assert.equal((await s.model.getPlaybackResource(1, 2, 1)).status, 'protected');
    }
    s.object.isProtected = false;
    for (const value of [true, null, undefined]) {
        s.resource.isDtcp = value;
        assert.equal((await s.model.getPlaybackResource(1, 2, 1)).status, 'protected');
    }
    s.resource.isDtcp = false;
    for (const value of ['http-get:*:application/x-dtcp1:*', 'DTCP', undefined]) {
        s.resource.protocolInfo = value;
        assert.equal((await s.model.getPlaybackResource(1, 2, 1)).status, 'protected');
    }
});

test('機器・項目状態と例外を安全に扱う', async () => {
    const s = setup();
    assert.equal((await s.model.getPlaybackResource(2, 2, 1)).status, 'notFound');
    assert.equal((await s.model.getPlaybackResource(1, 2, 2)).status, 'notFound');
    s.item.stale = true;
    assert.equal((await s.model.getPlaybackResource(1, 2, 1)).status, 'conflict');
    s.item.stale = false;
    s.device.online = false;
    assert.equal((await s.model.getPlaybackResource(1, 2, 1)).status, 'conflict');
    s.device.online = true;
    s.sidecar.call = async () => {
        throw new Error('http://10.0.0.1/private');
    };
    assert.deepEqual(await s.model.getPlaybackResource(1, 2, 1), { status: 'unavailable' });
});

test('DLNA 無効または sidecar 停止は利用不可 (conflict = 409) として扱う', async () => {
    const s = setup();
    s.model.configuration = { getConfig: () => ({ dlna: { enabled: false } }) };
    assert.equal((await s.model.getPlaybackResource(1, 2, 1)).status, 'conflict');
    s.model.configuration = { getConfig: () => ({ dlna: { enabled: true } }) };
    s.sidecar.isRunning = () => false;
    assert.equal((await s.model.getPlaybackResource(1, 2, 1)).status, 'conflict');
});
