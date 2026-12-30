'use strict';
require('reflect-metadata');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {pendingPublicationFile,recoverPublication}=require('../../dist/model/operator/storage/StoragePublishRecovery');
const Model=require('../../dist/model/operator/storage/StoragePublishRetryModel').default;
const file={id:22,recordedId:11,parentDirectoryName:'tmp',type:'ts',filePath:'original.ts',isExternalFile:false};
const row={id:11,isRecording:false,endReason:'storage-publish-failed',recordingStatus:'completed',videoFiles:[file]};
const data=Buffer.from('original TS data');
async function setup(t){
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'epg-recovery-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const source={name:'tmp',path:path.join(root,'tmp')};
    const destination={name:'NAS',path:path.join(root,'nas'),mountMarker:'.mounted'};
    await fs.mkdir(source.path);await fs.mkdir(destination.path);
    await fs.writeFile(path.join(destination.path,'.mounted'),'');
    const src=path.join(source.path,file.filePath),dst=path.join(destination.path,'recovered-11-22.ts');
    await fs.writeFile(src,data);
    return {source,destination,src,dst};
}
test('コピー復旧とDB確定後も原本を保持する',async t=>{
    const h=await setup(t);
    let calls=0;
    await recoverPublication(h.source,h.destination,11,file,async(name,size)=>{
        calls++;assert.equal(name,'recovered-11-22.ts');assert.equal(size,data.length);
        assert.deepEqual(await fs.readFile(h.dst),data);
    },1000);
    assert.equal(calls,1);assert.deepEqual(await fs.readFile(h.src),data);
});
test('DB障害後の再試行で同じ内容の既存コピーを再利用する',async t=>{
    const h=await setup(t);
    await assert.rejects(recoverPublication(h.source,h.destination,11,file,async()=>{throw Error('DB offline');},1000),/DB offline/);
    const before=await fs.stat(h.dst);
    await recoverPublication(h.source,h.destination,11,file,async()=>{},1000);
    assert.equal((await fs.stat(h.dst)).ino,before.ino);
    assert.deepEqual(await fs.readFile(h.src),data);
});
test('同サイズでも内容が異なる既存ファイルは上書きもDB更新もしない',async t=>{
    const h=await setup(t);
    const different=Buffer.alloc(data.length,0x41);await fs.writeFile(h.dst,different);
    await assert.rejects(recoverPublication(h.source,h.destination,11,file,async()=>assert.fail('commit'),1000),/RecoveryDestinationConflict/);
    assert.deepEqual(await fs.readFile(h.dst),different);assert.deepEqual(await fs.readFile(h.src),data);
});
test('未マウントやマーカー未指定時には復旧しない',async t=>{
    const h=await setup(t);
    await fs.unlink(path.join(h.destination.path,'.mounted'));
    await assert.rejects(recoverPublication(h.source,h.destination,11,file,async()=>assert.fail('commit'),1000),{code:'STORAGE_MOUNT_UNAVAILABLE'});
    await assert.rejects(recoverPublication(h.source,{...h.destination,mountMarker:undefined},11,file,async()=>assert.fail('commit'),1000),/MarkerRequired/);
    await assert.rejects(fs.access(h.dst),{code:'ENOENT'});
});
test('原本・移動先シンボリックリンクを拒否する',async t=>{
    const h=await setup(t);
    await fs.symlink(h.src,h.dst);
    await assert.rejects(recoverPublication(h.source,h.destination,11,file,async()=>assert.fail('commit'),1000),/RecoveryDestinationConflict/);
    await fs.unlink(h.dst);await fs.rename(h.src,h.src+'.real');await fs.symlink(h.src+'.real',h.src);
    await assert.rejects(recoverPublication(h.source,h.destination,11,file,async()=>assert.fail('commit'),1000),/RecoveryUnsafeSourcePath/);
});
test('録画中・失敗・外部・複数動画ファイルの復旧をしない',()=>{
    assert.equal(pendingPublicationFile(row),file);
    for(const item of [{...row,isRecording:true},{...row,recordingStatus:'failed'},{...row,endReason:'scheduled-end'},
        {...row,videoFiles:[file,file]},{...row,videoFiles:[{...file,isExternalFile:true}]},
        {...row,videoFiles:[{...file,parentDirectoryName:'NAS'}]}])assert.equal(pendingPublicationFile(item),null);
});
test('復旧workerはidleのみ動作し、一周期一件、再入しない',async t=>{
    const h=await setup(t);
    const config={recordedTmp:h.source.path,recorded:[h.destination],recording:{storagePublishRetryEnabled:true,storagePublishRetryDirectory:'NAS'}};
    const activity={updatedAt:Date.now(),encodeRunningCount:0,encodeWaitingCount:0,liveStreamCount:0,recordedStreamCount:1};
    let calls=0,commits=0,notified=0;
    const db={findId:async()=>row,findPendingStoragePublications:async(cursor,limit)=>{calls++;assert.equal(limit,16);return cursor===0?[row]:[];},
        commitStoragePublication:async(...args)=>{assert.deepEqual(args.slice(0,6),[11,22,'original.ts','NAS','recovered-11-22.ts',data.length]);assert.equal(args[6].videoFileId,22);commits++;}};
    const worker=new Model({getLogger:()=>({system:{info(){},warn(){},error(){}}})},{getConfig:()=>config},db,
        {getPowerActivity:()=>activity,notifyClient:()=>notified++},{getPowerCounts:()=>({recordingCount:0,recordingPreparationCount:0})},
        {hasRunningJobs:()=>false},{findByStates:async()=>[]});
    worker.start();t.after(()=>worker.stop());
    await worker.runOnce();assert.equal(calls,0);
    activity.recordedStreamCount=0;
    await Promise.all([worker.runOnce(),worker.runOnce()]);
    assert.equal(calls,1);assert.equal(commits,1);assert.equal(notified,1);
    await worker.runOnce();assert.equal(calls,2);assert.equal(commits,1);
});

