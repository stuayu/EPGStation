'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const RecordingStreamCreator = require('../../dist/model/operator/recording/RecordingStreamCreator').default;

const logger = { system: { info() {}, debug() {}, warn() {}, error() {}, fatal() {} } };

const reserve = (overrides = {}) => ({
    id: 7,
    isConflict: true,
    programId: 12345,
    channelId: 67890,
    channelType: 'GR',
    channel: '13',
    startAt: Date.now(),
    endAt: Date.now() + 60_000,
    allowEndLack: false,
    priority: 3,
    ...overrides,
});

// 接続直後に chunk を流す上流 (chunk が無ければ何も流さない)
const upstream = (chunks = []) => {
    const stream = new PassThrough();
    if (chunks.length > 0) setImmediate(() => chunks.forEach(chunk => stream.write(chunk)));
    return stream;
};

const readAll = (stream, expectedBytes) =>
    new Promise((resolve, reject) => {
        const got = [];
        let total = 0;
        stream.on('data', chunk => {
            got.push(chunk);
            total += chunk.length;
            if (total >= expectedBytes) resolve(Buffer.concat(got));
        });
        stream.once('error', reject);
    });

const makeCreator = ({ router, recording = {}, shareUpstreamStream = false }) =>
    new RecordingStreamCreator(
        { getLogger: () => logger },
        {
            getConfig: () => ({
                recPriority: 9,
                conflictPriority: 4,
                timeSpecifiedEndMargin: 1,
                recording: { shareUpstreamStream, firstDataTimeoutMs: 1000, ...recording },
            }),
        },
        { getClient: () => { throw new Error('stream must use provider'); } },
        router,
    );

const makeRouter = (providers, { additional = true } = {}) => {
    const reports = [];
    const router = {
        selectPrimaryForStream: () => providers[0],
        selectForStream: () => providers,
        beginStreamAttempt: () => true,
        reportStreamSuccess: id => reports.push(['success', id]),
        reportStreamFailure: (id, message) => reports.push(['failure', id, message]),
        retainUpstream() {},
        releaseUpstream() {},
    };
    if (additional) router.hasAdditionalBackends = () => true;
    return { router, reports };
};

test('追加バックエンドが無い構成では従来どおり既定の 1 件を初回データ確認なしで使う', async () => {
    const stream = upstream();
    const calls = [];
    const provider = { id: 'default', getServiceStream: async req => { calls.push(req); return stream; } };
    const { router, reports } = makeRouter([provider], { additional: false });
    const creator = makeCreator({ router });
    const result = await creator.getStream(reserve(), new AbortController().signal);
    assert.equal(result, stream);
    assert.equal(calls.length, 1);
    assert.deepEqual(creator.getStreamBackend(result), { backendId: 'default', failoverReason: null });
    assert.deepEqual(reports, []);
    stream.destroy();
});

test('既定の接続が失敗したら次の候補へ切り替え、理由を残す', async () => {
    const standby = upstream([Buffer.from([0x47, 1, 2])]);
    const providers = [
        { id: 'default', getServiceStream: async () => { throw new Error('connect ECONNREFUSED http://user:pw@127.0.0.1:40772/api?token=abc'); } },
        { id: 'standby', getServiceStream: async () => standby },
    ];
    const { router, reports } = makeRouter(providers);
    const creator = makeCreator({ router });
    const result = await creator.getStream(reserve(), new AbortController().signal);
    assert.equal(result, standby);
    const backend = creator.getStreamBackend(result);
    assert.equal(backend.backendId, 'standby');
    assert.match(backend.failoverReason, /^default: connect ECONNREFUSED/);
    // 試行権を結果で閉じる: 既定は失敗、最後の候補は接続の成立を成功として報告する
    assert.deepEqual(reports.map(r => [r[0], r[1]]), [['failure', 'default'], ['success', 'standby']]);
    assert.ok(!backend.failoverReason.includes('user:pw'), '理由に接続先の資格情報を残さない');
    assert.ok(!backend.failoverReason.includes('token=abc'), '理由にトークンを残さない');
    standby.destroy();
});

test('初回データが firstDataTimeoutMs 内に来ない候補は閉じて次へ進む。待機中のデータは失わない', async () => {
    const silent = upstream();
    const standby = upstream();
    setImmediate(() => standby.write(Buffer.from([0x47, 9, 9, 9])));
    const providers = [
        { id: 'default', getServiceStream: async () => silent },
        { id: 'standby', getServiceStream: async () => standby },
    ];
    const { router, reports } = makeRouter(providers);
    const creator = makeCreator({ router });
    const started = Date.now();
    const result = await creator.getStream(reserve(), new AbortController().signal);
    assert.ok(Date.now() - started >= 900, '既定の候補は初回データの期限まで待つ');
    assert.equal(creator.getStreamBackend(result).backendId, 'standby');
    assert.match(creator.getStreamBackend(result).failoverReason, /^default: NoDataWithin/);
    assert.equal(silent.destroyed, true);
    assert.equal(reports[0][0], 'failure');
    // 読み手は probe で消費したデータも含めて従来どおり受け取る
    const bytes = await readAll(result, 4);
    assert.deepEqual([...bytes], [0x47, 9, 9, 9]);
    standby.destroy();
});

