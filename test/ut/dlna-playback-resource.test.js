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
    model.credentialsConfigured = true;
    return { model, device, item, object, resource, sidecar };
}

test('保護ビットの有無で拒否しない (非保護は HTTP 中継の ok)', async () => {
    const s = setup();
    assert.equal((await s.model.getPlaybackResource(1, 2, 1)).status, 'ok');
    // 項目の isProtected は見ない (書き込み保護は再生と無関係)
    for (const value of [true, null, undefined]) {
        s.object.isProtected = value;
        assert.equal((await s.model.getPlaybackResource(1, 2, 1)).status, 'ok');
    }
});

test('DTCP-IP の版は保護を理由に拒否せず dtcp (sidecar 経由の復号) を返し、機器 URL を返さない', async () => {
    const s = setup();
    s.resource.isDtcp = true;
    s.resource.protocolInfo = 'http-get:*:application/x-dtcp1:DLNA.ORG_CI=0';
    s.resource.url = 'http://10.0.0.1/dtcp-url';
    s.resource.sizeBytes = 999;
    const result = await s.model.getPlaybackResource(1, 2, 1);
    assert.deepEqual(result, {
        status: 'dtcp',
        isDtcp: true,
        resourceIndex: 1,
        mimeType: 'application/x-dtcp1',
        sizeBytes: 999,
    });
    assert.equal(JSON.stringify(result).includes('dtcp-url'), false);
});

test('DTCP-IP の版の MIME 型は CONTENTFORMAT の動画型を返す (配信の Content-Type と画面の再生方式の根拠)', async () => {
    const s = setup();
    s.resource.isDtcp = true;
    s.resource.protocolInfo = 'http-get:*:application/x-dtcp1;DTCP1HOST=192.168.0.97;DTCP1PORT=60010;CONTENTFORMAT="video/vnd.dlna.mpeg-tts":DLNA.ORG_OP=10';
    const result = await s.model.getPlaybackResource(1, 2, 1);
    assert.equal(result.status, 'dtcp');
    assert.equal(result.mimeType, 'video/vnd.dlna.mpeg-tts');
    // 機器の IP・ポートは MIME 型として返さない
    assert.equal(JSON.stringify(result).includes('192.168'), false);
});

test('DTCP-IP でも認証情報が無ければ conflict (保護を理由にした拒否ではない)', async () => {
    const s = setup();
    s.model.credentialsConfigured = false;
    s.resource.isDtcp = true;
    s.resource.protocolInfo = 'http-get:*:application/x-dtcp1:*';
    assert.equal((await s.model.getPlaybackResource(1, 2, 1)).status, 'conflict');
});

test('DTCP2 など DTCP-IP 以外の保護方式は conflict (DTCP-IP と同一視しない)', async () => {
    const s = setup();
    for (const value of ['http-get:*:application/x-dtcp2:*', 'DTCP', 'http-get:*:video/mp2t:DTCP.COM_FLAGS=x']) {
        s.resource.isDtcp = false;
        s.resource.protocolInfo = value;
        const expected = value.includes('COM_FLAGS') ? 'ok' : 'conflict';
        assert.equal((await s.model.getPlaybackResource(1, 2, 1)).status, expected, value);
    }
});

test('移動専用の版と存在しない版は notFound (再生候補に含めない)', async () => {
    const s = setup();
    s.resource.isMoveOnly = true;
    assert.equal((await s.model.getPlaybackResource(1, 2, 1)).status, 'notFound');
    s.resource.isMoveOnly = false;
    assert.equal((await s.model.getPlaybackResource(1, 2, 2)).status, 'notFound');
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

test('機器がオフラインのときは sidecar に問い合わせない', async () => {
    const s = setup();
    let calls = 0;
    s.sidecar.call = async () => {
        calls++;
        return { object: s.object };
    };
    s.device.online = false;
    assert.equal((await s.model.getPlaybackResource(1, 2, 1)).status, 'conflict');
    assert.equal(calls, 0);
});

test('getPlaybackTarget は DTCP の版だけ接続先を返し、非 DTCP は notDtcp', async () => {
    const s = setup();
    assert.deepEqual(await s.model.getPlaybackTarget(1, 2, 1), {
        status: 'notDtcp',
    });
    s.resource.isDtcp = true;
    s.resource.protocolInfo = 'http-get:*:application/x-dtcp1:*';
    assert.deepEqual(await s.model.getPlaybackTarget(1, 2, 1), {
        status: 'dtcp',
        location: 'http://10.0.0.1/device',
        objectId: 'abc',
        resourceIndex: 1,
    });
    s.sidecar.call = async () => {
        throw new Error('boom');
    };
    assert.deepEqual(await s.model.getPlaybackTarget(1, 2, 1), { status: 'unavailable' });
});

test('再生可否 API の状態は機器・項目・sidecar の状態に従い、未検証機種でも候補を出す', async () => {
    const s = setup();
    // 未検証の機種 (profile の unverified は参考情報であり、再生の判定には使わない)
    s.device.profile = 'generic';
    s.device.capabilities = JSON.stringify({ unverified: true });
    const available = await s.model.getPlaybackAvailability(1, 2);
    assert.equal(available.status, 'available');
    assert.equal(available.resources.length, 1);
    assert.equal(available.resources[0].index, 1);

    assert.equal(await s.model.getPlaybackAvailability(2, 2), null, '機器が無ければ null');
    assert.equal(await s.model.getPlaybackAvailability(1, 9), null, '項目が無ければ null');
    s.item.stale = true;
    assert.equal((await s.model.getPlaybackAvailability(1, 2)).status, 'stale');
    s.item.stale = false;
    s.device.online = false;
    assert.equal((await s.model.getPlaybackAvailability(1, 2)).status, 'device-offline');
    s.device.online = true;
    s.sidecar.isRunning = () => false;
    assert.equal((await s.model.getPlaybackAvailability(1, 2)).status, 'sidecar-unavailable');
    s.sidecar.isRunning = () => true;
    s.sidecar.call = async () => {
        throw new Error('http://10.0.0.1/secret');
    };
    const failed = await s.model.getPlaybackAvailability(1, 2);
    assert.equal(failed.status, 'sidecar-unavailable');
    assert.equal(JSON.stringify(failed).includes('secret'), false);
});

test('再生可否 API は move-only を除外し、DTCP-IP を available にしない', async () => {
    const s = setup();
    s.object.resources = [
        { ...s.resource, index: 1, isMoveOnly: true },
        { ...s.resource, index: 2, isDtcp: true, protocolInfo: 'http-get:*:application/x-dtcp1:*' },
    ];
    const result = await s.model.getPlaybackAvailability(1, 2);
    assert.equal(result.status, 'unconfirmed');
    assert.deepEqual(result.resources.map(r => r.index), [2]);
    assert.equal(result.resources[0].isDtcp, true);
    assert.equal(result.resources[0].isMoveOnly, false);
});

test('旧 sidecar の応答 (新しいキーが無い) は不明として扱い、候補からは落とさない', async () => {
    const s = setup();
    s.object.resources = [{ index: 1, url: 'http://10.0.0.1/a', isDtcp: false, protocolInfo: 'http-get:*:video/mp2t:*' }];
    const result = await s.model.getPlaybackAvailability(1, 2);
    assert.equal(result.status, 'available');
    assert.equal(result.resources[0].isOriginal, null);
    assert.equal(result.resources[0].isConverted, null);
    assert.equal(result.resources[0].supportsTimeSeek, false);
});
