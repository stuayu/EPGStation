'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const EncodeFinishModel = require('../../dist/model/service/encode/EncodeFinishModel').default;

const logger = {
    getLogger: () => ({
        system: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
        encode: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    }),
};

function createFakes() {
    const addVideoFileCalls = [];
    const emitFinishEncodeCalls = [];
    const analyzeAllCalls = [];
    const thumbnailReplaceRecordedCalls = [];
    const deleteVideoFileCalls = [];
    const deleteEncodedOriginalCalls = [];
    const errorEncodeCalls = [];

    const socket = {
        notifyClient: () => {},
        notifyUpdateEncodeProgress: () => {},
    };

    const ipc = {
        recorded: {
            addVideoFile: async option => {
                addVideoFileCalls.push(option);
                return 100;
            },
            deleteVideoFile: async (...args) => {
                deleteVideoFileCalls.push(args);
            },
            deleteEncodedOriginal: async (...args) => {
                deleteEncodedOriginalCalls.push(args);
            },
            updateVideoFileSize: async () => {},
        },
        encodeEvent: {
            emitFinishEncode: async info => {
                emitFinishEncodeCalls.push(info);
            },
        },
        thumbnail: {
            replaceRecorded: async (recordedId, videoFileId) => {
                thumbnailReplaceRecordedCalls.push({ recordedId, videoFileId });
            },
        },
    };

    const videoFileAnalyzeModel = {
        analyzeAll: async videoFileId => {
            analyzeAllCalls.push(videoFileId);
        },
    };

    // set() が呼ぶコールバック登録を横取りするだけの簡易 IEncodeEvent
    let finishEncodeCallback = null;
    const encodeEvent = {
        emitErrorEncode: () => {
            errorEncodeCalls.push(true);
        },
        setAddEncode: () => {},
        setCancelEncode: () => {},
        setFinishEncode: cb => {
            finishEncodeCallback = cb;
        },
        setErrorEncode: () => {},
        setUpdateEncodeProgress: () => {},
    };

    return {
        addVideoFileCalls,
        emitFinishEncodeCalls,
        analyzeAllCalls,
        thumbnailReplaceRecordedCalls,
        deleteVideoFileCalls,
        deleteEncodedOriginalCalls,
        errorEncodeCalls,
        socket,
        ipc,
        encodeEvent,
        videoFileAnalyzeModel,
        getFinishEncodeCallback: () => finishEncodeCallback,
    };
}

function createModel(fakes) {
    return new EncodeFinishModel(logger, fakes.socket, fakes.ipc, fakes.encodeEvent, fakes.videoFileAnalyzeModel);
}

function baseInfo(overrides) {
    return Object.assign(
        {
            recordedId: 1,
            videoFileId: 10,
            parentDirName: 'encode',
            filePath: 'output.mp4',
            fullOutputPath: '/data/encode/output.mp4',
            mode: 'H.264',
            removeOriginal: false,
        },
        overrides,
    );
}

// video_file.type はストリーミングパイプライン選択 (StreamProfileManageModel.getRecordedProfiles /
// StreamApiModel) にも使われるため、拡張子に関わらずエンコード出力は常に 'encoded' として登録する。
// tsreplace 系 (.hevc.ts のように出力拡張子が .ts のまま) であっても、実体はシーク可能な
// 処理済みファイルなので 'ts' (生の放送 TS 前提のパイプ入力パイプライン) にしてはいけない。
// TS 解析 (PSI/SI) の対象判定は type ではなく拡張子で別途行う (VideoFileAnalyzeModel を参照)
test('出力のDB登録に失敗したら元録画を削除せずエラーを通知する', async () => {
    const fakes = createFakes();
    fakes.ipc.recorded.addVideoFile = async () => {
        throw new Error('database unavailable');
    };
    const model = createModel(fakes);
    model.set();

    await fakes.getFinishEncodeCallback()(baseInfo({ removeOriginal: true }));

    assert.deepEqual(fakes.deleteVideoFileCalls, []);
    assert.deepEqual(fakes.deleteEncodedOriginalCalls, []);
    assert.equal(fakes.emitFinishEncodeCalls.length, 0);
    assert.equal(fakes.errorEncodeCalls.length, 1);
});

test('エンコード出力の解析に失敗したら元録画を削除せずエラーを通知する', async () => {
    const fakes = createFakes();
    fakes.videoFileAnalyzeModel.analyzeAll = async () => {
        throw new Error('analysis failed');
    };
    const model = createModel(fakes);
    model.set();

    await fakes.getFinishEncodeCallback()(baseInfo({ removeOriginal: true }));

    assert.deepEqual(fakes.deleteVideoFileCalls, []);
    assert.deepEqual(fakes.deleteEncodedOriginalCalls, []);
    assert.equal(fakes.emitFinishEncodeCalls.length, 0);
    assert.equal(fakes.errorEncodeCalls.length, 1);
});

