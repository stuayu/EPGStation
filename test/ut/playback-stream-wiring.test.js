'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const StreamManageModel = require('../../dist/model/service/stream/manager/StreamManageModel').default;

test('配信開始時に世代と streamId を結び、停止時にセッションを閉じる', async () => {
    const events = [];
    const session = { attachStream: (...args) => events.push(['attach', ...args]), emit: (...args) => events.push(['emit', ...args]), stop: (...args) => events.push(['stop', ...args]) };
    const log = { stream: { info() {}, error() {} }, system: { error() {} } };
    const model = new StreamManageModel({ getLogger: () => log }, { getExecution: async () => 1, unLockExecution() {} }, { notifyClient() {} }, session);
    const stream = { setPlaybackSession(...args) { events.push(['context', ...args]); }, async start() {}, async stop() {}, setExitStream() {} };
    const context = { playbackSessionId: 'test', generation: 1 };
    const streamId = await model.start(stream, context);
    await model.stop(streamId);
    assert.ok(events.some(e => e[0] === 'attach' && e[1] === 'test' && e[2] === 1 && e[3] === streamId));
    assert.ok(events.some(e => e[0] === 'emit' && e[3].errorCode === 'STREAM_STARTED'));
    assert.ok(events.some(e => e[0] === 'emit' && e[3].errorCode === 'STREAM_STOPPED'));
    assert.ok(events.some(e => e[0] === 'stop' && e[1] === 'test' && e[2] === 1));
});

test('無変換ライブの監視は初期 TS を欠落させず issue と resolved を伝える', async () => {
    const { PassThrough } = require('node:stream');
    const LiveStreamModel = require('../../dist/model/service/stream/LiveStreamModel').default;
    const source = new PassThrough();
    const diagnostics = [];
    const log = { stream: { info() {}, warn() {}, error() {}, debug() {} }, system: { error() {} } };
    const lease = { stream: source, release() { source.destroy(); }, getStats() { return { disconnectReason: null }; } };
    const model = new LiveStreamModel(
        { getConfig: () => ({ streamingPriority: 0 }) }, { getLogger: () => log }, {}, {}, {},
        { notifyClient() {} }, {}, {}, { clear() {} }, { acquire: async () => lease },
    );
    model.setOption({ channelId: 100001 }, 0);
    model.setPlaybackSession({ attachBackend() {}, emit: (_id, _gen, event) => diagnostics.push(event) }, { playbackSessionId: 's', generation: 1 }, 3);
    const initial = Buffer.alloc(188 * 8, 0xff);
    for (let i = 0; i < initial.length; i += 188) { initial[i] = 0x47; initial[i + 1] = 0x1f; initial[i + 2] = 0xff; initial[i + 3] = 0x10; }
    source.write(initial);
    await model.start(3);
    model.healthMonitor.emit('issue', { code: 'SOURCE_NO_DATA', certainty: 'confirmed', detail: '入力がありません' });
    model.healthMonitor.emit('resolved', { code: 'SOURCE_NO_DATA', certainty: 'confirmed', detail: '入力が復旧しました' });
    const output = model.getStream();
    const received = await new Promise(resolve => output.once('data', resolve));
    assert.deepEqual(received, initial);
    assert.deepEqual(diagnostics.filter(e => e.errorCode === 'SOURCE_NO_DATA').map(e => e.resolved), [false, true]);
    assert.ok(diagnostics.some(e => e.errorCode === 'STREAM_FIRST_OUTPUT'));
    await model.stop();
});

test('ライブ配信は視聴セッションへ channelId を紐付け、録画配信は紐付けない', async () => {
    const attached = [];
    const session = { attachStream() {}, attachChannel: (...args) => attached.push(args), emit() {}, stop() {} };
    const log = { stream: { info() {}, error() {} }, system: { error() {} } };
    const model = new StreamManageModel({ getLogger: () => log }, { getExecution: async () => 1, unLockExecution() {} }, { notifyClient() {} }, session);
    const live = { getLiveChannelId: () => 3273601024, async start() {}, async stop() {}, setExitStream() {} };
    const recorded = { async start() {}, async stop() {}, setExitStream() {} };
    await model.start(live, { playbackSessionId: 'live', generation: 2 });
    await model.start(recorded, { playbackSessionId: 'rec', generation: 1 });
    assert.deepEqual(attached, [['live', 2, 3273601024]]);
});
