'use strict';
require('reflect-metadata');
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const container=require('../../dist/model/ModelContainer').default;
const Encoder=require('../../dist/model/service/encode/EncoderModel').default;
const FileManager=require('../../dist/model/service/encode/EncodeFileManageModel').default;

const logger={getLogger:()=>({encode:{info(){},warn(){},error(){},debug(){}},system:{info(){},warn(){},error(){},debug(){}}})};
async function fixture(t,create){
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'epgs-encoder-reference-'));
    const input=path.join(dir,'original.ts');await fs.writeFile(input,Buffer.alloc(8192));
    const reported=path.join(dir,'actual.mp4');
    let active=0;
    container.bind('IIPCClient').toConstantValue({acquireRecordingFileReference:async()=>{
        active++;return async()=>{active--;};
    }});
    t.after(async()=>{container.unbind('IIPCClient');await fs.rm(dir,{recursive:true,force:true});});
    const now=Date.now();
    const config={encode:[{name:'test',id:'test',suffix:'.mp4',cmd:'test'}],ffmpeg:'ffmpeg',ffprobe:'ffprobe'};
    const model=new Encoder(logger,{getConfig:()=>config},{create:option=>create(option,reported)},new FileManager(),
        {findId:async()=>{assert.equal(active,1);return {id:7};}},
        {findId:async()=>({id:8,channelId:1,name:'test',halfWidthName:'test',startAt:now,endAt:now+60000,duration:60000})},
        {findId:async()=>({id:1,name:'ch'})},
        {getFullFilePathFromId:async()=>input,getParentDirPath:()=>dir},
        {emitUpdateEncodeProgress(){}},{formatFilePathString:async s=>s});
    model.setOption({encodeId:1,sourceVideoFileId:7,recordedId:8,parentDir:'A',mode:'test',removeOriginal:false});
    return {model,input,reported,active:()=>active};
}
test('実子プロセスclose後に最後のoutput報告を受け、参照を完了処理へ引き継ぐ',async t=>{
    const f=await fixture(t,async(_opt,reported)=>spawn(process.execPath,['-e',
        'require("node:fs").writeFileSync(process.argv[1],Buffer.alloc(2*1024*1024));process.stdout.write(JSON.stringify({type:"output",path:process.argv[1]}))',
        reported],{stdio:['ignore','pipe','pipe']}));
    const result=new Promise(resolve=>f.model.setOnFinish((error,file,release)=>resolve({error,file,release})));
    await f.model.start();
    const finished=await result;
    assert.equal(finished.error,false);
    assert.equal(finished.file,f.reported);
    assert.equal(f.active(),1);
    await finished.release();await finished.release();
    assert.equal(f.active(),0);
    assert.equal((await fs.stat(f.input)).size,8192);
});
test('エンコーダ生成失敗時に参照と出力名予約を解放する',async t=>{
    const f=await fixture(t,async()=>{throw Error('EncodeProcessManageModelCreateError');});
    await assert.rejects(f.model.start(),/EncodeProcessManageModelCreateError/);
    await new Promise(r=>setImmediate(r));
    assert.equal(f.active(),0);
    assert.equal(f.model.fileManager.usedFileNameIndex.size,0);
});

test('実Encoderの入力パス取得待ちに起動権が失効しても、子生成なしで予約と参照を返す',async t=>{
    let calls=0,release;const f=await fixture(t,async()=>{calls++;throw Error('unexpected spawn');});
    const lookup=f.model.videoUtil.getFullFilePathFromId;
    f.model.videoUtil.getFullFilePathFromId=async(...args)=>{await new Promise(r=>release=r);return lookup(...args);};
    let admitted=true;const promise=f.model.start(()=>admitted);
    while(!release)await new Promise(r=>setImmediate(r));
    admitted=false;release();await assert.rejects(promise,/EncodeAdmissionClosed/);await new Promise(r=>setImmediate(r));
    assert.equal(calls,0);assert.equal(f.active(),0);assert.equal(f.model.fileManager.usedFileNameIndex.size,0);
});
