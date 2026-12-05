'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { Readable } = require('node:stream');
const TsPacketNormalizer = require('../../dist/util/TsPacketNormalizer').default;

/** 188 バイトの TS パケット (識別用に payload へ通し番号を入れる) */
const packet = n => {
    const buf = Buffer.alloc(188, 0xff);
    buf[0] = 0x47;
    buf[1] = 0x01;
    buf[2] = 0x00;
    buf[3] = 0x10 | (n & 0x0f);
    buf.writeUInt32BE(n, 4);
    return buf;
};
/** BDAV (先頭 4 バイトの時刻 + 188 バイト) */
const bdav = n => Buffer.concat([Buffer.from([0xaa, 0xbb, 0xcc, n & 0xff]), packet(n)]);

const run = async (chunks) => {
    const out = [];
    const normalizer = new TsPacketNormalizer();
    Readable.from(chunks, { objectMode: false }).pipe(normalizer);
    for await (const c of normalizer) out.push(c);
    return Buffer.concat(out);
};
/** 任意の位置で刻んだチャンク列 */
const slice = (buf, size) => {
    const parts = [];
    for (let i = 0; i < buf.length; i += size) parts.push(buf.subarray(i, i + size));
    return parts;
};

test('192 バイト (BDAV) は、先頭 4 バイトを外した 188 バイトのパケットになる (チャンクの切れ目に依らない)', async () => {
    const count = 40;
    const input = Buffer.concat(Array.from({ length: count }, (_, i) => bdav(i)));
    const expected = Buffer.concat(Array.from({ length: count }, (_, i) => packet(i)));
    for (const size of [192, 1000, 7, 4096, input.length]) {
        assert.deepEqual(await run(slice(input, size)), expected, `chunk ${size}`);
    }
});

test('188 バイトの入力は変えずに通す', async () => {
    const input = Buffer.concat(Array.from({ length: 40 }, (_, i) => packet(i)));
    assert.deepEqual(await run(slice(input, 500)), input);
});

test('先頭にごみがあっても同期位置を見つけ、以降を 188 バイトにそろえる', async () => {
    const body = Buffer.concat(Array.from({ length: 40 }, (_, i) => bdav(i)));
    const input = Buffer.concat([Buffer.from([1, 2, 3, 4, 5, 6, 7]), body]);
    const out = await run(slice(input, 300));
    assert.equal(out.length % 188, 0);
    assert.deepEqual(out.subarray(out.length - 188), packet(39));
});

test('途中で同期が崩れても、次の同期から続ける', async () => {
    const a = Buffer.concat(Array.from({ length: 30 }, (_, i) => bdav(i)));
    const b = Buffer.concat(Array.from({ length: 30 }, (_, i) => bdav(100 + i)));
    const out = await run(slice(Buffer.concat([a, Buffer.from([9, 9, 9]), b]), 400));
    assert.equal(out.length % 188, 0);
    assert.deepEqual(out.subarray(0, 188), packet(0));
    assert.deepEqual(out.subarray(out.length - 188), packet(129));
});

test('TS でないデータは、壊さずそのまま通す (判定できる量を超えたとき)', async () => {
    const input = Buffer.alloc(100 * 1024, 0x55);
    assert.deepEqual(await run(slice(input, 65536)), input);
});

test('短い入力 (判定できない) は終端で、そのまま流す', async () => {
    const input = Buffer.from('hello');
    assert.deepEqual(await run([input]), input);
});
