'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const DlnaSyncModel = require('../../dist/model/dlna/sync/DlnaSyncModel').default;
const { DlnaSidecarError } = require('../../dist/model/dlna/sidecar/DlnaSidecarProtocol');

const protection = (copyCount, known = true) => JSON.stringify({ copyCount: known ? copyCount : null, known, source: known ? 'metadata' : '' });

const itemObject = (copies, overrides = {}) => ({
    kind: 'item',
    objectId: 'rec1',
    parentId: 'folder1',
    referenceId: null,
    title: '番組',
    upnpClass: 'object.item.videoItem',
    date: '2026-12-01T20:00:00',
    durationMs: 1800000,
    writeStatus: null,
    isBroadcast: false,
    isProtected: false,
    resources: [],
    remainingCopies: copies === null ? { copyCount: null, known: false, source: '' } : { copyCount: copies, known: true, source: 'metadata' },
    ...overrides,
});

function setup({ enabled = true, running = true, metadata = () => ({ object: itemObject(2) }), rowProtection = protection(3) } = {}) {
    const calls = [];
    const updated = [];
    const existing = {
        id: 7, deviceId: 1, objectId: 'rec1', parentId: 'folder1', kind: 'item', title: '番組', upnpClass: 'object.item.videoItem',
        metadata: '{}', protection: rowProtection, resources: '[]', durationSec: 1800, startAt: null, channelName: null,
        lastSeenSyncId: 55, stale: false,
    };
    const sidecar = {
        restartCount: 0,
        isRunning: () => running,
        async call(method, params, options) {
            calls.push({ method, params, options });
            const value = metadata();
            if (value instanceof Error) throw value;
            return value;
        },
    };
    const db = {
        async findDeviceById(id) { return id === 1 ? { id: 1, location: 'http://10.0.0.1/desc.xml' } : null; },
        async findItemsByObjectIds(deviceId, ids) { return ids.includes('rec1') && deviceId === 1 ? [existing] : []; },
        async updateItems(rows) { updated.push(...rows); for (const row of rows) Object.assign(existing, row); },
    };
    const model = new DlnaSyncModel({ getConfig: () => ({ dlna: { enabled } }) }, sidecar, db, { async getActiveCredentialsEnv() { return null; } }, null, { getLogger: () => ({ system: { warn() {}, info() {}, error() {} } }) });
    // 同期の起動 (start) を通さずに sidecar が動いている状態にする
    model.started = true;
    return { model, calls, updated, existing };
}

test('残りコピー回数が減っていれば取り直して保存し、変化を知らせる', async () => {
    const s = setup();
    const result = await s.model.refreshItem(1, 'rec1');
    assert.deepEqual(result, { status: 'refreshed', changed: true, copyCountBefore: 3, copyCountAfter: 2 });
    assert.equal(s.calls.length, 1);
    assert.equal(s.calls[0].method, 'getMetadata');
    assert.equal(s.calls[0].params.withChapters, false);
    assert.equal(s.updated.length, 1);
    assert.equal(s.updated[0].id, 7);
    assert.equal(JSON.parse(s.updated[0].protection).copyCount, 2);
    // 同期 id は変えず、古い扱い (stale) にしない
    assert.equal(s.updated[0].lastSeenSyncId, 55);
    assert.equal(s.updated[0].stale, false);
    assert.equal(s.updated[0].parentId, 'folder1');
});

test('回数が同じなら変化なし。内容が同じ 2 回目は書き込まない', async () => {
    const s = setup({ metadata: () => ({ object: itemObject(3) }) });
    // 1 回目は保存済みの行 (メタデータが空) と内容が違うため書き換わるが、回数は同じ
    assert.deepEqual(await s.model.refreshItem(1, 'rec1'), { status: 'refreshed', changed: false, copyCountBefore: 3, copyCountAfter: 3 });
    const writes = s.updated.length;
    // 内容が同じなら書き込みを省く
    assert.deepEqual(await s.model.refreshItem(1, 'rec1'), { status: 'refreshed', changed: false, copyCountBefore: 3, copyCountAfter: 3 });
    assert.equal(s.updated.length, writes);
});

test('不明は 0 と区別する (3 → 不明は変化、不明 → 不明は変化なし、0 は 0 として保存する)', async () => {
    const toUnknown = setup({ metadata: () => ({ object: itemObject(null) }) });
    assert.deepEqual(await toUnknown.model.refreshItem(1, 'rec1'), { status: 'refreshed', changed: true, copyCountBefore: 3, copyCountAfter: null });
    assert.equal(JSON.parse(toUnknown.updated[0].protection).known, false);

    const stillUnknown = setup({ rowProtection: protection(null, false), metadata: () => ({ object: itemObject(null) }) });
    assert.equal((await stillUnknown.model.refreshItem(1, 'rec1')).changed, false);

    const toZero = setup({ metadata: () => ({ object: itemObject(0) }) });
    assert.deepEqual(await toZero.model.refreshItem(1, 'rec1'), { status: 'refreshed', changed: true, copyCountBefore: 3, copyCountAfter: 0 });
    assert.deepEqual(JSON.parse(toZero.updated[0].protection), { copyCount: 0, known: true, source: 'metadata' });
});

test('機器の失敗・録画の消失・無効・sidecar 停止は unavailable で、保存内容を書き換えない', async () => {
    const cases = {
        'sidecar 失敗': setup({ metadata: () => new DlnaSidecarError('DLNA_ERROR', 'x') }),
        '汎用の失敗': setup({ metadata: () => new Error('http://10.0.0.1/secret') }),
        '録画でなくなった': setup({ metadata: () => ({ object: { kind: 'container', objectId: 'rec1', parentId: 'f', title: 't', childCount: 0 } }) }),
        '応答が空': setup({ metadata: () => ({ object: null }) }),
        '無効': setup({ enabled: false }),
        'sidecar 停止': setup({ running: false }),
    };
    for (const [name, s] of Object.entries(cases)) {
        const result = await s.model.refreshItem(1, 'rec1');
        assert.equal(result.status, 'unavailable', name);
        assert.equal(result.changed, false, name);
        assert.equal(s.updated.length, 0, name);
    }
    // 無効・停止のときは機器へ問い合わせない
    assert.equal(cases['無効'].calls.length, 0);
    assert.equal(cases['sidecar 停止'].calls.length, 0);
});

test('機器や項目が保存に無ければ unavailable で、機器へ問い合わせない', async () => {
    const s = setup();
    assert.equal((await s.model.refreshItem(2, 'rec1')).status, 'unavailable');
    assert.equal((await s.model.refreshItem(1, 'other')).status, 'unavailable');
    assert.equal(s.calls.length, 0);
});
