'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const RecordingStreamCreator = require('../../dist/model/operator/recording/RecordingStreamCreator').default;
const tick = () => new Promise(resolve => setImmediate(resolve));
const reserve = id => ({
    id,
    isConflict: true,
    programId: null,
    channelId: 123,
    channelType: 'GR',
    channel: '13',
    endAt: Date.now() + 60000,
});
const setup = (streams, shared = false, additional = true) => {
    const counts = new Map();
    const events = [];
    const providers = streams.map(([id, stream]) => ({ id, getServiceStream: async () => stream }));
    const router = {
        hasAdditionalBackends: () => additional,
        selectPrimaryForStream: () => providers[0],
        selectForStream: () => providers,
        beginStreamAttempt: () => true,
        reportStreamSuccess() {},
        reportStreamFailure() {},
        retainUpstream(id) {
            counts.set(id, (counts.get(id) || 0) + 1);
            events.push(['retain', id]);
        },
        releaseUpstream(id) {
            counts.set(id, (counts.get(id) || 0) - 1);
            events.push(['release', id]);
        },
    };
    const log = { info() {}, warn() {}, error() {}, debug() {} };
    const creator = new RecordingStreamCreator(
        { getLogger: () => ({ system: log }) },
        {
            getConfig: () => ({
                recPriority: 9,
                conflictPriority: 4,
                recording: { shareUpstreamStream: shared, firstDataTimeoutMs: 1000 },
            }),
        },
        {},
        router,
    );
    return { creator, counts, events };
};
for (const mode of ['正常終了', '上流 error', 'abort']) {
    test(`${mode} で非共有上流を 1 回だけ解放する`, async () => {
        const upstream = new PassThrough();
        const controller = new AbortController();
        const { creator, counts, events } = setup([['default', upstream]]);
        const output = await creator.getStream(reserve(1), controller.signal);
        output.on('error', () => {});
        assert.equal(counts.get('default'), 1);
        if (mode === '正常終了') {
            output.resume();
            upstream.end('data');
        } else if (mode === '上流 error') upstream.destroy(new Error('upstream error'));
        else {
            controller.abort();
            assert.equal(counts.get('default'), 0);
        }
        await tick();
        await tick();
        assert.equal(counts.get('default'), 0);
        assert.deepEqual(events, [
            ['retain', 'default'],
            ['release', 'default'],
        ]);
        upstream.destroy();
    });
}
test('初回データ前に失敗した候補を数えず次候補だけ数える', async () => {
    const failed = new PassThrough();
    const next = new PassThrough();
    const { creator, counts, events } = setup([
        ['default', failed],
        ['next', next],
    ]);
    setImmediate(() => failed.destroy());
    const output = await creator.getStream(reserve(1));
    assert.equal(counts.get('default') || 0, 0);
    assert.equal(counts.get('next'), 1);
    output.destroy();
    await tick();
    assert.equal(counts.get('next'), 0);
    assert.deepEqual(events, [
        ['retain', 'next'],
        ['release', 'next'],
    ]);
});
test('期限後に届いた未使用候補は破棄され上流数に入らない', async () => {
    let resolveLate;
    const late = new Promise(resolve => {
        resolveLate = resolve;
    });
    const unused = new PassThrough();
    const next = new PassThrough();
    const { creator, counts, events } = setup([
        ['default', late],
        ['next', next],
    ]);
    const output = await creator.getStream(reserve(1));
    assert.equal(counts.get('next'), 1);
    resolveLate(unused);
    await tick();
    assert.equal(unused.destroyed, true);
    assert.equal(counts.get('default') || 0, 0);
    output.destroy();
    await tick();
    assert.equal(counts.get('next'), 0);
    assert.deepEqual(events, [
        ['retain', 'next'],
        ['release', 'next'],
    ]);
});
test('終了済みの上流は retain せず漏らさない', async () => {
    const upstream = new PassThrough({ autoDestroy: false });
    upstream.resume();
    upstream.end();
    await new Promise(resolve => upstream.once('end', resolve));
    assert.equal(upstream.destroyed, false);
    const { creator, events } = setup([['default', upstream]]);
    await creator.getStream(reserve(1));
    assert.deepEqual(events, []);
});
test('共有 2 枝は上流 1 本として数え、最後の枝の解放後に 0 になる', async () => {
    const upstream = new PassThrough();
    const { creator, counts, events } = setup([['default', upstream]], true);
    const a = new AbortController();
    const b = new AbortController();
    const one = await creator.getStream(reserve(1), a.signal);
    const two = await creator.getStream(reserve(2), b.signal);
    assert.equal(counts.get('default'), 1);
    a.abort();
    await tick();
    assert.equal(counts.get('default'), 1);
    b.abort();
    await tick();
    assert.equal(counts.get('default'), 0);
    assert.deepEqual(events, [
        ['retain', 'default'],
        ['release', 'default'],
    ]);
    one.destroy();
    two.destroy();
});
test('追加バックエンド無しでは上流数を操作しない', async () => {
    const upstream = new PassThrough();
    const { creator, events } = setup([['default', upstream]], false, false);
    const stream = await creator.getStream(reserve(1));
    stream.destroy();
    await tick();
    assert.deepEqual(events, []);
});
