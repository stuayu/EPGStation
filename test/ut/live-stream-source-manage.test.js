'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { PassThrough } = require('node:stream');
const LiveStreamSourceManageModel = require('../../dist/model/service/stream/manager/LiveStreamSourceManageModel').default;
const LiveStreamBaseModel = require('../../dist/model/service/stream/base/LiveStreamBaseModel').default;

const logger = {
    getLogger: () => ({
        stream: { info: () => {}, debug: () => {}, warn: () => {} },
        system: { error: () => {} },
    }),
};

function makeManager(getServiceStream) {
    const mirakurun = { priority: 0, getServiceStream };

    return {
        manager: new LiveStreamSourceManageModel(logger, { getClient: () => mirakurun }, {
            selectForStream: (channelId, purpose) => {
                assert.equal(purpose, 'live');
                return [{ getServiceStream: req => {
                    assert.equal(req.channelId, channelId);
                    assert.equal(req.purpose, 'live');
                    assert.equal(req.decode, true);
                    return getServiceStream(req.channelId, req.decode, req.priority);
                } }];
            },
        }),
        mirakurun,
    };
}

function waitForData(stream) {
    return new Promise(resolve => stream.once('data', resolve));
}

test('ライブ上流の lease から実際の backendId を再生世代へ設定する', async () => {
    const upstream = new PassThrough();
    const attached = [];
    const instance = {
        processOption: { channelId: 123 },
        liveStreamSourceManageModel: { acquire: async () => ({ stream: upstream, getStats: () => ({ backendId: 'backup' }) }) },
        setPlaybackBackend: id => attached.push(id),
    };
    await LiveStreamBaseModel.prototype.setMirakurunStream.call(instance, { streamingPriority: 7 });
    assert.deepEqual(attached, ['backup']);
    upstream.destroy();
});

test('共有マネージャが無い旧経路でも優先度を引数で渡し共有クライアントを変更しない', async () => {
    const upstream = new PassThrough();
    let request;
    const client = { priority: 42, getServiceStream: async req => { request = req; return upstream; } };
    const instance = {
        processOption: { channelId: 123 },
        liveStreamSourceManageModel: undefined,
        mirakurunClientModel: { getClient: () => client },
        log: logger.getLogger(),
    };
    await LiveStreamBaseModel.prototype.setMirakurunStream.call(instance, { streamingPriority: 7 });
    assert.deepEqual(request, { id: 123, decode: true, priority: 7, signal: undefined });
    assert.equal(client.priority, 42);
    assert.equal(instance.stream, upstream);
    upstream.destroy();
});

test('同じ channelId のライブ受信は1本を複数の配信枝へ分岐する', async () => {
    const upstream = new PassThrough();
    let calls = 0;
    const { manager, mirakurun } = makeManager(async (id, decode, priority) => {
        assert.equal(id, 101);
        assert.equal(decode, true);
        assert.equal(priority, 7);
        calls++;

        return upstream;
    });

    const first = await manager.acquire(101, 7);
    const second = await manager.acquire(101, 7);
    const firstData = waitForData(first.stream);
    const secondData = waitForData(second.stream);
    upstream.write(Buffer.from('shared-ts'));

    assert.equal((await firstData).toString(), 'shared-ts');
    assert.equal((await secondData).toString(), 'shared-ts');
    assert.equal(calls, 1);
    assert.equal(mirakurun.priority, 0);

    first.release();
    first.release();
    assert.equal(upstream.destroyed, false);
    second.release();
    assert.equal(upstream.destroyed, true);
});

test('共有受信の開始中に参加した配信もMirakurun接続を共有する', async () => {
    let resolveStream;
    const opening = new Promise(resolve => {
        resolveStream = resolve;
    });
    const upstream = new PassThrough();
    let calls = 0;
    const { manager } = makeManager(async () => {
        calls++;

        return opening;
    });

    const firstPromise = manager.acquire(202, 3);
    const secondPromise = manager.acquire(202, 3);
    resolveStream(upstream);
    const [first, second] = await Promise.all([firstPromise, secondPromise]);

    assert.equal(calls, 1);
    first.release();
    second.release();
    assert.equal(upstream.destroyed, true);
});

