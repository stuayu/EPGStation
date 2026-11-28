'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { isFakeBackendConfiguration, transportStreamMetrics, firstDataSeconds } = require('../../tools/playback-harness/lib/failover-util');

test('failover 安全判定は登録 URL が指定された偽 Mirakurun 2 台と一致する場合だけ通す', () => {
    const entries = [{ displayUrl: 'http://127.0.0.1:41772/' }, { displayUrl: 'http://127.0.0.1:41773/' }];
    assert.equal(isFakeBackendConfiguration(entries, ['http://127.0.0.1:41772/', 'http://127.0.0.1:41773/']), true);
    assert.equal(isFakeBackendConfiguration(entries, ['http://127.0.0.1:41772/', 'http://127.0.0.1:41774/']), false);
    assert.equal(isFakeBackendConfiguration([], []), false);
});

test('TS 品質測定は長さの剰余と同期バイト不正数を返す', () => {
    const bytes = Buffer.alloc(188 * 2 + 3, 0xff);
    bytes[0] = 0x47;
    bytes[188] = 0;
    assert.deepEqual(transportStreamMetrics(bytes), { bytes: 379, mod188: 3, syncByteErrors: 1 });
});

test('最初のデータまでの時間は秒で、未受信なら null', () => {
    assert.equal(firstDataSeconds(1000, 3500), 2.5);
    assert.equal(firstDataSeconds(1000, null), null);
});
