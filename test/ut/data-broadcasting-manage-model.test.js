'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');

const DataBroadcastingManageModel = require('../../dist/model/service/dataBroadcasting/DataBroadcastingManageModel').default;
const webBml = require('../../dist/model/service/dataBroadcasting/webBml');

// DataBroadcastingManageModel のテスト。
// 実際の TS 解析 (web-bml の decodeTS) は持ち込まず、__setDecodeTSForTest でスタブの Transform に
// 差し替えて、登録上限・backpressure の間引き・後始末の配線だけを検証する。

const OPEN = 1;
const CONNECTING = 0;
const CLOSED = 3;

function makeLogger() {
    return {
        getLogger: () => ({
            system: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
            access: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
            stream: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
            encode: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
        }),
    };
}

function makeConfiguration(overrides) {
    return {
        getConfig: () => ({
            streamingPriority: 0,
            ...overrides,
        }),
    };
}

function makeFakeWs() {
    const emitter = new EventEmitter();
    emitter.OPEN = OPEN;
    emitter.CONNECTING = CONNECTING;
    emitter.CLOSED = CLOSED;
    emitter.readyState = OPEN;
    emitter.bufferedAmount = 0;
    emitter.sent = [];
    emitter.closedWith = null;
    emitter.send = data => {
        emitter.sent.push(data);
    };
    emitter.close = (code, reason) => {
        emitter.closedWith = { code, reason };
        emitter.readyState = CLOSED;
    };

    return emitter;
}

function makeChannelDB(channel) {
    return {
        findId: async () => channel,
    };
}

function makeMirakurunClientModel(streamFactory) {
    return {
        getClient: () => ({
            priority: 0,
            getServiceStream: async () => streamFactory(),
        }),
    };
}

function makeRouter(streamFactory) {
    return {
        selectForStream: (channelId, purpose) => {
            assert.equal(purpose, 'data-broadcasting');
            return [{ getServiceStream: async req => {
                assert.deepEqual(req, { channelId, priority: 0, decode: true, purpose });
                return streamFactory();
            } }];
        },
    };
}

function makeVideoUtil(pathResolver) {
    return {
        getFullFilePathFromId: async id => pathResolver(id),
        getFullFilePathFromVideoFile: () => null,
        getParentDirPath: () => null,
        getInfo: async () => ({ duration: 0, size: 0, bitRate: 0 }),
        getDetailedInfo: async () => ({
            duration: 0,
            size: 0,
            bitRate: 0,
            startTime: null,
            videoCodec: null,
            audioCodec: null,
            width: null,
            height: null,
        }),
    };
}

/**
 * decodeTS のスタブ。実際の TS 解析は行わず、options.sendCallback を呼び出し元へ渡すだけの
 * PassThrough を返す。テストは capturedCallbacks 経由で送信メッセージを模擬できる
 */
function makeStubDecodeTS(capturedCallbacks) {
    return options => {
        capturedCallbacks.push(options.sendCallback);
        const t = new PassThrough({ objectMode: false });

        return t;
    };
}

function setupModel({ maxStreams, decodeTS, channel = { id: 1 }, filePath = '/tmp/dummy.ts' } = {}) {
    const capturedCallbacks = [];
    if (typeof decodeTS === 'undefined') {
        decodeTS = makeStubDecodeTS(capturedCallbacks);
    }
    webBml.__setDecodeTSForTest(decodeTS);

    const model = new DataBroadcastingManageModel(
        makeLogger(),
        makeConfiguration(typeof maxStreams === 'number' ? { dataBroadcasting: { maxStreams } } : {}),
        makeChannelDB(channel),
        makeMirakurunClientModel(() => new PassThrough()),
        makeVideoUtil(() => filePath),
        makeRouter(() => new PassThrough()),
    );

    return { model, capturedCallbacks };
}

test.afterEach(() => {
    webBml.__setDecodeTSForTest(undefined);
});

test('closes with 1011 when the channel cannot be resolved', async () => {
    const { model } = setupModel({ channel: null });
    const ws = makeFakeWs();

    await model.start(ws, { type: 'epgStationLive', channelId: 999 });

    assert.equal(ws.closedWith.code, 1011);
});

