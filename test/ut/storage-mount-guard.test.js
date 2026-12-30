'use strict';
require('reflect-metadata');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {assertStorageMount,validStorageMarker,isStorageFallbackError}=require('../../dist/model/operator/storage/StorageMountGuard');
const RecordingUtil=require('../../dist/model/operator/recording/RecordingUtilModel').default;
const DiskSpace=require('../../dist/util/DiskSpaceUtil').default;
const logger={getLogger:()=>({system:{info(){},debug(){},warn(){},error(){},fatal(){}}})};
const reserve={id:1,channelType:'GR',startAt:0,endAt:1000,recordedFormat:'test',directory:null,parentDirectoryName:null};
async function setup(t,options={}){
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'epgstation-mount-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const A={name:'A',path:path.join(root,'A'),mountMarker:'.mounted-a'};
    const B={name:'B',path:path.join(root,'B'),mountMarker:'.mounted-b'};
    await fs.mkdir(A.path);await fs.mkdir(B.path);
    await fs.writeFile(path.join(B.path,B.mountMarker),'');
    const config={recorded:[A,B],recordedFileExtension:'.ts',recording:{storageFallbackMarginMB:0,...options}};
    const lock={active:false,getExecution:async()=>{assert.equal(lock.active,false);lock.active=true;return '1';},unLockExecution:()=>{assert.equal(lock.active,true);lock.active=false;}};
    const model=new RecordingUtil(logger,{getConfig:()=>config},lock,{},{},{},{});
    model.formatFilePathString=async s=>s;
    model.getFreeBytes=async()=>1000000000;
    return {root,A,B,config,model,lock};
}
test('マーカーがない保存先には録画せず正常な候補を選ぶ',async t=>{
    const {A,B,model,lock}=await setup(t);
    const selected=await model.getRecPath({...reserve,directory:'shows'},true);
    assert.equal(selected.parendDir.name,'B');
    assert.equal(selected.fullPath,path.join(B.path,'shows','test.ts'));
    await assert.rejects(fs.access(path.join(A.path,'shows')),{code:'ENOENT'});
    await assert.rejects(fs.access(path.join(A.path,A.mountMarker)),{code:'ENOENT'});
    assert.equal(lock.active,false);
});
test('全保存先の確認が失敗した場合は勝手にディレクトリを作らない',async t=>{
    const {A,B,model,lock}=await setup(t);
    await fs.unlink(path.join(B.path,B.mountMarker));
    await fs.rmdir(A.path);
    await assert.rejects(model.getRecPath(reserve,true),{code:'STORAGE_MOUNT_UNAVAILABLE'});
    await assert.rejects(fs.access(A.path),{code:'ENOENT'});
    assert.equal(lock.active,false);
});
test('正常なローカル一時録画先ではNASをprobeしない',async t=>{
    const {root,config,model}=await setup(t,{storageTmpRequireCapacity:true,storageTmpFallbackEnabled:true,storageTmpMountMarker:'.local'});
    config.recordedTmp=path.join(root,'tmp');
    await fs.mkdir(config.recordedTmp);
    await fs.writeFile(path.join(config.recordedTmp,'.local'),'');
    const calls=[];
    model.getFreeBytes=async p=>{calls.push(p);return 1000000000;};
    const chosen=await model.getRecPath(reserve,true);
    assert.equal(chosen.parendDir.name,'tmp');
    assert.deepEqual(calls,[config.recordedTmp]);
});
test('一時保存先が不足・取得不能なら明示許可時だけ通常保存先へ切替',async t=>{
    const {root,config,model}=await setup(t,{storageTmpRequireCapacity:true});
    config.recordedTmp=path.join(root,'tmp');await fs.mkdir(config.recordedTmp);
    for(const free of [0,null]){
        model.getFreeBytes=async p=>p===config.recordedTmp?free:1000000000;
        config.recording.storageTmpFallbackEnabled=false;
        await assert.rejects(model.getRecPath(reserve,true),{code:'STORAGE_CAPACITY_UNAVAILABLE'});
        config.recording.storageTmpFallbackEnabled=true;
        assert.equal((await model.getRecPath(reserve,true)).parendDir.name,'B');
    }
});
test('一時保存先のパス準備失敗でロックを解放してから通常保存先へ進む',async t=>{
    const {root,config,model,lock}=await setup(t,{storageTmpFallbackEnabled:true});
    config.recordedTmp=path.join(root,'tmp');await fs.writeFile(config.recordedTmp,'not a directory');
    const selected=await model.getRecPath(reserve,true);
    assert.equal(selected.parendDir.name,'B');assert.equal(lock.active,false);
});
test('失敗した保存先の再選択を避ける',async t=>{
    const {A,B,model}=await setup(t);
    await fs.writeFile(path.join(A.path,A.mountMarker),'');
    assert.equal((await model.getRecPath(reserve,true,false,new Set([A.path]))).parendDir.name,'B');
    await assert.rejects(model.getRecPath(reserve,true,false,new Set([A.path,B.path])),{code:'STORAGE_MOUNT_UNAVAILABLE'});
});
test('マーカーのパストラバーサルとシンボリックリンクを拒否する',async t=>{
    const {A,B}=await setup(t);
    for(const invalid of ['../x','..','a/b','a\\b','/a','a\0b',1])assert.equal(validStorageMarker(invalid),false);
    await fs.symlink(path.join(B.path,B.mountMarker),path.join(A.path,A.mountMarker));
    await assert.rejects(assertStorageMount(A),{code:'STORAGE_MOUNT_UNAVAILABLE'});
});
test('容量probeの期限超過時は同じstatfs要求を重ねない',async t=>{
    let settle,calls=0;
    t.mock.method(fs,'statfs',()=>{calls++;return new Promise(r=>settle=r);});
    const p='/test-storage-timeout';
    assert.equal(await DiskSpace.getAvailable(p,5),null);
    assert.equal(await DiskSpace.getAvailable(p,5),null);
    assert.equal(calls,1);
    settle({blocks:100,bsize:100,bavail:50,bfree:50});
    await new Promise(r=>setImmediate(r));
    t.mock.method(fs,'statfs',async()=>({blocks:100,bsize:100,bavail:0,bfree:0}));
    assert.equal(await DiskSpace.getAvailable(p,5),0);
});
test('open失敗の切替対象を絞り、衝突・プログラムバグは別扱いにする',()=>{
    for(const code of ['ENOSPC','EIO','ESTALE','STORAGE_MOUNT_UNAVAILABLE'])assert.equal(isStorageFallbackError({code}),true);
    for(const code of ['EEXIST','EINVAL','ERR_INVALID_ARG_TYPE'])assert.equal(isStorageFallbackError({code}),false);
});