test('コピー中の停止ではDBを切り替えず、次回用の原本とコピーを残す',async t=>{
    const h=await setup(t);
    const config={recordedTmp:h.source.path,recorded:[h.destination],recording:{storagePublishRetryEnabled:true,storagePublishRetryDirectory:'NAS'}};
    let commits=0;
    const worker=new Model({getLogger:()=>({system:{info(){},warn(){},error(){}}})},{getConfig:()=>config},
        {findId:async()=>row,findPendingStoragePublications:async()=>[row],commitStoragePublication:async()=>commits++},
        {getPowerActivity:()=>({updatedAt:Date.now(),encodeRunningCount:0,encodeWaitingCount:0,liveStreamCount:0,recordedStreamCount:0}),notifyClient(){}},
        {getPowerCounts:()=>({recordingCount:0,recordingPreparationCount:0})},{hasRunningJobs:()=>false},{findByStates:async()=>[]});
    const actualDst=path.join(await fs.realpath(h.destination.path),path.basename(h.dst));
    const open=fs.open.bind(fs);
    t.mock.method(fs,'open',async(...args)=>{
        const handle=await open(...args);
        if(args[0]===actualDst){
            const write=handle.write.bind(handle);
            t.mock.method(handle,'write',async(...writeArgs)=>{
                const result=await write(...writeArgs);worker.stop();return result;
            });
        }
        return handle;
    });
    worker.start();t.after(()=>worker.stop());
    await worker.runOnce();
    assert.equal(commits,0);assert.deepEqual(await fs.readFile(h.src),data);
    assert.deepEqual(await fs.readFile(h.dst),data);assert.equal(worker.isBusy(),false);
});
test('コピー時のENOSPCではDB更新せず原本を保持する',async t=>{
    const h=await setup(t);
    const actualDst=path.join(await fs.realpath(h.destination.path),path.basename(h.dst));
    const open=fs.open.bind(fs);
    t.mock.method(fs,'open',async(...args)=>{
        const handle=await open(...args);
        if(args[0]===actualDst)t.mock.method(handle,'write',async()=>{throw Object.assign(Error('disk full'),{code:'ENOSPC'});});
        return handle;
    });
    await assert.rejects(recoverPublication(h.source,h.destination,11,file,async()=>assert.fail('commit'),1000),{code:'ENOSPC'});
    assert.deepEqual(await fs.readFile(h.src),data);
});

