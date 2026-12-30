'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const { ResponseSink } = require('../../dist/model/dlna/playback/DlnaExternalStreamSource');
const DlnaExternalStreamSourceFactory = require('../../dist/model/dlna/playback/DlnaExternalStreamSource').default;
const StreamApiModel = require('../../dist/model/api/stream/StreamApiModel').default;
const RecordedStreamModel = require('../../dist/model/service/stream/RecordedStreamModel').default;
const HLSMemoryStoreModel = require('../../dist/model/service/stream/util/HLSMemoryStoreModel').default;

const readAll = async stream => {
    const chunks = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
};

test('ResponseSink: 書いたデータが Readable から読め、end で閉じる', async () => {
    const sink = new ResponseSink();
    sink.write(Buffer.from('abc'));
    sink.write(Buffer.from('def'));
    sink.end();
    assert.equal(sink.headersSent, true);
    assert.equal((await readAll(sink.output)).toString(), 'abcdef');
});

test('ResponseSink: データが無いまま 4xx/5xx で終わったら error で閉じる (上流の失敗を入力の失敗として伝える)', async () => {
    const sink = new ResponseSink();
    sink.statusCode = 502;
    sink.end();
    await assert.rejects(readAll(sink.output), /ExternalSourceStatus502/u);
});

test('ResponseSink: データを送った後は、終端のステータスにかかわらず正常終了とする', async () => {
    const sink = new ResponseSink();
    sink.write(Buffer.from('x'));
    sink.statusCode = 500;
    sink.end();
    assert.equal((await readAll(sink.output)).toString(), 'x');
});

test('ResponseSink: 受け皿を閉じると close が中継側へ伝わる (機器の接続を止められる)', async () => {
    const sink = new ResponseSink();
    let closed = false;
    sink.once('close', () => {
        closed = true;
    });
    sink.output.resume();
    sink.output.destroy();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(closed, true);
    assert.equal(sink.destroyed, true);
});

const availability = (overrides = {}) => ({
    status: 'unconfirmed',
    reason: null,
    resources: [{ index: 2, durationMs: 120000, supportsTimeSeek: true, ...overrides }],
});

const makeFactory = ({ resource, feedServe, proxyStream, avail = availability() }) =>
    new DlnaExternalStreamSourceFactory(
        { getPlaybackResource: async () => resource, getPlaybackAvailability: async () => avail },
        { serve: feedServe ?? (async () => {}) },
        { stream: proxyStream ?? (async () => {}) },
    );

test('外部入力の工場: 見つからない・利用不可・上流エラーは固定のエラーにする', async () => {
    for (const [status, message] of [
        ['notFound', 'ExternalSourceNotFound'],
        ['conflict', 'ExternalSourceUnavailable'],
        ['unavailable', 'ExternalSourceBadGateway'],
    ]) {
        await assert.rejects(makeFactory({ resource: { status } }).create(1, 2, 2), { message });
    }
});

test('外部入力の工場: DTCP-IP は復号中継 (feed) を使い、開始位置を時間範囲で渡し、保護録画として扱う', async () => {
    const targets = [];
    const factory = makeFactory({
        resource: { status: 'dtcp', resourceIndex: 2, mimeType: 'video/vnd.dlna.mpeg-tts' },
        feedServe: async (_req, res, target) => {
            targets.push(target);
            res.write(Buffer.from('decrypted'));
            res.end();
        },
    });
    const source = await factory.create(7, 9, 2);
    assert.equal(source.isProtected, true);
    assert.equal(source.durationSec, 120);
    assert.equal(source.supportsTimeSeek, true);
    assert.equal((await readAll(await source.open(null))).toString(), 'decrypted');
    assert.equal((await readAll(await source.open(30000))).toString(), 'decrypted');
    assert.equal(targets[0].timeRange, null);
    assert.deepEqual(targets[1].timeRange, { startMs: 30000, endMs: null });
    assert.deepEqual(
        { deviceId: targets[0].deviceId, itemId: targets[0].itemId, resourceIndex: targets[0].resourceIndex },
        { deviceId: 7, itemId: 9, resourceIndex: 2 },
    );
});

test('外部入力の工場: 非保護は HTTP 中継 (proxy) を使い、読み手が閉じたら中継へ切断を伝える', async () => {
    let aborted = false;
    const factory = makeFactory({
        resource: {
            status: 'ok',
            url: 'http://192.168.0.5/a.ts',
            location: 'http://192.168.0.5/d.xml',
            mimeType: null,
        },
        proxyStream: async (req, res) => {
            req.once('aborted', () => {
                aborted = true;
            });
            // TS ではないデータでも、壊さずに通る (判定の上限を超える量)
                res.write(Buffer.alloc(32 * 1024, 0x55));
        },
    });
    const source = await factory.create(1, 2, 2);
    assert.equal(source.isProtected, false);
    const stream = await source.open(null);
    await new Promise(resolve => stream.once('data', resolve));
    stream.destroy();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(aborted, true);
});