test('元ファイルのサイズ更新に失敗したら削除せずエラーを通知する', async () => {
    const fakes = createFakes();
    fakes.ipc.recorded.updateVideoFileSize = async () => {
        throw new Error('database unavailable');
    };
    const model = createModel(fakes);
    model.set();

    await fakes.getFinishEncodeCallback()(baseInfo({ fullOutputPath: null, filePath: null, removeOriginal: true }));

    assert.deepEqual(fakes.deleteVideoFileCalls, []);
    assert.deepEqual(fakes.deleteEncodedOriginalCalls, []);
    assert.equal(fakes.emitFinishEncodeCalls.length, 0);
    assert.equal(fakes.errorEncodeCalls.length, 1);
});

test('サムネイル更新だけが失敗しても検証済み出力を保持して完了通知する', async () => {
    const fakes = createFakes();
    fakes.ipc.thumbnail.replaceRecorded = async () => {
        throw new Error('thumbnail service unavailable');
    };
    fakes.videoFileAnalyzeModel.analyzeMetadata = async id => ({
        videoFileId: id,
        duration: 30,
        size: 1000,
        videoCodec: 'h264',
    });
    const model = createModel(fakes);
    model.set();

    await fakes.getFinishEncodeCallback()(baseInfo({ removeOriginal: true }));

    assert.deepEqual(fakes.deleteEncodedOriginalCalls, [[10, 100]]);
    assert.equal(fakes.emitFinishEncodeCalls.length, 1);
    assert.equal(fakes.emitFinishEncodeCalls[0].videoFileId, 100);
    assert.equal(fakes.errorEncodeCalls.length, 0);
});

test('出力を作らないエンコードでは removeOriginal が有効でも元録画を削除しない', async () => {
    const fakes = createFakes();
    const model = createModel(fakes);
    model.set();

    await fakes.getFinishEncodeCallback()(baseInfo({ fullOutputPath: null, filePath: null, removeOriginal: true }));

    assert.deepEqual(fakes.deleteVideoFileCalls, []);
    assert.deepEqual(fakes.deleteEncodedOriginalCalls, []);
    assert.equal(fakes.emitFinishEncodeCalls.length, 1);
    assert.equal(fakes.errorEncodeCalls.length, 0);
});

test('返却された動画ファイル ID が元 ID と一致する場合は同じレコードを削除しない', async () => {
    const fakes = createFakes();
    fakes.ipc.recorded.addVideoFile = async () => 10;
    const model = createModel(fakes);
    model.set();

    await fakes.getFinishEncodeCallback()(baseInfo({ removeOriginal: true }));

    assert.deepEqual(fakes.deleteVideoFileCalls, []);
    assert.deepEqual(fakes.deleteEncodedOriginalCalls, []);
    assert.equal(fakes.emitFinishEncodeCalls[0].videoFileId, 10);
});

test('tsreplace 系 (.ts 拡張子のまま) の出力も type: encoded として登録される', async () => {
    const fakes = createFakes();
    const model = createModel(fakes);
    model.set();

    await fakes.getFinishEncodeCallback()(baseInfo({ filePath: 'output.hevc.ts' }));

    assert.equal(fakes.addVideoFileCalls.length, 1);
    assert.equal(fakes.addVideoFileCalls[0].type, 'encoded');
});

test('エンコード出力を登録した直後に TS/ffprobe の再解析を実行する', async () => {
    const fakes = createFakes();
    const model = createModel(fakes);
    model.set();

    await fakes.getFinishEncodeCallback()(baseInfo({ filePath: 'output.hevc.ts' }));

    assert.deepEqual(fakes.analyzeAllCalls, [100]);
});

test('エンコード出力の登録後に既存サムネイルを新しい動画から差し替える', async () => {
    const fakes = createFakes();
    const model = createModel(fakes);
    model.set();

    await fakes.getFinishEncodeCallback()(baseInfo());

    assert.deepEqual(fakes.thumbnailReplaceRecordedCalls, [{ recordedId: 1, videoFileId: 100 }]);
});

test('完全な再マルチプレクス (.mp4) の出力も type: encoded として登録される', async () => {
    const fakes = createFakes();
    const model = createModel(fakes);
    model.set();

    await fakes.getFinishEncodeCallback()(baseInfo({ filePath: 'output.mp4' }));

    assert.equal(fakes.addVideoFileCalls.length, 1);
    assert.equal(fakes.addVideoFileCalls[0].type, 'encoded');
    assert.deepEqual(fakes.analyzeAllCalls, [100]);
});

test('.mkv の出力も type: encoded として登録される', async () => {
    const fakes = createFakes();
    const model = createModel(fakes);
    model.set();

    await fakes.getFinishEncodeCallback()(baseInfo({ filePath: 'output.mkv' }));

    assert.equal(fakes.addVideoFileCalls.length, 1);
    assert.equal(fakes.addVideoFileCalls[0].type, 'encoded');
    assert.deepEqual(fakes.analyzeAllCalls, [100]);
});

