'use strict';
require('reflect-metadata');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const StreamBaseModel = require('../../dist/model/service/stream/base/StreamBaseModel').default;
const StreamManageModel = require('../../dist/model/service/stream/manager/StreamManageModel').default;
const LiveStreamModel = require('../../dist/model/service/stream/LiveStreamModel').default;

// 発生源 (エンコーダ終了・起動失敗・枠不足・共有受信の切断・配信停止) ごとの errorCode を固定する。
// 実際の配信経路の接続は playback-stream-wiring.test.js と合わせて確認する。

const log = {
    stream: { info() {}, error() {}, warn() {}, debug() {} },
    system: { info() {}, error() {}, warn() {} },
};

class TestStream extends StreamBaseModel {
    getStreamType() {
        return 'LiveStream';
    }
    getStream() {
        return new PassThrough();
    }
    getInfo() {
        return {};
    }
    async start() {}
}

function makeStreamBase(events) {
    const model = new TestStream(
        { getConfig: () => ({}) },
        { getLogger: () => log },
        {},
        {},
        { notifyClient() {} },
    );
    model.setPlaybackSession(
        { emit: (_id, _generation, event) => events.push(event) },
        { playbackSessionId: 'session', generation: 1 },
        7,
    );

    return model;
}

test('非 0 終了のエンコーダは終了コード・signal・伏せた stderr 末尾を ENCODER_EXIT で出す', () => {
    const events = [];
    const model = makeStreamBase(events);
    model.recordStderr(Buffer.from('input /home/user/rec/a.ts token=abc123 http://u:pw@host/x\n'));
    model.recordEncoderFailure(1, null);

    assert.equal(events.length, 1);
    const event = events[0];
    assert.equal(event.errorCode, 'ENCODER_EXIT');
    assert.equal(event.certainty, 'confirmed');
    assert.equal(event.streamId, 7);
    assert.equal(event.detail.exitCode, 1);
    assert.equal(event.detail.signal, null);
    assert.equal(event.detail.stderrTail.includes('/home/user'), false);
    assert.equal(event.detail.stderrTail.includes('abc123'), false);
    assert.equal(event.detail.stderrTail.includes('pw@'), false);
});

test('signal で落ちたエンコーダは signal を detail に残す', () => {
    const events = [];
    const model = makeStreamBase(events);
    model.recordEncoderFailure(null, 'SIGKILL');

    assert.equal(events.length, 1);
    assert.equal(events[0].detail.signal, 'SIGKILL');
    assert.equal(events[0].detail.exitCode, null);
});

test('正常終了 (0) と終了情報なしは ENCODER_EXIT を出さない', () => {
    const events = [];
    const model = makeStreamBase(events);
    model.recordEncoderFailure(0, null);
    model.recordEncoderFailure(null, null);

    assert.equal(events.length, 0);
});

test('停止処理中に起きたエンコーダの終了は配信者の停止として扱い ENCODER_EXIT を出さない', async () => {
    const events = [];
    const model = makeStreamBase(events);
    await model.stop();
    model.recordEncoderFailure(137, 'SIGKILL');

    assert.equal(events.length, 0);
});

test('停止処理が始まった後は停止理由を上書きしない', async () => {
    const model = makeStreamBase([]);
    model.setStopReason('keep-timeout');
    assert.equal(model.getStopReason(), 'keep-timeout');
    await model.stop();
    model.setStopReason('encoder-exit');
    assert.equal(model.getStopReason(), 'keep-timeout');
});

test('枠不足は STREAM_LIMIT_REACHED、それ以外の生成失敗は ENCODER_START_FAILED に分ける', () => {
    const events = [];
    const model = makeStreamBase(events);
    model.recordEncoderCreateFailure(new Error('EncodeProcessManageModelCreateError'));
    model.recordEncoderCreateFailure(new Error('spawn broke'));

    assert.deepEqual(
        events.map(event => event.errorCode),
        ['STREAM_LIMIT_REACHED', 'ENCODER_START_FAILED'],
    );
});

test('出力の最初のデータで STREAM_FIRST_OUTPUT を1回だけ出し、データは変えずに流す', async () => {
    const events = [];
    const model = makeStreamBase(events);
    const source = new PassThrough();
    const output = model.observeOutput(source);
    assert.equal(model.observeOutput(source), output);

    const received = [];
    output.on('data', chunk => received.push(chunk.toString()));
    source.write('a');
    source.write('b');
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(received, ['a', 'b']);
    assert.equal(events.filter(event => event.errorCode === 'STREAM_FIRST_OUTPUT').length, 1);
    await model.stop();
});