test('channelId が違うライブ受信は共有せず、最後のleaseだけが上流を閉じる', async () => {
    const upstreams = new Map();
    let calls = 0;
    const { manager } = makeManager(async channelId => {
        calls++;
        const upstream = new PassThrough();
        upstreams.set(channelId, upstream);

        return upstream;
    });

    const first = await manager.acquire(301, 1);
    const second = await manager.acquire(302, 1);
    assert.equal(calls, 2);
    assert.notEqual(first.stream, second.stream);

    first.release();
    assert.equal(upstreams.get(301).destroyed, true);
    assert.equal(upstreams.get(302).destroyed, false);
    second.release();
    assert.equal(upstreams.get(302).destroyed, true);
});

test('Mirakurun接続失敗後は同じchannelIdを再試行できる', async () => {
    let calls = 0;
    const upstream = new PassThrough();
    const { manager } = makeManager(async () => {
        calls++;
        if (calls === 1) throw new Error('connect failed');

        return upstream;
    });

    await assert.rejects(manager.acquire(401, 1), /connect failed/);
    const lease = await manager.acquire(401, 1);
    assert.equal(calls, 2);
    lease.release();
});

test('共有上流の終了後は新しいMirakurun受信を開く', async () => {
    const upstreams = [];
    let calls = 0;
    const { manager } = makeManager(async () => {
        calls++;
        const upstream = new PassThrough();
        upstreams.push(upstream);

        return upstream;
    });

    const first = await manager.acquire(501, 1);
    upstreams[0].end();
    await new Promise(resolve => upstreams[0].once('close', resolve));
    first.release();

    const second = await manager.acquire(501, 1);
    assert.equal(calls, 2);
    second.release();
});

test('5秒間データのない共有上流には新しい視聴を相乗りさせない', async () => {
    const originalNow = Date.now;
    let now = 100000;
    Date.now = () => now;
    const upstreams = [];
    const { manager } = makeManager(async () => {
        const stream = new PassThrough();
        upstreams.push(stream);
        return stream;
    });
    try {
        const first = await manager.acquire(502, 1);
        first.stream.resume();
        upstreams[0].write(Buffer.from('ts'));
        now += 4999;
        const shared = await manager.acquire(502, 1);
        assert.equal(upstreams.length, 1);
        now += 1;
        const replacement = await manager.acquire(502, 1);
        assert.equal(upstreams.length, 2);
        assert.equal(upstreams[0].destroyed, true);
        assert.match(first.getStats().disconnectReason, /stalled/);
        assert.match(shared.getStats().disconnectReason, /stalled/);
        first.release();
        shared.release();
        replacement.release();
    } finally {
        Date.now = originalNow;
        for (const stream of upstreams) stream.destroy();
    }
});

test('初回データ前も5秒後の新規視聴は停止中の上流を再利用しない', async () => {
    const originalNow = Date.now;
    let now = 100000;
    Date.now = () => now;
    const upstreams = [];
    const { manager } = makeManager(async () => {
        const stream = new PassThrough();
        upstreams.push(stream);
        return stream;
    });
    try {
        const first = await manager.acquire(503, 1);
        now += 5000;
        const second = await manager.acquire(503, 1);
        assert.equal(upstreams.length, 2);
        assert.equal(upstreams[0].destroyed, true);
        first.release();
        second.release();
    } finally {
        Date.now = originalNow;
        for (const stream of upstreams) stream.destroy();
    }
});