test('外部入力の工場: 長さ・時間シークが分からなくても入力は作れる', async () => {
    const factory = new DlnaExternalStreamSourceFactory(
        {
            getPlaybackResource: async () => ({ status: 'dtcp', resourceIndex: 2, mimeType: null }),
            getPlaybackAvailability: async () => {
                throw new Error('x');
            },
        },
        { serve: async () => {} },
        { stream: async () => {} },
    );
    const source = await factory.create(1, 2, 2);
    assert.equal(source.durationSec, null);
    assert.equal(source.supportsTimeSeek, false);
});

const profiles = ['m2tsll', 'hls'].map(container => ({ id: `${container}-720`, container, cmd: `${container}-cmd` }));
const makeApiModel = ({ factory, calls }) => {
    const makeStream = () => ({
        setOption: (option, displayMode) => calls.push({ option, displayMode }),
        getStream: () => ({}),
    });
    return new StreamApiModel(
        async () => ({}),
        async () => ({}),
        async () => makeStream(),
        async () => makeStream(),
        { start: async () => 5 },
        {
            getRecordedProfiles: kind => {
                calls.push({ kind });
                return profiles;
            },
            resolveLegacyMode: (_kind, container, mode) =>
                mode === 0 ? (profiles.find(p => p.container === container) ?? null) : null,
        },
        {},
        { findId: async () => assert.fail('外部録画は DB の動画ファイルを引かない') },
        {},
        {},
        {},
        undefined,
        undefined,
        undefined,
        undefined,
        factory,
    );
};

test('外部録画の配信: 画質は元 TS の録画と同じ設定 (recorded.ts) から選び、入力を渡す', async () => {
    const calls = [];
    const source = { open: async () => new PassThrough(), durationSec: 60, supportsTimeSeek: false, isProtected: true };
    const model = makeApiModel({ factory: { create: async () => source }, calls });
    await model.startExternalM2TsLLStream({
        deviceId: 1,
        itemId: 2,
        resourceIndex: 2,
        playPosition: 0,
        mode: 0,
        profile: 'm2tsll-720',
    });
    const streamId = await model.startExternalHLSStream({
        deviceId: 1,
        itemId: 2,
        resourceIndex: 2,
        playPosition: 0,
        profile: 'hls-720',
    });
    assert.equal(streamId, 5);
    const options = calls.filter(call => call.option).map(call => call.option);
    assert.deepEqual(
        options.map(option => option.cmd),
        ['m2tsll-cmd', 'hls-cmd'],
    );
    assert.deepEqual(
        options.map(option => option.container),
        ['m2tsll', 'hls'],
    );
    for (const option of options) {
        assert.equal(option.videoFileId, 0);
        assert.equal(option.externalSource, source);
    }
    assert.ok(
        calls.some(call => call.kind === 'ts'),
        'recordedTs 用のプロファイルを使う',
    );
});

test('外部録画の配信: 入力の工場が無ければ ExternalSourceUnavailable', async () => {
    const model = makeApiModel({ factory: undefined, calls: [] });
    await assert.rejects(
        model.startExternalM2TsLLStream({
            deviceId: 1,
            itemId: 2,
            resourceIndex: 2,
            playPosition: 0,
            profile: 'm2tsll-720',
        }),
        { message: 'ExternalSourceUnavailable' },
    );
});

