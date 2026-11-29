'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { toItemRow, toSupportValue, fingerprintItemRow } = require('../../dist/model/dlna/sync/DlnaCacheMapper');
const { planDlnaItemUpserts } = require('../../dist/model/dlna/sync/DlnaItemSyncPlanner');

const resource = (overrides = {}) => ({
    index: 1,
    url: 'http://192.168.10.3/rec/original.ts',
    protocolInfo: 'http-get:*:application/x-dtcp1:DLNA.ORG_PN=MPEG_TS_HD',
    isDtcp: true,
    isOriginal: true,
    isConverted: false,
    qualityLabel: 'DR',
    durationMs: 1800000,
    resolution: '1920x1080',
    videoCodec: 'MPEG2',
    bitrate: null,
    sizeBytes: 1000,
    cleartextSizeBytes: null,
    ...overrides,
});

// sidecar の DlnaItem の形 (新フィールドを持つ版)
const item = (overrides = {}) => ({
    kind: 'item',
    objectId: 'rec-1',
    referenceId: null,
    title: '番組',
    upnpClass: 'object.item.videoItem.videoBroadcast',
    date: '2026-11-01T20:00:00',
    durationMs: 1800000,
    writeStatus: 'WRITABLE',
    isBroadcast: false,
    isProtected: false,
    resources: [resource()],
    remainingCopies: { copyCount: 2, known: true, source: 'metadata' },
    isMoveSupported: true,
    isTransactionMoveSupported: false,
    moveSupport: { status: 'supported', source: 'protocol_info' },
    transactionMoveSupport: { status: 'unsupported', source: 'protocol_info' },
    ...overrides,
});

test('moveSupport / transactionMoveSupport の三値を metadata JSON へ保存し、旧 boolean も残す', () => {
    const row = toItemRow(1, '0', item());
    const meta = JSON.parse(row.metadata);
    assert.deepEqual(meta.moveSupport, { status: 'supported', source: 'protocol_info' });
    assert.deepEqual(meta.transactionMoveSupport, { status: 'unsupported', source: 'protocol_info' });
    assert.equal(meta.isMoveSupported, true, '旧フィールドは意味を変えず残す');
    assert.equal(meta.isTransactionMoveSupported, false);
});

test('機器が省略した Move 対応は unknown として保存する (false や unsupported に読み替えない)', () => {
    const omitted = item({
        isMoveSupported: false,
        isTransactionMoveSupported: false,
        moveSupport: { status: 'unknown', source: null },
        transactionMoveSupport: { status: 'unknown', source: null },
    });
    const meta = JSON.parse(toItemRow(1, '0', omitted).metadata);
    assert.deepEqual(meta.moveSupport, { status: 'unknown', source: null });
    assert.deepEqual(meta.transactionMoveSupport, { status: 'unknown', source: null });
});

test('旧 sidecar の応答 (新フィールド無し) は unknown として保存する', () => {
    const legacy = item();
    delete legacy.moveSupport;
    delete legacy.transactionMoveSupport;
    const meta = JSON.parse(toItemRow(1, '0', legacy).metadata);
    assert.deepEqual(meta.moveSupport, { status: 'unknown', source: null });
    assert.deepEqual(meta.transactionMoveSupport, { status: 'unknown', source: null });
    assert.equal(meta.isMoveSupported, true);
});

test('toSupportValue は三値以外を unknown にし、unknown の取得元は null にする', () => {
    assert.deepEqual(toSupportValue(undefined), { status: 'unknown', source: null });
    assert.deepEqual(toSupportValue(null), { status: 'unknown', source: null });
    assert.deepEqual(toSupportValue({ status: 'weird', source: 'x' }), { status: 'unknown', source: null });
    assert.deepEqual(toSupportValue({ status: 'unknown', source: 'protocol_info' }), { status: 'unknown', source: null });
    assert.deepEqual(toSupportValue({ status: 'unsupported', source: 'protocol_info' }), { status: 'unsupported', source: 'protocol_info' });
});

test('resources JSON に移動専用・版の種別を保存し、isConverted の不明は null のまま、index は 1 始まり', () => {
    const row = toItemRow(1, '0', item({
        resources: [
            resource({ index: 1, isMoveOnly: true, variantKind: 'main' }),
            resource({ index: 2, isOriginal: null, isConverted: null, isMoveOnly: null, variantKind: null }),
            resource({ index: 3, isOriginal: false, isConverted: true, isMoveOnly: false, variantKind: 'mobile' }),
        ],
    }));
    const saved = JSON.parse(row.resources);
    assert.deepEqual(saved.map(entry => entry.index), [1, 2, 3]);
    assert.equal(saved[0].isMoveOnly, true);
    assert.equal(saved[0].variantKind, 'main');
    assert.equal(saved[1].isConverted, null, '不明を false に潰さない');
    assert.equal(saved[1].isMoveOnly, null);
    assert.equal(saved[2].variantKind, 'mobile');
    assert.equal(saved[0].url, undefined, 'URL は保存しない');
});

test('旧 sidecar の resource (版の情報が無い) は isMoveOnly / variantKind を null で保存する', () => {
    const legacy = resource();
    delete legacy.isMoveOnly;
    delete legacy.variantKind;
    const saved = JSON.parse(toItemRow(1, '0', item({ resources: [legacy] })).resources);
    assert.equal(saved[0].isMoveOnly, null);
    assert.equal(saved[0].variantKind, null);
});

test('新形式の行は旧形式の行と指紋が変わる (再同期で新形式へ更新される)', () => {
    const legacy = item();
    delete legacy.moveSupport;
    delete legacy.transactionMoveSupport;
    const oldRow = toItemRow(1, '0', legacy);
    const newRow = toItemRow(1, '0', item());
    assert.notEqual(fingerprintItemRow(oldRow), fingerprintItemRow(newRow));
    // 同じ内容なら指紋は同じ (無駄な書き込みを増やさない)
    assert.equal(fingerprintItemRow(newRow), fingerprintItemRow(toItemRow(1, '0', item())));
});

test('移動専用の版が変わっただけでも指紋が変わる', () => {
    const before = toItemRow(1, '0', item({ resources: [resource({ isMoveOnly: false })] }));
    const after = toItemRow(1, '0', item({ resources: [resource({ isMoveOnly: true })] }));
    assert.notEqual(fingerprintItemRow(before), fingerprintItemRow(after));
});

test('再同期では旧形式の既存行が新形式の行で更新計画に入る (同じ内容なら書き込まない)', () => {
    const legacy = item();
    delete legacy.moveSupport;
    delete legacy.transactionMoveSupport;
    const existing = { ...toItemRow(1, '0', legacy), id: 10 };
    const plan = planDlnaItemUpserts([existing], [toItemRow(1, '0', item())]);
    assert.deepEqual(plan.unchangedIds, []);
    assert.equal(plan.updates.length, 1);
    assert.equal(plan.updates[0].id, 10);
    assert.equal(JSON.parse(plan.updates[0].row.metadata).moveSupport.status, 'supported');

    const again = planDlnaItemUpserts([{ ...toItemRow(1, '0', item()), id: 11 }], [toItemRow(1, '0', item())]);
    assert.deepEqual(again.unchangedIds, [11]);
    assert.equal(again.updates.length, 0);
});