test('最後の候補の失敗は呼び出し側へそのまま返し、遮断器へも失敗として報告する', async () => {
    const providers = [
        { id: 'default', getServiceStream: async () => { throw new Error('connect ECONNREFUSED'); } },
        { id: 'standby', getServiceStream: async () => { throw new Error('HTTP 503'); } },
    ];
    const { router, reports } = makeRouter(providers);
    const creator = makeCreator({ router });
    await assert.rejects(creator.getStream(reserve(), new AbortController().signal), /HTTP 503/);
    assert.deepEqual(reports.map(r => [r[0], r[1]]), [['failure', 'default'], ['failure', 'standby']]);
});

test('録画の中止による失敗は遮断器へ報告しない', async () => {
    const controller = new AbortController();
    const providers = [
        { id: 'default', getServiceStream: async () => { controller.abort(); throw new Error('aborted'); } },
        { id: 'standby', getServiceStream: async () => { throw new Error('aborted'); } },
    ];
    const { router, reports } = makeRouter(providers);
    const creator = makeCreator({ router });
    await assert.rejects(creator.getStream(reserve(), controller.signal));
    assert.deepEqual(reports, []);
});

test('共有上流でも候補を順に試し、枝にバックエンドを記録する', async () => {
    const standby = upstream([Buffer.from([0x47, 5])]);
    const keys = [];
    const providers = [
        { id: 'default', getServiceStream: async () => { throw new Error('connect ECONNREFUSED'); } },
        { id: 'standby', getServiceStream: async () => standby },
    ];
    const { router } = makeRouter(providers);
    const creator = makeCreator({ router, shareUpstreamStream: true });
    const originalAcquire = creator.sourceLeaseManager.acquire.bind(creator.sourceLeaseManager);
    creator.sourceLeaseManager.acquire = (...args) => {
        keys.push(args[2]);
        return originalAcquire(...args);
    };
    const branch = await creator.getStream(reserve({ programId: null }), new AbortController().signal);
    assert.equal(creator.getStreamBackend(branch).backendId, 'standby');
    assert.match(creator.getStreamBackend(branch).failoverReason, /^default: connect/);
    // 上流の鍵はバックエンドごとに分かれる (別バックエンドの上流を混ぜない)
    assert.deepEqual(keys, ['priority:4:decode:true:backend:default', 'priority:4:decode:true:backend:standby']);
    const bytes = await readAll(branch, 2);
    assert.deepEqual([...bytes], [0x47, 5]);
    branch.destroy();
    creator.release(7);
});

test('取得前に中止された要求は候補を試さず例外にする', async () => {
    const controller = new AbortController();
    controller.abort();
    const calls = [];
    const providers = [
        { id: 'default', getServiceStream: async req => { calls.push(req.signal?.aborted ?? null); throw new Error('aborted'); } },
        { id: 'standby', getServiceStream: async () => { throw new Error('aborted'); } },
    ];
    const { router } = makeRouter(providers);
    const creator = makeCreator({ router });
    await assert.rejects(creator.getStream(reserve(), controller.signal));
    assert.equal(calls.length, 0);
});

test('単独・最後の候補の接続にも期限を設け、遅延応答を破棄する', async () => {
    for (const shareUpstreamStream of [false, true]) {
        let finish;
        const late = upstream();
        const provider = { id: 'default', getServiceStream: () => new Promise(resolve => { finish = resolve; }) };
        const { router } = makeRouter([provider], { additional: false });
        const creator = makeCreator({ router, shareUpstreamStream, recording: { connectTimeoutMs: 1000 } });
        await assert.rejects(creator.getStream(reserve()), /RecordingConnectTimeout:1000ms/);
        finish(late);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(late.destroyed, true);
    }
});

test('共有上流の片方をキャンセルしても他の予約の枝を失わない', async () => {
    let finish;
    let calls = 0;
    const source = upstream();
    const provider = { id: 'default', getServiceStream: () => {
        calls++;
        return new Promise(resolve => { finish = resolve; });
    }};
    const { router } = makeRouter([provider], { additional: false });
    const creator = makeCreator({ router, shareUpstreamStream: true });
    const controller = new AbortController();
    const a = creator.getStream(reserve({ id: 1 }), controller.signal);
    const b = creator.getStream(reserve({ id: 2 }));
    controller.abort();
    await assert.rejects(a, /aborted/);
    finish(source);
    const branch = await b;
    assert.equal(calls, 1);
    assert.equal(source.destroyed, false);
    const read = readAll(branch, 3);
    source.write(Buffer.from([1, 2, 3]));
    assert.deepEqual([...await read], [1, 2, 3]);
    branch.destroy();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(source.destroyed, true);
});

test('予備系の試行中止は障害報告せず所有している試行権を解放する', async () => {
    const controller = new AbortController();
    let finish;
    const late = upstream();
    const providers = [{ id: 'standby', getServiceStream: () => new Promise(resolve => { finish = resolve; }) }];
    const {router, reports} = makeRouter(providers);
    const attempts = new Map();
    router.beginStreamAttempt = (id, owner) => { attempts.set(id, owner); return true; };
    router.cancelStreamAttempt = (id, owner) => {
        assert.equal(attempts.get(id), owner);
        attempts.delete(id);
    };
    const creator = makeCreator({router});
    const pending = creator.getStream(reserve(), controller.signal);
    controller.abort();
    await assert.rejects(pending, /aborted/);
    assert.equal(attempts.size, 0);
    assert.deepEqual(reports, []);
    finish(late);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(late.destroyed, true);
});
