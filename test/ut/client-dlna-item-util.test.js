'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { loadClientTs } = require('../support/clientTsLoader');

const util = loadClientTs(path.resolve(__dirname, '../../client/src/util/DlnaItemUtil.ts'));

// サーバの API (api.d.ts の DlnaItem) と同じ形の 1 件を作る
const rawItem = (overrides = {}) => ({
    id: 1,
    deviceId: 2,
    objectId: 'obj-1',
    parentId: '0',
    kind: 'item',
    title: 'テスト番組',
    upnpClass: 'object.item.videoItem',
    metadata: { referenceId: null, date: '2026-11-20', writeStatus: 'WRITABLE', isBroadcast: false, isProtected: false, isMoveSupported: true, isTransactionMoveSupported: false, moveSupport: { status: 'supported', source: 'protocol_info' }, transactionMoveSupport: { status: 'unknown', source: null } },
    protection: { copyCount: 2, known: true, source: 'metadata' },
    resources: [
        { index: 1, protocolInfo: 'x', isDtcp: true, isOriginal: true, isConverted: false, qualityLabel: 'DR', durationMs: 1800000, resolution: null, videoCodec: null, bitrate: null, sizeBytes: 900000000, cleartextSizeBytes: null },
        { index: 2, protocolInfo: 'x', isDtcp: false, isOriginal: false, isConverted: true, qualityLabel: 'HD', durationMs: 1800000, resolution: null, videoCodec: null, bitrate: null, sizeBytes: 300000000, cleartextSizeBytes: null },
    ],
    durationSec: 1800,
    startAt: null,
    channelName: null,
    updatedAt: 1,
    lastSeenSyncId: 1,
    stale: false,
    ...overrides,
});

test('コピー制御は残数・不可・不明・未取得を別の表示にする (0 を不明や無制限に読み替えない)', () => {
    assert.deepEqual(util.formatCopyControl({ copyCount: 3, known: true, source: 'metadata' }), { kind: 'count', label: '残 3 回' });
    assert.equal(util.formatCopyControl({ copyCount: 0, known: true, source: 'metadata' }).kind, 'none');
    assert.match(util.formatCopyControl({ copyCount: 0, known: true, source: 'metadata' }).label, /コピー不可/u);
    assert.equal(util.formatCopyControl({ copyCount: null, known: true, source: '' }).kind, 'unknown');
    assert.equal(util.formatCopyControl({ copyCount: null, known: true, source: '' }).label, '不明');
    assert.equal(util.formatCopyControl(null).kind, 'absent');
    assert.equal(util.formatCopyControl(null).label, '未取得');
});

test('保存された残数 JSON は known が false なら copyCount を読まない', () => {
    const parsed = util.parseCopyProtection({ copyCount: 5, known: false, source: '' });
    assert.deepEqual(parsed, { copyCount: null, known: false, source: '' });
    assert.equal(util.parseCopyProtection('not-an-object'), null);
});

test('API の 1 件を画面用の形へ変換し、形の崩れた metadata は安全側に倒す', () => {
    const view = util.parseDlnaItem(rawItem());
    assert.equal(view.kind, 'item');
    assert.equal(view.metadata.isMoveSupported, true);
    assert.equal(view.resources.length, 2);
    assert.equal(view.resources[0].isOriginal, true);

    const broken = util.parseDlnaItem(rawItem({ metadata: 'broken', resources: [{ index: 0 }, 'x'] }));
    assert.equal(broken.metadata.moveSupport.status, 'unknown', '読めない Move 対応は unknown (非対応とは区別する)');
    assert.equal(broken.resources.length, 0, '添字 1 未満のリソースは捨てる');
});

test('移動できない理由: フォルダ・放送・保護・未対応・原本なしをそれぞれ区別する', () => {
    assert.equal(util.getMoveBlockReason(util.parseDlnaItem(rawItem())), null);
    assert.match(util.getMoveBlockReason(util.parseDlnaItem(rawItem({ kind: 'container' }))), /フォルダ/u);
    assert.match(util.getMoveBlockReason(util.parseDlnaItem(rawItem({ metadata: { isBroadcast: true } }))), /放送/u);
    assert.match(util.getMoveBlockReason(util.parseDlnaItem(rawItem({ metadata: { writeStatus: 'PROTECTED', isMoveSupported: true } }))), /保護/u);
    assert.match(util.getMoveBlockReason(util.parseDlnaItem(rawItem({ metadata: { moveSupport: { status: 'unsupported', source: 'protocol_info' } } }))), /移動に対応していません/u);
    const onlyConverted = rawItem({
        resources: [{ index: 1, isOriginal: false, isDtcp: false, isConverted: true, qualityLabel: 'HD', protocolInfo: '', durationMs: null, resolution: null, videoCodec: null, bitrate: null, sizeBytes: null, cleartextSizeBytes: null }],
    });
    assert.match(util.getMoveBlockReason(util.parseDlnaItem(onlyConverted)), /原本画質/u);
});