test('in-memory HLS の初回セグメントが15秒来ないと HLS_SEGMENT_TIMEOUT を出し、届けば出さない', () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    try {
        const late = [];
        makeStreamBase(late).startInitialHlsOutputWarningTimer(7, 'ライブ');
        mock.timers.tick(14000);
        assert.equal(late.some(event => event.errorCode === 'HLS_SEGMENT_TIMEOUT'), false);
        mock.timers.tick(1000);
        const lateEvent = late.find(event => event.errorCode === 'HLS_SEGMENT_TIMEOUT');
        assert.ok(lateEvent, '15 秒経過後に HLS_SEGMENT_TIMEOUT が出ていない');
        assert.equal(lateEvent.origin, 'packager');
        assert.equal(lateEvent.detail.waitSeconds, 15);

        const onTime = [];
        const model = makeStreamBase(onTime);
        model.startInitialHlsOutputWarningTimer(8, 'ライブ');
        model.markInitialHlsOutput();
        mock.timers.tick(20000);
        assert.equal(onTime.some(event => event.errorCode === 'HLS_SEGMENT_TIMEOUT'), false);
        assert.equal(onTime.filter(event => event.errorCode === 'STREAM_FIRST_OUTPUT').length, 1);
    } finally {
        mock.timers.reset();
    }
});

test('共有受信の枝が保持上限で切られた時だけ NETWORK_BANDWIDTH_LOW を出す', () => {
    const events = [];
    const model = new LiveStreamModel(
        { getConfig: () => ({ streamingPriority: 0 }) },
        { getLogger: () => log },
        {},
        {},
        {},
        { notifyClient() {} },
        {},
        {},
        { clear() {} },
        { acquire: async () => ({}) },
    );
    model.setPlaybackSession(
        { emit: (_id, _generation, event) => events.push(event) },
        { playbackSessionId: 'session', generation: 2 },
        3,
    );

    model.mirakurunStreamLease = { getStats: () => ({ disconnectReason: 'branch closed' }) };
    model.reportSourceDisconnect();
    assert.equal(events.length, 0);

    model.mirakurunStreamLease = { getStats: () => ({ disconnectReason: 'live source branch buffer limit exceeded' }) };
    model.reportSourceDisconnect();
    assert.equal(events.length, 1);
    assert.equal(events[0].errorCode, 'NETWORK_BANDWIDTH_LOW');
    assert.equal(events[0].certainty, 'likely');
    assert.equal(events[0].origin, 'network');
});

async function waitFor(predicate, timeoutMs = 3000) {
    const started = Date.now();
    while (!predicate() && Date.now() - started < timeoutMs) {
        await new Promise(resolve => setTimeout(resolve, 5));
    }
}

// 配信開始の結果を StreamManageModel 越しに見る。エンコーダの子プロセスは EventEmitter で代用する
function makeManager(events, sessionStops) {
    const manager = new StreamManageModel(
        { getLogger: () => log },
        { getExecution: async () => 1, unLockExecution() {} },
        { notifyClient() {} },
        {
            attachStream() {},
            attachChannel() {},
            attachBackend() {},
            emit: (_id, _generation, event) => events.push(event),
            stop: (id, generation) => sessionStops.push([id, generation]),
        },
    );

    return manager;
}

test('開始に失敗した配信は STREAM_STOPPED を出さず世代だけを閉じる', async () => {
    const events = [];
    const sessionStops = [];
    const manager = makeManager(events, sessionStops);
    const stream = {
        setPlaybackSession() {},
        async start() {
            throw new Error('start failed');
        },
        async stop() {},
        setExitStream() {},
    };

    await assert.rejects(manager.start(stream, { playbackSessionId: 'session', generation: 4 }), /start failed/);
    assert.equal(events.filter(event => event.errorCode === 'STREAM_STOPPED').length, 0);
    assert.deepEqual(sessionStops, [['session', 4]]);
});

