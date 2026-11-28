'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { toItemRow, toChannelNameColumn } = require('../../dist/model/dlna/sync/DlnaCacheMapper');

const recording = (overrides = {}) => ({
    kind: 'item',
    objectId: 'rec-1',
    referenceId: null,
    title: '番組',
    upnpClass: 'object.item.videoItem.videoBroadcast',
    date: '2026-11-01T20:00:00',
    durationMs: 1800000,
    writeStatus: null,
    isBroadcast: true,
    isProtected: false,
    resources: [],
    remainingCopies: { copyCount: null, known: false, source: '' },
    isMoveSupported: false,
    isTransactionMoveSupported: false,
    ...overrides,
});

test('放送局名は sidecar が返した upnp:channelName をそのまま保存する (前後の空白は除く)', () => {
    const row = toItemRow(1, '0', recording({ channelName: ' NHK総合 ' }));
    assert.equal(row.channelName, 'NHK総合');
});

test('放送局名が無い・空白だけのときは null のまま (推測で埋めない)', () => {
    assert.equal(toItemRow(1, '0', recording()).channelName, null, 'sidecar が送らない現行の形');
    assert.equal(toItemRow(1, '0', recording({ channelName: '   ' })).channelName, null);
    assert.equal(toChannelNameColumn(undefined), null);
    assert.equal(toChannelNameColumn(42), null, '文字列以外は採らない');
});

test('フォルダの行には放送局名を入れない', () => {
    const row = toItemRow(1, '0', { kind: 'container', objectId: 'dir', parentId: '0', title: 'フォルダ', childCount: 3 });
    assert.equal(row.kind, 'container');
    assert.equal(row.channelName, null);
});