test('Move 対応が unknown (機器が広告しない・旧キャッシュ) なら移動を止めない (未検証機種の自動判定はしない)', () => {
    const unknownItem = util.parseDlnaItem(rawItem({ metadata: { moveSupport: { status: 'unknown', source: null } } }));
    assert.equal(util.getMoveBlockReason(unknownItem), null);
    // 旧キャッシュ: 新キーが無く旧 boolean の false だけがある場合も unknown として通す
    const legacyFalse = util.parseDlnaItem(rawItem({ metadata: { isMoveSupported: false } }));
    assert.equal(legacyFalse.metadata.moveSupport.status, 'unknown', '旧 boolean の false を unsupported と推定しない');
    assert.equal(util.getMoveBlockReason(legacyFalse), null);
});

test('Move 対応の三値を読む: 形が崩れたものと旧 boolean は unknown、保存された値はそのまま読む', () => {
    assert.deepEqual(util.parseSupportValue(undefined), { status: 'unknown', source: null });
    assert.deepEqual(util.parseSupportValue('supported'), { status: 'unknown', source: null });
    assert.deepEqual(util.parseSupportValue({ status: 'bogus', source: 'x' }), { status: 'unknown', source: null });
    assert.deepEqual(util.parseSupportValue({ status: 'supported', source: 'protocol_info' }), { status: 'supported', source: 'protocol_info' });
    assert.deepEqual(util.parseSupportValue({ status: 'unsupported', source: 'protocol_info' }), { status: 'unsupported', source: 'protocol_info' });
    const legacy = util.parseItemMetadata({ isMoveSupported: true, isTransactionMoveSupported: false });
    assert.equal(legacy.moveSupport.status, 'unknown', '旧キャッシュの true も supported とは読まない');
    assert.equal(legacy.transactionMoveSupport.status, 'unknown');
});

test('移動対応の表示文言は三値を区別する (unknown を非対応と書かない)', () => {
    assert.equal(util.describeMoveSupport({ status: 'supported', source: 'protocol_info' }), '移動対応');
    assert.equal(util.describeMoveSupport({ status: 'unsupported', source: 'protocol_info' }), '移動非対応');
    assert.match(util.describeMoveSupport({ status: 'unknown', source: null }), /不明/u);
});

test('配信リソースの移動専用・版の種別を読む。版の情報が無い旧キャッシュは null、isConverted の null は false', () => {
    const base = { index: 1, protocolInfo: '', isDtcp: false, isOriginal: true, qualityLabel: 'DR', durationMs: null, resolution: null, videoCodec: null, bitrate: null, sizeBytes: null, cleartextSizeBytes: null };
    const [moveOnly, legacy, unknownConverted] = util.parseResources([
        { ...base, isConverted: false, isMoveOnly: true, variantKind: 'main' },
        { ...base, index: 2, isOriginal: false, isConverted: true },
        { ...base, index: 3, isConverted: null, isMoveOnly: null, variantKind: null },
    ]);
    assert.equal(moveOnly.isMoveOnly, true);
    assert.equal(moveOnly.variantKind, 'main');
    assert.equal(legacy.isMoveOnly, null);
    assert.equal(legacy.variantKind, null);
    assert.equal(unknownConverted.isConverted, false);
    assert.equal(unknownConverted.isMoveOnly, null);
    assert.equal(util.describeDlnaResource(moveOnly), '1. DR (原本 ・移動専用)');
    assert.equal(util.describeDlnaResource(legacy), '2. DR (変換版)');
});

test('既定のリソースは原本を優先し、無ければ先頭、リソースが無ければ null', () => {
    const view = util.parseDlnaItem(rawItem());
    assert.equal(util.getDefaultResourceIndex(view), 1);
    const noOriginal = util.parseDlnaItem(rawItem({ resources: [{ index: 3, isOriginal: null, isDtcp: false, isConverted: false, qualityLabel: null, protocolInfo: '', durationMs: null, resolution: null, videoCodec: null, bitrate: null, sizeBytes: null, cleartextSizeBytes: null }] }));
    assert.equal(util.getDefaultResourceIndex(noOriginal), 3);
    assert.equal(util.getDefaultResourceIndex(util.parseDlnaItem(rawItem({ resources: [] }))), null);
});

test('リソースの選択肢は原本・変換版・原本か不明を区別して 1 始まりの添字を出す', () => {
    const view = util.parseDlnaItem(rawItem());
    assert.equal(util.describeDlnaResource(view.resources[0]), '1. DR (原本 ・保護)');
    assert.equal(util.describeDlnaResource(view.resources[1]), '2. HD (変換版)');
    const unknown = { ...view.resources[1], isOriginal: null, isConverted: false, isDtcp: false, qualityLabel: null };
    assert.equal(util.describeDlnaResource(unknown), '2. 画質不明 (原本か不明)');
});

test('長さは時:分:秒、不明は —、放送日時は時刻が無ければ日付だけを出す (推測しない)', () => {
    assert.equal(util.formatDurationLabel(1800), '30:00');
    assert.equal(util.formatDurationLabel(3725), '1:02:05');
    assert.equal(util.formatDurationLabel(null), '—');
    assert.equal(util.formatBroadcastStart(null, '2026-11-20'), '2026-11-20');
    assert.equal(util.formatBroadcastStart(null, null), '—');
    assert.notEqual(util.formatBroadcastStart(Date.UTC(2026, 10, 20, 10, 0), null), '—');
});

test('機器の未検証プロファイルは capabilities の profileUnverified で判定する', () => {
    assert.equal(util.isProfileUnverified({ capabilities: { profileUnverified: true } }), true);
    assert.equal(util.isProfileUnverified({ capabilities: {} }), false);
});