test('fullOutputPath が null (ファイルサイズ更新のみ) の場合は addVideoFile と再解析を呼ばない', async () => {
    const fakes = createFakes();
    const model = createModel(fakes);
    model.set();

    await fakes.getFinishEncodeCallback()(baseInfo({ fullOutputPath: null, filePath: null }));

    assert.equal(fakes.addVideoFileCalls.length, 0);
    assert.equal(fakes.analyzeAllCalls.length, 0);
    assert.equal(fakes.thumbnailReplaceRecordedCalls.length, 0);
});

test('原本削除は出力登録・解析・サムネイル・参照解放の後だけ実施する',async()=>{
    const f=createFakes(),order=[];
    f.ipc.recorded.addVideoFile=async()=>{order.push('register');return 100;};
    f.videoFileAnalyzeModel.analyzeAll=async()=>{order.push('analyze');};
    f.ipc.thumbnail.replaceRecorded=async()=>{order.push('thumbnail');};
    f.videoFileAnalyzeModel.analyzeMetadata=async id=>{order.push('verify:'+id);return {videoFileId:id,duration:30,size:1000,videoCodec:'h264'};};
    f.ipc.recorded.deleteEncodedOriginal=async (id,output)=>{assert.equal(id,10);assert.equal(output,100);order.push('delete');};
    const m=createModel(f);m.set();
    await f.getFinishEncodeCallback()(baseInfo({removeOriginal:true,releaseReference:async()=>order.push('release')}));
    assert.deepEqual(order,['register','analyze','thumbnail','verify:10','verify:100','release','delete']);
});
test('DB登録失敗・不正メタデータ・出力なし・リース解除失敗では元TSを保持する',async()=>{
    for(const mode of ['register','metadata','no-output','release','same-id']){
        const f=createFakes();let released=0;
        f.ipc.recorded.deleteEncodedOriginal=async()=>assert.fail('must retain original: '+mode);
        f.ipc.recorded.addVideoFile=async()=>{if(mode==='register')throw Error('DB offline');return mode==='same-id'?10:100;};
        f.videoFileAnalyzeModel.analyzeMetadata=async id=>({videoFileId:id,duration:mode==='metadata'&&id===100?null:30,size:1000,videoCodec:'h264'});
        const m=createModel(f);m.set();
        await f.getFinishEncodeCallback()(baseInfo({removeOriginal:true,
            ...(mode==='no-output'?{filePath:null,fullOutputPath:null}:{}),
            releaseReference:async()=>{released++;if(mode==='release')throw Error('IPCTimeout');}}));
        assert.equal(released,1);
        assert.equal(f.emitFinishEncodeCalls.length,mode==='register'?0:1);
    }
});
test('別の参照が存在して原本削除を拒否された場合でも完了通知を送る',async()=>{
    const f=createFakes();
    f.videoFileAnalyzeModel.analyzeMetadata=async id=>({videoFileId:id,duration:30,size:1000,videoCodec:'h264'});
    f.ipc.recorded.deleteEncodedOriginal=async()=>{throw Error('RecordingFileReferenceBusy');};
    const m=createModel(f);m.set();
    await f.getFinishEncodeCallback()(baseInfo({removeOriginal:true}));
    assert.equal(f.emitFinishEncodeCalls[0].videoFileId,100);
});

test('原本削除の判定は短縮・音声消失・映像消失・不明な期間を拒否する',()=>{
    const {canRemoveOriginalAfterEncode}=require('../../dist/model/service/encode/EncodeFinishModel');
    const source={duration:1800,size:100000000,videoCodec:'mpeg2video',audioCodec:'aac'};
    const output={duration:1797,size:20000000,videoCodec:'hevc',audioCodec:'aac'};
    assert.equal(canRemoveOriginalAfterEncode(source,output),true);
    for(const candidate of [{...output,duration:1780},{...output,duration:null},{...output,size:0},{...output,audioCodec:null},{...output,videoCodec:null}])
        assert.equal(canRemoveOriginalAfterEncode(source,candidate),false);
    assert.equal(canRemoveOriginalAfterEncode({...source,duration:NaN},output),false);
});

test('削除応答の喪失は成功でも削除拒否でもなく未確認、hold移行後は削除命令を発行しない',async()=>{
 for(const admitted of [true,false]){
    const f=createFakes();let calls=0,ack;
    f.videoFileAnalyzeModel.analyzeMetadata=async id=>({videoFileId:id,duration:30,size:1000,videoCodec:'h264'});
    f.ipc.recorded.deleteEncodedOriginal=async()=>{calls++;throw Error('reply lost');};
    const m=createModel(f);m.set();await f.getFinishEncodeCallback()(baseInfo({removeOriginal:true,canDeleteOriginal:()=>admitted,acknowledgeOutcome:v=>{ack=v;}}));
    assert.equal(calls,admitted?1:0);assert.equal(ack,!admitted);
 }
});
