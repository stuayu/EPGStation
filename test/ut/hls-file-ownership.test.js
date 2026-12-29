'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const HLSFileDeleterModel = require('../../dist/model/service/stream/util/HLSFileDeleterModel').default;
const { isHlsMediaSegment } = require('../../dist/model/service/stream/util/HLSFileOwnership');
const StreamBaseModel = require('../../dist/model/service/stream/base/StreamBaseModel').default;
const FileUtil = require('../../dist/util/FileUtil').default;

const log = { stream: { info() {}, error() {}, warn() {} } };

test('stream1 の停止は stream10 の同時配信ファイルを消さない', async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'epgs-hls-files-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const own = ['stream1.m3u8', 'stream1-child.m3u8', 'stream1-000000001.ts'];
    const other = ['stream10.m3u8', 'stream10-000000001.ts', 'archived-stream1.ts'];
    await Promise.all([...own, ...other].map(file => fs.writeFile(path.join(directory, file), file)));
    const model = new HLSFileDeleterModel({ getLogger: () => log });
    model.setOption({ streamId: 1, streamFilePath: directory });
    await model.deleteAllFiles();
    assert.deepEqual((await fs.readdir(directory)).sort(), other.sort());
});

test('HLS 初期出力は別 ID のセグメントでは準備完了にならない', async t => {
    const instance = Object.assign(Object.create(StreamBaseModel.prototype), {
        streamCheckTimer: null,
        log,
        config: { streamFilePath: '/unused' },
        getStreamType: () => 'LiveHLS',
        recordFirstOutput() {},
        socketIO: { notifyClient() {} },
    });
    let tick;
    t.mock.method(globalThis, 'setInterval', callback => {
        tick = callback;
        return 42;
    });
    t.mock.method(globalThis, 'clearInterval', () => {});
    const files = ['stream1.m3u8', 'stream10-001.ts', 'stream10-002.ts'];
    t.mock.method(FileUtil, 'readDir', async () => files);
    instance.startCheckStreamEnable(1);
    await tick();
    assert.notEqual(instance.isEnableStream, true);
    files.push('stream1-001.ts', 'stream1-002.ts');
    await tick();
    assert.equal(instance.isEnableStream, true);
});

test('fMP4 HLS の init map は media segment に数えず、2 セグメント到着後に準備完了にする', async t => {
    const instance = Object.assign(Object.create(StreamBaseModel.prototype), {
        streamCheckTimer: null,
        log,
        config: { streamFilePath: '/unused' },
        getStreamType: () => 'LiveHLS',
        recordFirstOutput() {},
        socketIO: { notifyClient() {} },
    });
    let tick;
    t.mock.method(globalThis, 'setInterval', callback => {
        tick = callback;
        return 42;
    });
    t.mock.method(globalThis, 'clearInterval', () => {});
    const files = ['stream42.m3u8', 'stream42-init.mp4', 'stream42-000000001.m4s'];
    t.mock.method(FileUtil, 'readDir', async () => files);
    assert.equal(isHlsMediaSegment('stream42-init.mp4', 42), false);
    assert.equal(isHlsMediaSegment('stream42-000000001.m4s', 42), true);

    instance.startCheckStreamEnable(42);
    await tick();
    assert.notEqual(instance.isEnableStream, true);
    files.push('stream42-000000002.m4s');
    await tick();
    assert.equal(instance.isEnableStream, true);
});

test('停止後に届く keep はタイマーを再作成しない', async t => {
    const { EventEmitter } = require('node:events');
    const instance = Object.assign(Object.create(StreamBaseModel.prototype), {
        streamCheckTimer: null,
        streamStopTimer: null,
        initialHlsOutputWarningTimer: null,
        outputObserver: null,
        emitter: new EventEmitter(),
    });
    const schedule = t.mock.method(globalThis, 'setTimeout', () => 42);
    await instance.stop();
    instance.keep();
    assert.equal(schedule.mock.callCount(), 0);
});

test('HLS の重複起動と停止後に返るディレクトリ結果を無視する', async t => {
    const { EventEmitter } = require('node:events');
    let notifications = 0;
    const instance = Object.assign(Object.create(StreamBaseModel.prototype), {
        streamCheckTimer: null,
        streamStopTimer: null,
        initialHlsOutputWarningTimer: null,
        outputObserver: null,
        emitter: new EventEmitter(),
        log,
        config: { streamFilePath: '/unused' },
        getStreamType: () => 'LiveHLS',
        recordFirstOutput() {},
        socketIO: {
            notifyClient() {
                notifications++;
            },
        },
    });
    let tick;
    const schedule = t.mock.method(globalThis, 'setInterval', callback => {
        tick = callback;
        return 42;
    });
    t.mock.method(globalThis, 'clearInterval', () => {});
    let finishRead;
    t.mock.method(
        FileUtil,
        'readDir',
        () =>
            new Promise(resolve => {
                finishRead = resolve;
            }),
    );
    instance.startCheckStreamEnable(1);
    instance.startCheckStreamEnable(1);
    assert.equal(schedule.mock.callCount(), 1);
    const pending = tick();
    await instance.stop();
    finishRead(['stream1.m3u8', 'stream1-001.ts', 'stream1-002.ts']);
    await pending;
    assert.equal(notifications, 0);
});