test('同時に2回停止しても STREAM_STOPPED は1回だけ、停止理由は先に来た要求のもの', async () => {
    const events = [];
    const sessionStops = [];
    const manager = makeManager(events, sessionStops);
    const stream = {
        setPlaybackSession() {},
        async start() {},
        async stop() {
            await new Promise(resolve => setImmediate(resolve));
        },
        setExitStream() {},
    };
    const streamId = await manager.start(stream, { playbackSessionId: 'session', generation: 1 });

    await Promise.all([manager.stop(streamId, false, 'client-close'), manager.stop(streamId, false, 'encoder-exit')]);

    const stopped = events.filter(event => event.errorCode === 'STREAM_STOPPED');
    assert.equal(stopped.length, 1);
    assert.equal(stopped[0].detail.reason, 'client-close');
    assert.deepEqual(sessionStops, [['session', 1]]);
});

test('エンコーダの枠不足は開始を失敗させ STREAM_LIMIT_REACHED だけを出す (ENCODER_START_FAILED は重ねない)', async () => {
    const events = [];
    const sessionStops = [];
    const manager = makeManager(events, sessionStops);
    const processManager = {
        create: async () => {
            throw new Error('EncodeProcessManageModelCreateError');
        },
    };
    const model = new LiveStreamModel(
        { getConfig: () => ({ streamingPriority: 0 }) },
        { getLogger: () => log },
        processManager,
        {},
        {},
        { notifyClient() {} },
        {},
        {},
        { clear() {} },
        { acquire: async () => ({ stream: new PassThrough(), release() {}, getStats: () => ({ disconnectReason: null }) }) },
    );
    model.setOption({ channelId: 100001, cmd: 'ffmpeg -i pipe:0 -f mpegts pipe:1' }, 0);

    await assert.rejects(manager.start(model, { playbackSessionId: 'session', generation: 2 }), /EncodeProcessManageModelCreateError/);
    const codes = events.map(event => event.errorCode);
    assert.ok(codes.includes('STREAM_LIMIT_REACHED'));
    assert.equal(codes.includes('ENCODER_START_FAILED'), false);
    assert.deepEqual(sessionStops, [['session', 2]]);
});

test('ライブのエンコーダが異常終了すると ENCODER_EXIT を出し、終了理由を encoder-exit とする', async () => {
    const events = [];
    const sessionStops = [];
    const manager = makeManager(events, sessionStops);
    const child = new EventEmitter();
    child.kill = () => true;
    child.exitCode = null;
    child.pid = 4321;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    const processManager = { create: async () => child };
    const model = new LiveStreamModel(
        { getConfig: () => ({ streamingPriority: 0 }) },
        { getLogger: () => log },
        processManager,
        {},
        {},
        { notifyClient() {} },
        {},
        {},
        { clear() {} },
        { acquire: async () => ({ stream: new PassThrough(), release() {}, getStats: () => ({ disconnectReason: null }) }) },
    );
    model.setOption({ channelId: 100001, cmd: 'ffmpeg -i pipe:0 -f mpegts pipe:1' }, 0);
    await manager.start(model, { playbackSessionId: 'session', generation: 3 });

    child.stderr.write('Conversion failed! /var/tmp/x.ts\n');
    await new Promise(resolve => setImmediate(resolve));
    // Node の ChildProcess は exit イベントを発火する前に exitCode / signalCode を確定する。
    child.exitCode = 1;
    child.emit('exit', 1, null);
    await waitFor(() => events.some(event => event.errorCode === 'STREAM_STOPPED'));

    const failed = events.find(event => event.errorCode === 'ENCODER_EXIT');
    assert.ok(failed, 'ENCODER_EXIT が出ていない');
    assert.equal(failed.detail.exitCode, 1);
    assert.equal(failed.detail.stderrTail.includes('/var/tmp'), false);
    const stopped = events.find(event => event.errorCode === 'STREAM_STOPPED');
    assert.equal(stopped.detail.reason, 'encoder-exit');
    assert.deepEqual(sessionStops, [['session', 3]]);
});

