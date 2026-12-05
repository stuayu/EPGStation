'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/native/NativeSubtitleCueStore.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const { NativeSubtitleCueStore, parseId3PrivPayload, decodeBase64, extractPrivPayloads } = loaded.exports;

const bytes = (...values) => Uint8Array.from(values);
const cue = (start, end, tag = 1) => ({ start, end, data: bytes(tag) });

test('ID3 PRIV の中身を owner と private data に分ける', () => {
    const payload = Uint8Array.from([...Buffer.from('aribb24.js'), 0, 0x80, 0xff, 0x01]);
    const parsed = parseId3PrivPayload(payload);
    assert.equal(parsed.owner, 'aribb24.js');
    assert.deepEqual([...parsed.data], [0x80, 0xff, 0x01]);
    assert.equal(parseId3PrivPayload(Uint8Array.from([0x61, 0x62])), null);
    assert.deepEqual([...parseId3PrivPayload(Uint8Array.from([0x61, 0])).data], []);
});

test('base64 を戻す。不正な文字列は null', () => {
    assert.deepEqual([...decodeBase64(Buffer.from([1, 2, 3, 250]).toString('base64'))], [1, 2, 3, 250]);
    assert.equal(decodeBase64('%%%'), null);
});

test('再生時刻に合う字幕だけを返し、範囲外は null', () => {
    const store = new NativeSubtitleCueStore();
    store.add(cue(10, 15, 1));
    store.add(cue(20, 25, 2));
    assert.equal(store.activeAt(9.9), null);
    assert.equal(store.activeAt(10).data[0], 1);
    assert.equal(store.activeAt(15).data[0], 1);
    assert.equal(store.activeAt(17), null);
    assert.equal(store.activeAt(22).data[0], 2);
});

test('表示時間が重なるときは開始が新しい字幕を使う。同じ開始時刻の再送は置き換える', () => {
    const store = new NativeSubtitleCueStore();
    store.add(cue(10, 30, 1));
    store.add(cue(20, 25, 2));
    assert.equal(store.activeAt(22).data[0], 2);
    assert.equal(store.activeAt(28).data[0], 1);
    store.add(cue(20, 25, 9));
    assert.equal(store.size, 2);
    assert.equal(store.activeAt(22).data[0], 9);
});

test('古い字幕と上限を超えた分を捨てる。不正な字幕は受け付けない', () => {
    const store = new NativeSubtitleCueStore();
    store.add(cue(0, 5));
    store.add(cue(100, 105));
    store.prune(100);
    assert.equal(store.size, 1);
    store.add({ start: Number.NaN, end: 1, data: bytes(1) });
    store.add({ start: 5, end: 1, data: bytes(1) });
    assert.equal(store.size, 1);
    for (let i = 0; i < NativeSubtitleCueStore.MAX_CUES + 20; i++) store.add(cue(200 + i, 201 + i));
    assert.equal(store.size, NativeSubtitleCueStore.MAX_CUES);
    store.clear();
    assert.equal(store.size, 0);
});

function id3Tag(frames) {
    const body = Buffer.concat(frames.map(([name, payload]) => {
        const size = payload.length;
        const header = Buffer.from([...Buffer.from(name), (size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f, 0, 0]);
        return Buffer.concat([header, Buffer.from(payload)]);
    }));
    const n = body.length;
    return Uint8Array.from(Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, (n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]), body]));
}

test('ID3 タグ全体からは PRIV フレームの中身だけを取り出し、PRIV そのものはそのまま返す', () => {
    const priv1 = Uint8Array.from([...Buffer.from('aribb24.js'), 0, 0x80, 1, 2]);
    const priv2 = Uint8Array.from([...Buffer.from('other'), 0, 9]);
    const tag = id3Tag([['TXXX', [0, 65, 0, 66]], ['PRIV', priv1], ['PRIV', priv2]]);
    const found = extractPrivPayloads(tag);
    assert.equal(found.length, 2);
    assert.deepEqual([...found[0]], [...priv1]);
    assert.deepEqual([...found[1]], [...priv2]);
    assert.deepEqual([...extractPrivPayloads(priv1)[0]], [...priv1]);
    assert.deepEqual(extractPrivPayloads(Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0])), []);
});

test('字幕の枠は、映像枠の中に 16:9 で収まる範囲へ中央寄せする', () => {
    const { fitSubtitleBox } = loaded.exports;
    const portrait = fitSubtitleBox(1000, 2000);
    assert.deepEqual([portrait.left, portrait.width, Math.round(portrait.height)], [0, 1000, 563]);
    assert.equal(Math.round(portrait.top), 719);
    const landscape = fitSubtitleBox(2000, 1000);
    assert.deepEqual([landscape.top, Math.round(landscape.width), landscape.height], [0, 1778, 1000]);
});