test('停滞枝だけが上限超過で異常終了し、上流と速い枝は全データを流し続ける', async t => {
    let now = 100000;
    t.mock.method(Date, 'now', () => now);
    const upstream = new PassThrough();
    const { manager } = makeManager(async () => upstream);
    const slow = await manager.acquire(601, 1);
    const fast = await manager.acquire(601, 1);
    const errors = [];
    slow.stream.on('error', err => errors.push(err));
    let received = 0;
    fast.stream.on('data', chunk => {
        assert.ok(chunk.every(byte => byte === 0x47));
        received += chunk.length;
    });

    // 188 byte 単位の chunk を 34 MiB 以上送り、停滞枝を意図的に詰まらせる。
    const chunk = Buffer.alloc(188 * 350, 0x47);
    const count = 550;
    try {
        for (let i = 0; i < count; i++) {
            now += 100;
            upstream.write(chunk);
            await new Promise(resolve => setImmediate(resolve));
        }
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(slow.stream.destroyed, true, '停滞枝は破棄される');
        assert.equal(errors.length, 1, '正常 EOF ではなくエラーを通知する');
        assert.match(errors[0].message, /buffer limit/i);
        assert.equal(received, chunk.length * count, '速い枝は全データを受信する');
        assert.equal(upstream.destroyed, false, '速い枝が残る間は上流を閉じない');
        const stats = slow.getStats();
        assert.ok(stats.sentBytes > 0);
        assert.ok(stats.maxQueuedBytes > 31 * 1024 * 1024);
        assert.ok(stats.disconnectReason);
        fast.release();
        assert.equal(upstream.destroyed, true, '最後の lease の解放で上流を閉じる');
    } finally {
        slow.release();
        fast.release();
        upstream.destroy();
    }
});

test('上流終了時に滞留中の枝も順序どおり全データを受信してから終了する', { timeout: 5000 }, async () => {
    const upstream = new PassThrough();
    const { manager } = makeManager(async () => upstream);
    const lease = await manager.acquire(602, 1);
    const chunks = Array.from({ length: 30 }, (_, i) => Buffer.alloc(188 * 200, i));
    try {
        for (const chunk of chunks) {
            upstream.write(chunk);
            await new Promise(resolve => setImmediate(resolve));
        }
        upstream.end();
        await new Promise(resolve => setImmediate(resolve));
        const actual = [];
        for await (const chunk of lease.stream) actual.push(chunk);
        assert.deepEqual(Buffer.concat(actual), Buffer.concat(chunks));
    } finally {
        lease.release();
        upstream.destroy();
    }
});

test('停滞が解消するとキューを順番に送出し統計も更新される', { timeout: 5000 }, async () => {
    const upstream = new PassThrough();
    const { manager } = makeManager(async () => upstream);
    const lease = await manager.acquire(604, 1);
    const chunks = Array.from({ length: 10 }, (_, i) => Buffer.alloc(188 * 200, i));
    try {
        for (const chunk of chunks) {
            upstream.write(chunk);
            await new Promise(resolve => setImmediate(resolve));
        }
        const before = lease.getStats();
        assert.ok(before.queuedBytes > 0);
        assert.ok(before.maxQueuedBytes >= before.queuedBytes);
        const received = [];
        let receivedBytes = 0;
        await new Promise((resolve, reject) => {
            lease.stream.on('error', reject);
            lease.stream.on('data', chunk => {
                received.push(chunk);
                receivedBytes += chunk.length;
                if (receivedBytes === 376000) resolve();
            });
        });
        assert.deepEqual(Buffer.concat(received), Buffer.concat(chunks));
        const after = lease.getStats();
        assert.equal(after.sentBytes, 376000);
        assert.equal(after.queuedBytes, 0);
        assert.ok(after.maxQueuedBytes >= before.queuedBytes);
        assert.equal(after.disconnectReason, null);
    } finally {
        lease.release();
        upstream.destroy();
    }
});

test('枝が外部から破棄されたら lease を解放し最後の枝なら上流も閉じる', async () => {
    const upstream = new PassThrough();
    const { manager } = makeManager(async () => upstream);
    const first = await manager.acquire(603, 1);
    const second = await manager.acquire(603, 1);
    try {
        const firstClosed = new Promise(resolve => first.stream.once('close', resolve));
        first.stream.destroy();
        await firstClosed;
        assert.equal(upstream.destroyed, false);
        const secondClosed = new Promise(resolve => second.stream.once('close', resolve));
        second.stream.destroy();
        await secondClosed;
        assert.equal(upstream.destroyed, true);
    } finally {
        first.release();
        second.release();
        upstream.destroy();
    }
});