test('保留コピー復旧も録画用の容量リースと競合すれば延期し原本を保持する',async t=>{
    const h=await setup(t);
    const DiskSpace=require('../../dist/util/DiskSpaceUtil').default;
    const {recordingCapacityLeases}=require('../../dist/model/operator/recording/RecordingCapacityLease');
    const key=await DiskSpace.getFilesystemKey(h.destination.path);
    t.mock.method(DiskSpace,'get',async()=>({available:100,total:100,used:0}));
    const a=recordingCapacityLeases.acquire(key,100,90,0,recordingCapacityLeases.generation());
    assert.ok(a);t.after(()=>a.release());
    await assert.rejects(recoverPublication(h.source,h.destination,11,file,async()=>assert.fail('commit'),1000,0),{code:'STORAGE_CAPACITY_UNAVAILABLE'});
    assert.deepEqual(await fs.readFile(h.src),data);
    await assert.rejects(fs.access(h.dst),{code:'ENOENT'});
    a.release();
    await recoverPublication(h.source,h.destination,11,file,async()=>{
        assert.equal(recordingCapacityLeases.reservedBytes(key),data.length);
    },1000,0);
    assert.equal(recordingCapacityLeases.reservedBytes(key),0);
    assert.deepEqual(await fs.readFile(h.src),data);
});

test('保留コピー復旧は同じ録画の参照中は延期し、コピー中は新しい参照を拒否する',async t=>{
    const {recordingFileReferences:r}=require('../../dist/model/operator/storage/RecordingFileReferences');
    const {randomUUID}=require('node:crypto');
    const h=await setup(t),owner={},token=randomUUID();
    const config={recordedTmp:h.source.path,recorded:[h.destination],recording:{storagePublishRetryEnabled:true,storagePublishRetryDirectory:'NAS'}};
    let commits=0;
    const db={findId:async()=>row,findPendingStoragePublications:async()=>[row],
        commitStoragePublication:async()=>{commits++;assert.equal(r.acquire(owner,randomUUID(),11),false);}};
    const worker=new Model({getLogger:()=>({system:{info(){},warn(){},error(){}}})},{getConfig:()=>config},db,
        {getPowerActivity:()=>({updatedAt:Date.now(),encodeRunningCount:0,encodeWaitingCount:0,liveStreamCount:0,recordedStreamCount:0}),notifyClient(){}},
        {getPowerCounts:()=>({recordingCount:0,recordingPreparationCount:0})},{hasRunningJobs:()=>false},{findByStates:async()=>[]});
    worker.start();t.after(()=>{worker.stop();r.releaseOwner(owner);});
    assert.equal(r.acquire(owner,token,11),true);
    await worker.runOnce();assert.equal(commits,0);await assert.rejects(fs.access(h.dst),{code:'ENOENT'});
    r.release(owner,token);
    await worker.runOnce();assert.equal(commits,1);assert.deepEqual(await fs.readFile(h.src),data);
    assert.equal(r.isBusy(),false);
});
test('保留一覧取得後に録画行が変わったらコピーを始めない',async t=>{
    const h=await setup(t);
    const config={recordedTmp:h.source.path,recorded:[h.destination],recording:{storagePublishRetryEnabled:true,storagePublishRetryDirectory:'NAS'}};
    const worker=new Model({getLogger:()=>({system:{info(){},warn(){},error(){}}})},{getConfig:()=>config},
        {findId:async()=>({...row,endReason:'scheduled-end'}),findPendingStoragePublications:async()=>[row],commitStoragePublication:async()=>assert.fail('commit')},
        {getPowerActivity:()=>({updatedAt:Date.now(),encodeRunningCount:0,encodeWaitingCount:0,liveStreamCount:0,recordedStreamCount:0}),notifyClient(){}},
        {getPowerCounts:()=>({recordingCount:0,recordingPreparationCount:0})},{hasRunningJobs:()=>false},{findByStates:async()=>[]});
    worker.start();t.after(()=>worker.stop());await worker.runOnce();
    await assert.rejects(fs.access(h.dst),{code:'ENOENT'});
});