test('evicts the oldest stream once the configured max is exceeded', async () => {
    const { model } = setupModel({ maxStreams: 2 });
    const ws1 = makeFakeWs();
    const ws2 = makeFakeWs();
    const ws3 = makeFakeWs();

    await model.start(ws1, { type: 'epgStationLive', channelId: 1 });
    await model.start(ws2, { type: 'epgStationLive', channelId: 1 });
    await model.start(ws3, { type: 'epgStationLive', channelId: 1 });

    // 最古 (ws1) はエラーを受け取って閉じられる
    assert.equal(ws1.closedWith.code, 4000);
    assert.equal(ws1.sent.length, 1);
    assert.equal(JSON.parse(ws1.sent[0]).type, 'error');

    // ws2 / ws3 はまだ生きている
    assert.equal(ws2.closedWith, null);
    assert.equal(ws3.closedWith, null);
});

test('drops low-priority messages while backpressure exceeds the drop threshold', async () => {
    const { model, capturedCallbacks } = setupModel();
    const ws = makeFakeWs();

    await model.start(ws, { type: 'epgStationLive', channelId: 1 });
    ws.bufferedAmount = 9 * 1024 * 1024; // > 8MB drop threshold, < 32MB close threshold

    const send = capturedCallbacks[0];
    send({ type: 'pcr', pcrBase: 1, pcrExtension: 0 });
    assert.equal(ws.sent.length, 0, 'pcr should be dropped under backpressure');

    send({ type: 'moduleDownloaded', componentId: 1, moduleId: 1, files: [], version: 1, dataEventId: 1 });
    assert.equal(ws.sent.length, 1, 'moduleDownloaded must always be sent');
    assert.equal(ws.closedWith, null);
});

test('closes the stream once backpressure exceeds the close threshold', async () => {
    const { model, capturedCallbacks } = setupModel();
    const ws = makeFakeWs();

    await model.start(ws, { type: 'epgStationLive', channelId: 1 });
    ws.bufferedAmount = 40 * 1024 * 1024; // > 32MB close threshold

    const send = capturedCallbacks[0];
    send({ type: 'pcr', pcrBase: 1, pcrExtension: 0 });

    assert.equal(ws.sent.length, 0);
    assert.equal(ws.closedWith.code, 4000);
});

test('cleans up when the websocket closes', async () => {
    const { model } = setupModel();
    const ws = makeFakeWs();

    await model.start(ws, { type: 'epgStationLive', channelId: 1 });
    ws.emit('close');

    // 2 度目の close は no-op (既に閉じている)
    ws.closedWith = null;
    ws.emit('close');
    assert.equal(ws.closedWith, null);
});

test('closes the websocket when the source stream ends (e.g. recorded file EOF)', async () => {
    let readStream;
    const decodeTS = () => new PassThrough();
    webBml.__setDecodeTSForTest(decodeTS);

    const model = new DataBroadcastingManageModel(
        makeLogger(),
        makeConfiguration(),
        makeChannelDB({ id: 1 }),
        makeMirakurunClientModel(() => {
            readStream = new PassThrough();

            return readStream;
        }),
        makeVideoUtil(() => '/tmp/dummy.ts'),
        makeRouter(() => {
            readStream = new PassThrough();
            return readStream;
        }),
    );

    const ws = makeFakeWs();
    await model.start(ws, { type: 'epgStationLive', channelId: 1 });

    readStream.emit('close');

    assert.equal(ws.closedWith.code, 4000);
});

test('socket を閉じた後に取得が完了した元ストリームを破棄する', async () => {
    const { model } = setupModel();
    const { promise, resolve } = Promise.withResolvers();
    const source = new PassThrough();
    model.createSourceStream = () => promise;
    const ws = makeFakeWs();
    const started = model.start(ws, { type: 'epgStationLive', channelId: 1 });
    ws.readyState = CLOSED;
    ws.emit('close');
    resolve(source);
    await started;
    assert.equal(source.destroyed, true);
    assert.equal(model.streams.size, 0);
});