test('上流レートの直近5秒平均から枝の上限を求め、最小と最大を守る', () => {
    const { calculateLiveSourceBufferLimit } = require('../../dist/model/service/stream/manager/LiveStreamSourceManageModel');
    const mib = 1024 * 1024;
    assert.equal(calculateLiveSourceBufferLimit([], 10000), 32 * mib);
    assert.equal(calculateLiveSourceBufferLimit([{ time: 6000, bytes: 5 * mib }], 10000), 32 * mib);
    assert.equal(calculateLiveSourceBufferLimit([{ time: 6000, bytes: 30 * mib }], 10000), 120 * mib);
    assert.equal(calculateLiveSourceBufferLimit([{ time: 4999, bytes: 100 * mib }], 10000), 32 * mib);
    assert.equal(calculateLiveSourceBufferLimit([{ time: 10000, bytes: 100 * mib }], 10000), 256 * mib);
});

test('接続前に届いた最初の chunk が最初の枝に届く', async () => {
    const upstream = new PassThrough();
    upstream.write(Buffer.from('first'));
    const { manager } = makeManager(async () => upstream);
    const lease = await manager.acquire(701, 1);
    try {
        assert.equal((await waitForData(lease.stream)).toString(), 'first');
    } finally {
        lease.release();
    }
});

test('全 source の滞留が上限を超えると最大の枝を区別した理由で切断する', async () => {
    const previous = LiveStreamSourceManageModel.MAX_TOTAL_BUFFER_BYTES;
    LiveStreamSourceManageModel.MAX_TOTAL_BUFFER_BYTES = 1024 * 1024;
    const upstreams = [];
    const { manager } = makeManager(async () => {
        const stream = new PassThrough();
        upstreams.push(stream);
        return stream;
    });
    const first = await manager.acquire(702, 1);
    const second = await manager.acquire(703, 1);
    try {
        upstreams[0].write(Buffer.alloc(700 * 1024));
        upstreams[1].write(Buffer.alloc(400 * 1024));
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(first.stream.destroyed, true);
        assert.equal(first.getStats().disconnectReason, 'live source total buffer limit exceeded');
        assert.equal(second.stream.destroyed, false);
    } finally {
        first.release();
        second.release();
        LiveStreamSourceManageModel.MAX_TOTAL_BUFFER_BYTES = previous;
    }
});

for (const [name, sendFirst] of [['一度もデータが来ない', false], ['途中でデータが止まった', true]]) {
    test(`${name}上流は、次の視聴を待たずに閉じて配信枝を終了する`, async t => {
        t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 100000 });
        const upstreams = [];
        const { manager } = makeManager(async () => {
            const stream = new PassThrough();
            upstreams.push(stream);
            return stream;
        });
        const lease = await manager.acquire(801, 1);
        let ended = false;
        lease.stream.on('end', () => {
            ended = true;
        });
        lease.stream.resume();
        try {
            if (sendFirst) upstreams[0].write(Buffer.from('ts'));
            for (let i = 0; i < 9; i++) t.mock.timers.tick(1000);
            assert.equal(upstreams[0].destroyed, false, '10秒未満の途切れでは閉じない');
            t.mock.timers.tick(1000);
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(upstreams[0].destroyed, true);
            assert.equal(ended, true);
            assert.match(lease.getStats().disconnectReason, /stalled/);
        } finally {
            lease.release();
        }
    });
}

test('データが流れ続ける上流は監視で閉じない', async t => {
    t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 100000 });
    const upstream = new PassThrough();
    const { manager } = makeManager(async () => upstream);
    const lease = await manager.acquire(802, 1);
    lease.stream.resume();
    try {
        for (let i = 0; i < 30; i++) {
            upstream.write(Buffer.from('ts'));
            t.mock.timers.tick(1000);
        }
        assert.equal(upstream.destroyed, false);
    } finally {
        lease.release();
    }
});