test('証跡は両パス・マーカー・identity・SHA256を保持し、再検証はファイルを変更しない',async t=>{
    const h=await setup(t);
    const {parseRecoveryEvidence,verifyRecoveryEvidence}=require('../../dist/model/operator/storage/StorageRecoveryEvidence');
    const {createHash}=require('node:crypto');
    let evidence;
    await recoverPublication(h.source,h.destination,11,file,async(_name,_size,proof)=>evidence=proof,1000);
    const saved=parseRecoveryEvidence(JSON.stringify(evidence));
    assert.equal(saved.sha256,createHash('sha256').update(data).digest('hex'));
    assert.equal(saved.source.root,await fs.realpath(h.source.path));
    assert.equal(saved.destination.marker,'.mounted');
    assert.equal(saved.source.relativePath,'original.ts');
    assert.equal(saved.destination.relativePath,'recovered-11-22.ts');
    await verifyRecoveryEvidence(saved,h.source,h.destination,1000);
    await assert.rejects(verifyRecoveryEvidence(saved,h.source,{...h.destination,mountMarker:'.other'},1000),/RecoveryConfigurationChanged/);
    await fs.writeFile(h.dst,Buffer.alloc(data.length,0x41));
    await assert.rejects(verifyRecoveryEvidence(saved,h.source,h.destination,1000),/Recovery(File|Digest)Changed/);
    assert.deepEqual(await fs.readFile(h.src),data);
    assert.throws(()=>parseRecoveryEvidence(JSON.stringify({...saved,source:{...saved.source,relativePath:'../escape.ts'}})),/InvalidRecoveryEvidencePath/);
    assert.throws(()=>parseRecoveryEvidence(JSON.stringify({...saved,sha256:'not-a-digest'})),/InvalidRecoveryEvidence/);
});
test('原本と同一inodeのコピー候補はDB切替しない',async t=>{
    const h=await setup(t);
    await fs.link(h.src,h.dst);
    await assert.rejects(recoverPublication(h.source,h.destination,11,file,async()=>assert.fail('commit'),1000),/RecoveryDestinationConflict/);
    assert.deepEqual(await fs.readFile(h.src),data);
    assert.deepEqual(await fs.readFile(h.dst),data);
});

test('FD copy handles short writes; exact-size hash rejects both short and growing content',async t=>{
    const h=await setup(t);
    const actualDst=path.join(await fs.realpath(h.destination.path),path.basename(h.dst));
    const open=fs.open.bind(fs);
    t.mock.method(fs,'open',async(...args)=>{
        const handle=await open(...args);
        if(args[0]===actualDst){
            const write=handle.write.bind(handle);
            t.mock.method(handle,'write',async(buffer,offset,length,position)=>
                write(buffer,offset,Math.max(1,Math.floor(length/2)),position));
        }
        return handle;
    });
    await recoverPublication(h.source,h.destination,11,file,async()=>{},1000);
    assert.deepEqual(await fs.readFile(h.dst),data);
    const {recoveryDigest}=require('../../dist/model/operator/storage/StorageRecoveryEvidence');
    const handle=await fs.open(h.src,'r');
    try{
        await assert.rejects(recoveryDigest(handle,data.length-1),/RecoveryDigestSizeChanged/);
        await assert.rejects(recoveryDigest(handle,data.length+1),/RecoveryDigestSizeChanged/);
    }finally{await handle.close();}
});
test('source path swapped after FD opens cannot make the candidate copy a different pathname',async t=>{
    const h=await setup(t);
    const actualDst=path.join(await fs.realpath(h.destination.path),path.basename(h.dst));
    const open=fs.open.bind(fs);
    let swapped=false;
    t.mock.method(fs,'open',async(...args)=>{
        const handle=await open(...args);
        if(args[0]===actualDst&&!swapped){
            swapped=true;
            await fs.rename(h.src,h.src+'.saved');
            await fs.writeFile(h.src,Buffer.alloc(data.length,0x42));
        }
        return handle;
    });
    await assert.rejects(recoverPublication(h.source,h.destination,11,file,async()=>assert.fail('commit'),1000),/RecoveryFileChanged/);
    assert.deepEqual(await fs.readFile(h.dst),data);
    assert.deepEqual(await fs.readFile(h.src+'.saved'),data);
    assert.deepEqual(await fs.readFile(h.src),Buffer.alloc(data.length,0x42));
});
test('short source read leaves an unregistered partial candidate; no retry overwrite',async t=>{
    const h=await setup(t);
    const actualSrc=await fs.realpath(h.src);
    const open=fs.open.bind(fs);let readCalls=0;
    t.mock.method(fs,'open',async(...args)=>{
        const handle=await open(...args);
        if(args[0]===actualSrc){
            const read=handle.read.bind(handle);
            t.mock.method(handle,'read',async(buffer,offset,length,position)=>
                readCalls++===0?read(buffer,offset,Math.min(length,3),position):{bytesRead:0,buffer});
        }
        return handle;
    });
    await assert.rejects(recoverPublication(h.source,h.destination,11,file,async()=>assert.fail('commit'),1000),/RecoverySourceChanged/);
    assert.deepEqual(await fs.readFile(h.src),data);
    assert.deepEqual(await fs.readFile(h.dst),data.subarray(0,3));
    await assert.rejects(recoverPublication(h.source,h.destination,11,file,async()=>assert.fail('commit'),1000),/RecoveryDestinationConflict/);
    assert.deepEqual(await fs.readFile(h.dst),data.subarray(0,3));
});