test('元ストリーム取得中の接続も同時実行枠に数える', async () => {
    const { model } = setupModel({ maxStreams: 1 });
    const { promise, resolve } = Promise.withResolvers();
    let attempts = 0;
    model.createSourceStream = () => { attempts++; return promise; };
    const ws1 = makeFakeWs();
    const ws2 = makeFakeWs();
    const started = model.start(ws1, { type: 'epgStationLive', channelId: 1 });
    const second = model.start(ws2, { type: 'epgStationLive', channelId: 1 });
    resolve(new PassThrough());
    await Promise.all([started, second]);
    assert.equal(attempts, 1);
    assert.equal(ws2.closedWith.code, 4000);
    ws1.emit('close');
});

test('デコーダのエラーで元ストリームと接続を閉じる', async () => {
    const decoder = new PassThrough();
    const source = new PassThrough();
    const { model } = setupModel({ decodeTS: () => decoder });
    model.createSourceStream = async () => source;
    const ws = makeFakeWs();
    await model.start(ws, { type: 'epgStationLive', channelId: 1 });
    assert.doesNotThrow(() => decoder.emit('error', new Error('synthetic decoder failure')));
    assert.equal(source.destroyed, true);
    assert.equal(ws.closedWith.code, 4000);
});

test('デコーダ生成に失敗したとき元ストリームを残さず枠を返す', async () => {
    const source = new PassThrough();
    const { model } = setupModel({ maxStreams: 1, decodeTS: () => { throw new Error('setup failed'); } });
    model.createSourceStream = async () => source;
    const ws = makeFakeWs();
    await model.start(ws, { type: 'epgStationLive', channelId: 1 });
    assert.equal(source.destroyed, true);
    assert.equal(ws.closedWith.code, 1011);
    assert.equal(model.streams.size, 0);
    assert.equal(model.startingCount, 0);
});

test('録画データ放送はpath解決前に参照を取得し、開始途中のWS切断でも解放する',async t=>{
    const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
    const container=require('../../dist/model/ModelContainer').default;
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'epgs-bml-lease-'));
    const file=path.join(dir,'record.ts');await fs.writeFile(file,Buffer.alloc(188));
    let active=0;
    container.bind('IIPCClient').toConstantValue({acquireRecordingFileReference:async()=>{active++;return async()=>{active--;};}});
    t.after(async()=>{container.unbind('IIPCClient');await fs.rm(dir,{recursive:true,force:true});});
    const {model}=setupModel({filePath:file});
    const ws=makeFakeWs();let ready;
    model.videoUtil.getFullFilePathFromId=async()=>{
        assert.equal(active,1);return new Promise(r=>ready=r);
    };
    const starting=model.start(ws,{type:'epgStationRecorded',videoFileId:7});
    while(!ready)await new Promise(r=>setImmediate(r));
    ws.emit('close');ready(file);await starting;
    for(let i=0;active&&i<100;i++)await new Promise(r=>setTimeout(r,5));
    assert.equal(active,0);assert.equal(model.streams.size,0);
});
test('録画データ放送のdecode初期化失敗でも参照を解放する',async t=>{
    const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
    const container=require('../../dist/model/ModelContainer').default;
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'epgs-bml-decode-'));
    const file=path.join(dir,'record.ts');await fs.writeFile(file,Buffer.alloc(188));
    let active=0;
    container.bind('IIPCClient').toConstantValue({acquireRecordingFileReference:async()=>{active++;return async()=>{active--;};}});
    t.after(async()=>{container.unbind('IIPCClient');await fs.rm(dir,{recursive:true,force:true});});
    const {model}=setupModel({filePath:file,decodeTS:()=>{throw Error('decode init failed');}});
    const ws=makeFakeWs();await model.start(ws,{type:'epgStationRecorded',videoFileId:7});
    for(let i=0;active&&i<100;i++)await new Promise(r=>setTimeout(r,5));
    assert.equal(active,0);assert.equal(ws.closedWith.code,1011);
});
