'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { Readable } = require('node:stream');
const RecordingSourceLeaseManager = require('../../dist/model/operator/recording/RecordingSourceLeaseManager').default;

test('2 秒分の BS4K 相当データが詰まっても共有枝は失敗しない', async () => {
    const manager = new RecordingSourceLeaseManager();
    const payload = Buffer.alloc(8 * 1024 * 1024, 0x47);
    const source = new Readable({ read() {} });
    const [active, stalled] = await Promise.all([
        manager.acquire(1, async () => source),
        manager.acquire(1, async () => source),
    ]);
    let receivedBytes = 0;
    active.stream.on('data', chunk => (receivedBytes += chunk.length));
    stalled.stream.on('error', () => {});
    for (let offset = 0; offset < payload.length; offset += 16 * 1024) {
        source.push(payload.subarray(offset, offset + 16 * 1024));
        await new Promise(resolve => setImmediate(resolve));
    }
    source.push(null);
    const completed = await new Promise(resolve => {
        const timeout = setTimeout(() => resolve(false), 3000);
        active.stream.once('end', () => {
            clearTimeout(timeout);
            resolve(true);
        });
    });
    source.destroy();
    assert.equal(completed, true, '停止枝が共有上流の終了を止めない');
    assert.equal(receivedBytes, payload.length);
    assert.equal(stalled.stream.destroyed, false);
    active.release();
    stalled.release();
});

test('初回データ期限付きで開いた上流は、期限までに chunk が来ないと失敗し stream を閉じる', async () => {
    const manager = new RecordingSourceLeaseManager();
    const { PassThrough } = require('node:stream');
    const silent = new PassThrough();
    await assert.rejects(manager.acquire(9, async () => silent, 'priority:1:decode:true:backend:a', undefined, 50), error => {
        // 期限は接続と初回データの合計。数字は接続後の残り時間なので、接続にかかった分だけ 50 より小さくなる
        const remaining = Number(/NoDataWithin(\d+)ms/.exec(error.message)?.[1]);
        assert.ok(remaining >= 1 && remaining <= 50, error.message);
        return true;
    });
    assert.equal(silent.destroyed, true);
});

test('初回データ期限付きで開いた上流は、最初に届いた chunk を最初の枝へ失わずに渡す', async () => {
    const manager = new RecordingSourceLeaseManager();
    const { PassThrough } = require('node:stream');
    const source = new PassThrough();
    setImmediate(() => { source.write(Buffer.from([0x47, 1])); source.write(Buffer.from([0x47, 2])); });
    const lease = await manager.acquire(10, async () => source, 'priority:1:decode:true:backend:a', undefined, 1000);
    const received = [];
    lease.stream.on('data', chunk => received.push(...chunk));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(received, [0x47, 1, 0x47, 2]);
    lease.release();
    source.destroy();
});

test('compatibilityKey が違う (別バックエンドの) 上流は共有しない', async () => {
    const manager = new RecordingSourceLeaseManager();
    const { PassThrough } = require('node:stream');
    const opened = [];
    const open = name => async () => { const s = new PassThrough(); opened.push(name); return s; };
    const a = await manager.acquire(11, open('default'), 'priority:1:decode:true:backend:default');
    const b = await manager.acquire(11, open('standby'), 'priority:1:decode:true:backend:standby');
    const again = await manager.acquire(11, open('again'), 'priority:1:decode:true:backend:default');
    assert.deepEqual(opened, ['default', 'standby']);
    assert.notEqual(a.stream, b.stream);
    a.release(); b.release(); again.release();
});