test('エンコーダの spawn 失敗 (pid なし) は ENCODER_START_FAILED を出す', async () => {
    const events = [];
    const sessionStops = [];
    const manager = makeManager(events, sessionStops);
    const child = new EventEmitter();
    child.kill = () => true;
    child.exitCode = null;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    const processManager = { create: async () => child };
    const model = new LiveStreamModel(
        { getConfig: () => ({ streamingPriority: 0 }) },
        { getLogger: () => log },
        processManager,
        {},
        {},
        { notifyClient() {} },
        {},
        {},
        { clear() {} },
        { acquire: async () => ({ stream: new PassThrough(), release() {}, getStats: () => ({ disconnectReason: null }) }) },
    );
    model.setOption({ channelId: 100001, cmd: 'ffmpeg -i pipe:0 -f mpegts pipe:1' }, 0);
    await manager.start(model, { playbackSessionId: 'session', generation: 5 });

    child.emit('error', new Error('spawn ffmpeg ENOENT'));
    await new Promise(resolve => setImmediate(resolve));

    assert.ok(events.some(event => event.errorCode === 'ENCODER_START_FAILED'));
    assert.equal(events.some(event => event.errorCode === 'ENCODER_EXIT'), false);
});

test('エンコード中のライブ上流が正常 EOF になっても upstream-end で配信停止を記録する', async () => {
    const events = [];
    const sessionStops = [];
    const manager = makeManager(events, sessionStops);
    const upstream = new PassThrough();
    const child = new EventEmitter();
    child.kill = () => true;
    child.exitCode = null;
    child.pid = 4321;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    const model = new LiveStreamModel(
        { getConfig: () => ({ streamingPriority: 0 }) },
        { getLogger: () => log },
        { create: async () => child }, {}, {}, { notifyClient() {} }, {}, {}, { clear() {} },
        { acquire: async () => ({ stream: upstream, release() {}, getStats: () => ({ backendId: 'primary', disconnectReason: null }) }) },
    );
    model.setOption({ channelId: 100001, cmd: 'ffmpeg -i pipe:0 -f mpegts pipe:1' }, 0);
    await manager.start(model, { playbackSessionId: 'session', generation: 3 });
    child.exitCode = 0;
    upstream.end();
    await waitFor(() => events.some(event => event.errorCode === 'STREAM_STOPPED'));
    assert.equal(events.find(event => event.errorCode === 'STREAM_STOPPED')?.detail.reason, 'upstream-end');
    assert.deepEqual(sessionStops, [['session', 3]]);
});

test('上流の end と close は一度だけ終了通知し、手動停止後の close は終了通知しない', async () => {
    const makeLive = async () => {
        const events = [];
        const manager = makeManager(events, []);
        const upstream = new PassThrough();
        const child = new EventEmitter();
        Object.assign(child, { kill: () => true, exitCode: null, pid: 4321,
            stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
        const model = new LiveStreamModel(
            { getConfig: () => ({ streamingPriority: 0 }) }, { getLogger: () => log },
            { create: async () => child }, {}, {}, { notifyClient() {} }, {}, {}, { clear() {} },
            { acquire: async () => ({ stream: upstream, release() {}, getStats: () => ({ backendId: 'primary', disconnectReason: null }) }) },
        );
        model.setOption({ channelId: 100001, cmd: 'ffmpeg -i pipe:0 -f mpegts pipe:1' }, 0);
        const streamId = await manager.start(model, { playbackSessionId: 'session', generation: 1 });
        child.exitCode = 0;
        return { manager, upstream, model, events, streamId };
    };
    const first = await makeLive();
    let firstExits = 0;
    const emitFirst = first.model.emitExitStream.bind(first.model);
    first.model.emitExitStream = () => { firstExits++; emitFirst(); };
    first.upstream.emit('end');
    first.upstream.emit('close');
    assert.equal(firstExits, 1);
    await waitFor(() => first.events.some(event => event.errorCode === 'STREAM_STOPPED'));
    assert.equal(first.events.filter(event => event.errorCode === 'STREAM_STOPPED').length, 1);
    assert.equal(first.events.find(event => event.errorCode === 'STREAM_STOPPED').detail.reason, 'upstream-end');

    const second = await makeLive();
    await second.manager.stop(second.streamId, false, 'manual');
    let lateExits = 0;
    second.model.emitExitStream = () => { lateExits++; };
    second.upstream.emit('close');
    assert.equal(lateExits, 0);
    assert.equal(second.events.filter(event => event.errorCode === 'STREAM_STOPPED').length, 1);
    assert.equal(second.events.find(event => event.errorCode === 'STREAM_STOPPED').detail.reason, 'manual');
});
