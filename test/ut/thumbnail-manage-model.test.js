'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const runner = path.join(__dirname, '..', 'support', 'thumbnail-manage-model-runner.js');

function runScenario(name) {
    const env = { ...process.env };
    delete env.NODE_V8_COVERAGE;
    const result = spawnSync(process.execPath, [runner, name], { encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr || result.stdout);
}

test('既存DB行と画像を削除してから指定した動画ファイルを生成キューへ追加する', () => {
    runScenario('replaceRecorded');
});

test('別録画の動画ファイルはサムネイルを削除する前に拒否する', () => {
    runScenario('rejectForeignVideoFile');
});

test('サムネイル削除はDB行と画像を削除してイベントを通知する', () => {
    runScenario('deleteThumbnail');
});

test('公開再生成経路は従来どおり先頭動画とprofileを使う', () => {
    runScenario('regenerateRecorded');
});

test('公開再生成経路は最新IDのencoded動画を優先する', () => {
    runScenario('regenerateRecordedPrefersLatestEncoded');
});

test('チャプターはencoded動画だけ読み、生TSでは読まない', () => {
    runScenario('chaptersOnlyForEncoded');
});

test('encoded動画のチャプター読取失敗時も元候補で継続する', () => {
    runScenario('chapterFailureContinues');
});

test('サムネイルのファイル名衝突回避とposter寸法を解決する', () => {
    runScenario('filenameAndSizeHelpers');
});

test('同じ動画の待機中・実行中の重複追加は1件にまとめ、完了後は再追加できる', () => {
    runScenario('duplicateQueue');
});

test('サムネイル生成失敗後も同じ動画を再追加できる', () => {
    runScenario('failedQueueCanRetry');
});

test('後処理のresize失敗でキューを停止させず後続ジョブを実行する', () => {
    runScenario('createFailureThenQueueProgresses');
});

test('meta保存失敗時にcreateをrejectし新規DB行と画像をロールバックする', () => {
    runScenario('metaFailureRejectsAndRollsBack');
});

test('ロールバックしても復元した旧世代の画像ファイルは残す', () => {
    runScenario('rollbackKeepsRestoredThumbnailFile');
});

test('サムネイル生成は実処理終了まで録画参照を保持し、排他中は生成を延期する',async()=>{
    require('reflect-metadata');
    const Model=require('../../dist/model/operator/thumbnail/ThumbnailManageModel').default;
    const {recordingFileReferences:r}=require('../../dist/model/operator/storage/RecordingFileReferences');
    const model=Object.create(Model.prototype);
    model.recordedDB={findId:async()=>({id:10,videoFiles:[{id:7,type:'ts',isExternalFile:false}]})};
    let finish,started=0;
    model.createInner=async()=>{
        started++;
        assert.equal(r.tryExclusive(10),null);
        await new Promise(resolve=>finish=resolve);
    };
    const lock=r.tryExclusive(10);assert.ok(lock);
    try{await assert.rejects(model.create(10),/RecordingFileReferenceBusy/);assert.equal(started,0);}
    finally{lock();}
    const pending=model.create(10);
    while(!finish)await new Promise(r=>setImmediate(r));
    const other=r.tryExclusive(11);assert.ok(other);other();
    finish();await pending;assert.equal(r.isBusy(),false);
});
