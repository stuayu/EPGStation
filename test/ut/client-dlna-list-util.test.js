'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { loadClientTs } = require('../support/clientTsLoader');

const itemUtil = loadClientTs(path.resolve(__dirname, '../../client/src/util/DlnaItemUtil.ts'));
const listUtil = loadClientTs(path.resolve(__dirname, '../../client/src/util/DlnaListUtil.ts'));

const resource = (index, isOriginal, sizeBytes = 100) => ({
    index,
    protocolInfo: '',
    isDtcp: false,
    isOriginal,
    isConverted: isOriginal === false,
    qualityLabel: 'DR',
    durationMs: null,
    resolution: null,
    videoCodec: null,
    bitrate: null,
    sizeBytes,
    cleartextSizeBytes: null,
});

// 並べ替え・選択に必要な項目だけを持つ行を作る
const row = (objectId, title, options = {}) =>
    itemUtil.parseDlnaItem({
        id: 0,
        deviceId: 1,
        objectId,
        parentId: '0',
        kind: options.kind ?? 'item',
        title,
        upnpClass: null,
        metadata: {
            isBroadcast: options.isBroadcast ?? false,
            isProtected: false,
            isMoveSupported: options.isMoveSupported ?? true,
            writeStatus: null,
        },
        protection: options.copyCount === undefined ? null : { copyCount: options.copyCount, known: options.copyCount !== null, source: 'metadata' },
        resources: options.resources ?? [resource(1, true, options.size ?? 100)],
        durationSec: null,
        startAt: options.startAt ?? null,
        channelName: null,
        updatedAt: 0,
        lastSeenSyncId: 0,
        stale: false,
    });

test('検索は全角半角・大文字小文字・空白の差を無視し、空の検索語は全件を返す', () => {
    const items = [row('a', 'ＮＨＫスペシャル ＡＢＣ'), row('b', 'ニュース'), row('c', 'nhk news')];
    assert.deepEqual(listUtil.filterDlnaItems(items, '').map(item => item.objectId), ['a', 'b', 'c']);
    assert.deepEqual(listUtil.filterDlnaItems(items, 'nhk').map(item => item.objectId), ['a', 'c']);
    assert.deepEqual(listUtil.filterDlnaItems(items, 'abc').map(item => item.objectId), ['a']);
    assert.deepEqual(listUtil.filterDlnaItems(items, '  ニュース  ').map(item => item.objectId), ['b']);
});

test('並べ替えはフォルダを常に先頭にし、値が無い行は向きに関係なく末尾へ回す', () => {
    const items = [
        row('f', 'フォルダ', { kind: 'container' }),
        row('t1', 'い', { startAt: 200 }),
        row('t2', 'あ', { startAt: null }),
        row('t3', 'う', { startAt: 100 }),
    ];
    assert.deepEqual(listUtil.sortDlnaItems(items, 'date', 'asc').map(item => item.objectId), ['f', 't3', 't1', 't2']);
    assert.deepEqual(listUtil.sortDlnaItems(items, 'date', 'desc').map(item => item.objectId), ['f', 't1', 't3', 't2']);
    assert.deepEqual(listUtil.sortDlnaItems(items, 'title', 'asc').map(item => item.objectId), ['f', 't2', 't1', 't3']);
});

test('残りコピー回数の並べ替えは不明 (null) を末尾に回す', () => {
    const items = [row('a', 'a', { copyCount: 3 }), row('b', 'b', { copyCount: null }), row('c', 'c', { copyCount: 0 })];
    assert.deepEqual(listUtil.sortDlnaItems(items, 'copy', 'asc').map(item => item.objectId), ['c', 'a', 'b']);
    assert.deepEqual(listUtil.sortDlnaItems(items, 'copy', 'desc').map(item => item.objectId), ['a', 'c', 'b']);
});

test('サイズの並べ替えは既定のリソース (原本) のサイズで比べる', () => {
    const items = [
        row('a', 'a', { resources: [resource(1, false, 900), resource(2, true, 100)] }),
        row('b', 'b', { resources: [resource(1, true, 500)] }),
    ];
    assert.deepEqual(listUtil.sortDlnaItems(items, 'size', 'asc').map(item => item.objectId), ['a', 'b']);
});

test('1 件の選択は移動できない録画を拒否し、理由を返す (選択は変えない)', () => {
    const ok = row('ok', '録画');
    const broadcast = row('bc', '放送', { isBroadcast: true });

    const first = listUtil.toggleSelectedItem([], ok);
    assert.equal(first.reason, null);
    assert.deepEqual(first.selected.map(item => item.objectId), ['ok']);

    const rejected = listUtil.toggleSelectedItem(first.selected, broadcast);
    assert.match(rejected.reason, /放送/u);
    assert.deepEqual(rejected.selected.map(item => item.objectId), ['ok']);

    const removed = listUtil.toggleSelectedItem(first.selected, ok);
    assert.deepEqual(removed.selected, []);
});

test('全選択は表示中の移動できる録画だけを足し、既存の選択は残す', () => {
    const rows = [
        row('f', 'フォルダ', { kind: 'container' }),
        row('a', 'a'),
        row('b', 'b', { isBroadcast: true }),
        row('c', 'c'),
    ];
    const existing = [row('z', '別フォルダで選んだもの')];
    const selected = listUtil.selectAllMovable(existing, rows);
    assert.deepEqual(selected.map(item => item.objectId), ['z', 'a', 'c']);
    assert.equal(listUtil.countMovable(rows), 2);
});