// --- RecordedStreamBaseModel の外部入力 ---
const logger = {
    getLogger: () => ({
        stream: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
        system: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
    }),
};
const makeProc = () => {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.exitCode = null;
    proc.kill = () => {
        proc.exitCode = 0;
    };
    return proc;
};
const makeStreamModel = () => {
    const processManager = {
        calls: [],
        procs: [],
        create: async option => {
            processManager.calls.push(option);
            const p = makeProc();
            processManager.procs.push(p);
            return p;
        },
    };
    const fail = () => assert.fail('外部録画は DB・ファイルを使わない');
    const model = new RecordedStreamModel(
        { getConfig: () => ({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', streamFilePath: '/tmp' }) },
        logger,
        processManager,
        { setOption: () => {}, deleteAllFiles: async () => {} },
        { notifyClient: () => {} },
        { findId: fail },
        { findId: fail },
        { getFullFilePathFromId: fail, getAudioTracks: fail },
        new HLSMemoryStoreModel(logger),
        { analyzeRecordedFile: fail },
    );
    return { model, processManager };
};

test('配信本体: 外部入力はエンコーダの標準入力へ流れ、ファイルパス入力を使わない', async () => {
    const { model, processManager } = makeStreamModel();
    const input = new PassThrough();
    let openedWith = 'unset';
    model.setOption(
        {
            videoFileId: 0,
            playPosition: 0,
            container: 'm2tsll',
            cmd: '%FFMPEG% -i pipe:0 -f mpegts pipe:1',
            externalSource: {
                open: async startMs => {
                    openedWith = startMs;
                    return input;
                },
                durationSec: 60,
                supportsTimeSeek: false,
                isProtected: true,
            },
        },
        0,
    );
    await model.start(1);
    assert.equal(openedWith, null);
    assert.equal(processManager.calls[0].input, null);
    assert.match(processManager.calls[0].cmd, /^ffmpeg -i pipe:0/u);
    const received = [];
    processManager.procs[0].stdin.on('data', chunk => received.push(Buffer.from(chunk)));
    input.write(Buffer.from('ts-data'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(Buffer.concat(received).toString(), 'ts-data');
    await model.stop();
});

test('配信本体: 時間シーク未対応の外部入力は開始位置の指定を拒否し、対応していれば機器へミリ秒で渡す', async () => {
    const first = makeStreamModel();
    first.model.setOption(
        {
            videoFileId: 0,
            playPosition: 30,
            container: 'm2tsll',
            cmd: '%FFMPEG% -i pipe:0 -f mpegts pipe:1',
            externalSource: {
                open: async () => {
                    assert.fail('開かない');
                },
                durationSec: 600,
                supportsTimeSeek: false,
                isProtected: false,
            },
        },
        0,
    );
    await assert.rejects(first.model.start(1), { message: 'ExternalSeekUnsupported' });

    let startMs = 'unset';
    const second = makeStreamModel();
    second.model.setOption(
        {
            videoFileId: 0,
            playPosition: 30,
            container: 'm2tsll',
            cmd: '%FFMPEG% -i pipe:0 -f mpegts pipe:1',
            externalSource: {
                open: async value => {
                    startMs = value;
                    return new PassThrough();
                },
                durationSec: 600,
                supportsTimeSeek: true,
                isProtected: true,
            },
        },
        0,
    );
    await second.model.start(1);
    assert.equal(startMs, 30000);
    await second.model.stop();
});

test('録画HLSはDB取得前に参照を取得し、停止後も子closeまで保持する',async t=>{
    const container=require('../../dist/model/ModelContainer').default;
    const RecordedHLSStreamModel=require('../../dist/model/service/stream/RecordedHLSStreamModel').default;
    const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'epgs-hls-ref-'));
    const file=path.join(dir,'video.mp4');await fs.writeFile(file,Buffer.alloc(100));
    let active=0;
    container.bind('IIPCClient').toConstantValue({acquireRecordingFileReference:async()=>{active++;return async()=>{active--;};}});
    t.after(async()=>{container.unbind('IIPCClient');await fs.rm(dir,{recursive:true,force:true});});
    const child=makeProc();
    const model=new RecordedHLSStreamModel(
        {getConfig:()=>({ffmpeg:'ffmpeg',ffprobe:'ffprobe',streamFilePath:dir})},logger,
        {create:async()=>child},{setOption(){},deleteAllFiles:async()=>{}},{notifyClient(){}},
        {findId:async()=>{assert.equal(active,1);return {id:7,recordedId:8,type:'encoded'};}},
        {findId:async()=>({id:8,isRecording:false})},
        {getFullFilePathFromId:async()=>file,getAudioTracks:async()=>[]},
        new HLSMemoryStoreModel(logger),
    );
    model.getVideoInfo=async()=>({duration:30,size:100,bitRate:100});
    model.setOption({videoFileId:7,playPosition:0,cmd:'%FFMPEG% -i %INPUT% -f mp4 pipe:1'},0);
    await model.start(1);assert.equal(active,1);
    await model.stop();assert.equal(active,1);
    child.emit('close',0);
    await new Promise(r=>setImmediate(r));assert.equal(active,0);
});
test('録画配信の開始失敗で参照を解放する',async t=>{
    const container=require('../../dist/model/ModelContainer').default;
    let active=0;
    container.bind('IIPCClient').toConstantValue({acquireRecordingFileReference:async()=>{active++;return async()=>{active--;};}});
    t.after(()=>container.unbind('IIPCClient'));
    const {model}=makeStreamModel();
    model.setVideFileInfo=async()=>{assert.equal(active,1);throw Error('missing file');};
    model.setOption({videoFileId:7,playPosition:0,cmd:'ffmpeg'},0);
    await assert.rejects(model.start(1),/missing file/);
    await new Promise(r=>setImmediate(r));assert.equal(active,0);
});