test('R05 retained original proof permits alternate copy only, even when old target is absent', async t => {
    const h=await setup(t);
    h.source.mountMarker='.mounted';
    await fs.writeFile(path.join(h.source.path,'.mounted'),'');
    let proof;
    await recoverPublication(h.source,h.destination,11,file,async(_name,_size,evidence)=>{proof=evidence;},1000);
    const receipt={id:99,recordedId:11,videoFileId:22,verifiedAt:proof.verifiedAt,evidenceJson:JSON.stringify(proof),
        reclaimState:'retained',reclaimStartedAt:null,reclaimedAt:null,reviewedAt:null};
    const alternate={name:'NAS2',path:path.join(path.dirname(h.source.path),'nas2'),mountMarker:'.mounted'};
    await fs.mkdir(alternate.path);await fs.writeFile(path.join(alternate.path,'.mounted'),'');
    const altFile=path.join(alternate.path,'recovered-11-22.ts');
    const fn=require('../../dist/model/operator/storage/StoragePublishRecovery').recoverRetainedOriginalToAlternative;
    const invoke=(dest,record=receipt,id=99,sha=proof.sha256,commit=async()=>assert.fail('unexpected commit'))=>
        fn(h.source,dest,record,id,sha,dest.name,commit,1000);
    await assert.rejects(invoke(h.destination),/AlternateDestinationRequired/);
    await assert.rejects(invoke({...h.destination,name:'alias'}),/AlternateDestinationRequired/);
    await assert.rejects(invoke(alternate,{...receipt,reclaimState:'reclaimed'}),/ReceiptMismatch/);
    await assert.rejects(invoke(alternate,receipt,98),/ReceiptMismatch/);
    await assert.rejects(invoke(alternate,receipt,99,'0'.repeat(64)),/ReceiptMismatch/);
    const forged={...proof,sha256:'a'.repeat(64)};
    await assert.rejects(invoke(alternate,{...receipt,evidenceJson:JSON.stringify(forged)},99,forged.sha256),/SourceDigestChanged/);
    await assert.rejects(fs.access(altFile),{code:'ENOENT'});
    await fs.unlink(h.dst); // fixture-only loss of old target
    let calls=0;
    await invoke(alternate,receipt,99,proof.sha256,async(name,size,evidence)=>{
        assert.equal(name,'recovered-11-22.ts');assert.equal(size,data.length);
        assert.equal(evidence.sha256,proof.sha256);assert.equal(evidence.destination.name,'NAS2');calls++;
    });
    assert.equal(calls,1);assert.deepEqual(await fs.readFile(altFile),data);assert.deepEqual(await fs.readFile(h.src),data);
    await assert.rejects(invoke(alternate),/DestinationConflict/);
    await fs.writeFile(h.src,Buffer.alloc(data.length,0));
    await assert.rejects(invoke(alternate),/OriginalMismatch/);
    assert.deepEqual(await fs.readFile(altFile),data);
});
