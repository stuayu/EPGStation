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
    assert.equal(fakes.emitFinishEncodeCalls.length, 0);
    assert.equal(fakes.errorEncodeCalls.length, 1);
});

test('サムネイル更新だけが失敗しても検証済み出力を保持して完了通知する', async () => {
    const fakes = createFakes();
    fakes.ipc.thumbnail.replaceRecorded = async () => {
        throw new Error('thumbnail service unavailable');
    };
    const model = createModel(fakes);
    model.set();

    await fakes.getFinishEncodeCallback()(baseInfo({ removeOriginal: true }));

    assert.deepEqual(fakes.deleteVideoFileCalls, [[10, true]]);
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
