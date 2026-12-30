'use strict';
require('reflect-metadata');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {DataSource}=require('typeorm');
const RecordedDB=require('../../dist/model/db/RecordedDB').default;
const {recoverPublication}=require('../../dist/model/operator/storage/StoragePublishRecovery');
const {reclaimRecoveryOriginal,reclaimSelection}=require('../../dist/model/operator/storage/StorageRecoveryReclaim');
const {recordingFileReferences}=require('../../dist/model/operator/storage/RecordingFileReferences');
const {randomUUID}=require('node:crypto');

async function fixture(t){
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'epg-reclaim-'));
    const src={name:'tmp',path:path.join(root,'tmp'),mountMarker:'.mounted'};
    const dst={name:'NAS',path:path.join(root,'nas'),mountMarker:'.mounted'};
    await fs.mkdir(src.path);await fs.mkdir(dst.path);
    await fs.writeFile(path.join(src.path,'.mounted'),'marker');
    await fs.writeFile(path.join(dst.path,'.mounted'),'marker');
    const source=path.join(src.path,'original.ts'),destination=path.join(dst.path,'recovered-11-22.ts');
    const data=Buffer.alloc(188*100,0x47);await fs.writeFile(source,data);
    const ds=new DataSource({type:'better-sqlite3',database:path.join(root,'test.db'),synchronize:true,
        entities:[path.join(__dirname,'../../dist/db/entities/**/*.js')]});
    await ds.initialize();
    t.after(async()=>{await ds.destroy();await fs.rm(root,{recursive:true,force:true});});
    const recordedRepo=ds.getRepository('Recorded'),videoRepo=ds.getRepository('VideoFile');
    const row={id:11,reserveId:null,channelId:1,isProtected:false,isRecording:false,startAt:0,endAt:1000,duration:1000,
        name:'test',halfWidthName:'test',recordingStatus:'completed',endReason:'storage-publish-failed'};
    const video={id:22,recordedId:11,parentDirectoryName:'tmp',filePath:'original.ts',type:'ts',name:'TS',size:data.length,isExternalFile:false};
    await recordedRepo.save(row);await videoRepo.save(video);
    const records=new RecordedDB({getConnection:async()=>ds},{run:fn=>fn()},{},{},{getLogger:()=>({system:{error(){}}})});
    const videos={findAll:()=>videoRepo.find()};
    await recoverPublication(src,dst,11,video,async(name,size,e)=>{
        e.verifiedAt=Date.now()-25*60*60*1000;
        await records.commitStoragePublication(11,22,'original.ts','NAS',name,size,e);
    },1000);
    const receipt=(await records.findStorageRecoveryReceipts())[0];
    const evidence=JSON.parse(receipt.evidenceJson);
    const config={recorded:[dst],recordedTmp:src.path,recording:{storageTmpMountMarker:src.mountMarker,
        storageReclaimEnabled:true,storageReclaimReceiptId:receipt.id,storageReclaimSha256:evidence.sha256}};
    const reclaim=(idle=async()=>true)=>reclaimRecoveryOriginal(records,videos,()=>config,idle);
    const readReceipt=()=>records.findStorageRecoveryReceipt(receipt.id);
    return {src,dst,source,destination,data,records,videos,recordedRepo,videoRepo,receipt,evidence,config,reclaim,readReceipt};
}
const supported={skip:process.platform==='win32'};
test('明示的な1件だけ元TSを回収し、NASコピーと永続履歴を保持する',supported,async t=>{
    const h=await fixture(t);
    assert.equal(await h.reclaim(),true);
    await assert.rejects(fs.access(h.source),{code:'ENOENT'});
    assert.deepEqual(await fs.readFile(h.destination),h.data);
    const saved=await h.readReceipt();
    assert.equal(saved.reclaimState,'reclaimed');
    assert.ok(Number(saved.reclaimedAt)>=Number(saved.reclaimStartedAt));
    assert.equal(await h.reclaim(),false);
    await fs.writeFile(h.source,'new unrelated recording');
    assert.equal(await h.reclaim(),false);
    assert.equal(await fs.readFile(h.source,'utf8'),'new unrelated recording');
});
test('既定無効・ID/hash不一致・参照競合・マーカー未確認では削除しない',supported,async t=>{
    const h=await fixture(t),r=h.config.recording;
    r.storageReclaimEnabled=false;
    assert.equal(reclaimSelection(h.config),null);
    assert.equal(await h.reclaim(),false);
    r.storageReclaimEnabled=true;r.storageReclaimSha256='0'.repeat(64);
    assert.equal(await h.reclaim(),false);
    r.storageReclaimSha256=h.evidence.sha256;r.storageReclaimReceiptId++;
    assert.equal(await h.reclaim(),false);r.storageReclaimReceiptId--;
    const owner={},token=randomUUID();
    assert.equal(recordingFileReferences.acquire(owner,token,99),true);
    try{assert.equal(await h.reclaim(),false);}finally{recordingFileReferences.releaseOwner(owner);}
    await fs.unlink(path.join(h.dst.path,'.mounted'));
    await assert.rejects(h.reclaim(),{code:'STORAGE_MOUNT_UNAVAILABLE'});
    assert.equal((await h.readReceipt()).reclaimState,'retained');
    assert.deepEqual(await fs.readFile(h.source),h.data);
});
test('同じ実ファイルを別DB行が参照・保護録画・改変した復旧先では原本保持',supported,async t=>{
    const h=await fixture(t);
    await h.recordedRepo.update({id:11},{isProtected:true});
    await assert.rejects(h.reclaim(),/StorageRecoveryReclaimDestinationChanged/);
    await h.recordedRepo.update({id:11},{isProtected:false});
    await h.videoRepo.save({id:23,recordedId:11,parentDirectoryName:'tmp',filePath:'original.ts',type:'ts',name:'TS',size:h.data.length,isExternalFile:true});
    await assert.rejects(h.reclaim(),/StorageRecoveryReclaimSourceReferenced/);
    await h.videoRepo.delete({id:23});
    await fs.writeFile(h.destination,Buffer.alloc(h.data.length,0x41));
    await assert.rejects(h.reclaim(),/StorageRecoveryReclaim(File|Digest)Changed/);
    assert.equal((await h.readReceipt()).reclaimState,'retained');
    assert.deepEqual(await fs.readFile(h.source),h.data);
});
test('意図記録後の設定取消は原本を保持し、その後の再実行も拒否する',supported,async t=>{
    const h=await fixture(t);
    const begin=h.records.beginStorageRecoveryReclaim.bind(h.records);
    h.records.beginStorageRecoveryReclaim=async(...args)=>{await begin(...args);h.config.recording.storageReclaimEnabled=false;};
    await assert.rejects(h.reclaim(),/StorageRecoveryReclaimDeferred/);
    const receipt=await h.readReceipt();assert.equal(receipt.reclaimState,'reclaiming');
    assert.equal(receipt.reclaimedAt,null);
    assert.deepEqual(await fs.readFile(h.source),h.data);
    h.config.recording.storageReclaimEnabled=true;
    assert.equal(await h.reclaim(),false);
    assert.deepEqual(await fs.readFile(h.source),h.data);
});
test('unlink後DB障害は回収済みと推測せず、新規同名ファイルを再削除しない',supported,async t=>{
    const h=await fixture(t);
    h.records.finishStorageRecoveryReclaim=async()=>{throw Error('DB offline');};
    await assert.rejects(h.reclaim(),/DB offline/);
    await assert.rejects(fs.access(h.source),{code:'ENOENT'});
    assert.equal((await h.readReceipt()).reclaimState,'reclaiming');
    assert.deepEqual(await fs.readFile(h.destination),h.data);
    await fs.writeFile(h.source,'new recording');
    assert.equal(await h.reclaim(),false);
    assert.equal(await fs.readFile(h.source,'utf8'),'new recording');
});
test('CASの二重開始と誤った完了時刻を拒否する',supported,async t=>{
    const h=await fixture(t),now=Date.now();
    await h.records.beginStorageRecoveryReclaim(h.receipt,now);
    await assert.rejects(h.records.beginStorageRecoveryReclaim(h.receipt,now+1),/StateChanged/);
    await assert.rejects(h.records.finishStorageRecoveryReclaim(h.receipt,now+1,now),/ClockChanged/);
    await assert.rejects(h.records.finishStorageRecoveryReclaim(h.receipt,now+1,now+2),/StateChanged/);
    assert.equal((await h.readReceipt()).reclaimState,'reclaiming');
    assert.deepEqual(await fs.readFile(h.source),h.data);
});

test('回収workerは明示設定・idle条件・永続状態を使い、1回だけ処理する',supported,async t=>{
    const h=await fixture(t);
    const Worker=require('../../dist/model/operator/storage/StoragePublishRetryModel').default;
    const activity={updatedAt:Date.now(),encodeRunningCount:0,encodeWaitingCount:0,liveStreamCount:0,recordedStreamCount:1};
    let notified=0;
    const worker=new Worker({getLogger:()=>({system:{info(){},warn(){},error(){}}})},
        {getConfig:()=>h.config},h.records,{getPowerActivity:()=>activity,notifyClient:()=>notified++},
        {getPowerCounts:()=>({recordingCount:0,recordingPreparationCount:0})},{hasRunningJobs:()=>false},
        {findByStates:async()=>[]},h.videos);
    worker.start();t.after(()=>worker.stop());
    await worker.runOnce();
    assert.equal((await h.readReceipt()).reclaimState,'retained');
    assert.deepEqual(await fs.readFile(h.source),h.data);
    activity.recordedStreamCount=0;
    await Promise.all([worker.runOnce(),worker.runOnce()]);
    assert.equal((await h.readReceipt()).reclaimState,'reclaimed');
    assert.equal(notified,1);
    await worker.runOnce();assert.equal(notified,1);
    assert.deepEqual(await fs.readFile(h.destination),h.data);
});
test('別名hardlinkと古い証跡の同名原本置換を拒否する',supported,async t=>{
    const h=await fixture(t);
    const alias=path.join(h.src.path,'alias.ts');
    await fs.link(h.source,alias);
    await assert.rejects(h.reclaim(),/StorageRecoveryReclaimFileChanged/);
    await fs.unlink(alias);
    await fs.rename(h.source,h.source+'.retained');
    await fs.writeFile(h.source,h.data);
    await assert.rejects(h.reclaim(),/StorageRecoveryReclaimFileChanged/);
    assert.equal((await h.readReceipt()).reclaimState,'retained');
    assert.deepEqual(await fs.readFile(h.source),h.data);
    assert.deepEqual(await fs.readFile(h.source+'.retained'),h.data);
});

const {reviewInterruptedReclaim,reviewSelection}=require('../../dist/model/operator/storage/StorageRecoveryReclaimReview');

async function reviewFixture(t,mode='retained'){
    const h=await fixture(t);
    await h.records.beginStorageRecoveryReclaim(h.receipt,Date.now());
    h.config.recording.storageReclaimEnabled=false;
    h.config.recording.storageReclaimReviewMode=mode;
    h.review=(idle=async()=>true)=>reviewInterruptedReclaim(h.records,()=>h.config,idle);
    return h;
}
test('interrupted reclaim: retained review hashes both files, records terminal outcome without deleting',supported,async t=>{
    const h=await reviewFixture(t);
    const before=await h.readReceipt();
    assert.equal(await h.review(),true);
    const saved=await h.readReceipt();
    assert.equal(saved.reclaimState,'review-retained');
    assert.equal(saved.reclaimStartedAt,before.reclaimStartedAt);
    assert.equal(saved.reclaimedAt,null);
    assert.ok(Number(saved.reviewedAt)>=Number(saved.reclaimStartedAt));
    assert.equal(saved.evidenceJson,before.evidenceJson);
    assert.deepEqual(await fs.readFile(h.source),h.data);
    assert.deepEqual(await fs.readFile(h.destination),h.data);
    assert.equal(await h.review(),false);
    h.config.recording.storageReclaimEnabled=true;
    assert.equal(reviewSelection(h.config),null);
    assert.equal(reclaimSelection(h.config),null);
    h.config.recording.storageReclaimReviewMode='none';
    assert.equal(await h.reclaim(),false);
    assert.deepEqual(await fs.readFile(h.source),h.data);
    assert.equal((await h.records.findStorageRecoveryReviewReceipt()).id,saved.id);
});
test('interrupted after unlink: missing review records observation, never marks reclaimed',supported,async t=>{
    const h=await fixture(t);
    h.records.finishStorageRecoveryReclaim=async()=>{throw Error('DB unavailable after unlink');};
    await assert.rejects(h.reclaim(),/DB unavailable/);
    h.config.recording.storageReclaimEnabled=false;
    h.config.recording.storageReclaimReviewMode='missing';
    assert.equal(await reviewInterruptedReclaim(h.records,()=>h.config,async()=>true),true);
    const saved=await h.readReceipt();
    assert.equal(saved.reclaimState,'review-missing');
    assert.equal(saved.reclaimedAt,null);
    assert.ok(saved.reviewedAt>=saved.reclaimStartedAt);
    await fs.writeFile(h.source,'new unrelated TS');
    h.config.recording.storageReclaimEnabled=true;
    h.config.recording.storageReclaimReviewMode='none';
    assert.equal(await h.reclaim(),false);
    assert.equal(await fs.readFile(h.source,'utf8'),'new unrelated TS');
    assert.deepEqual(await fs.readFile(h.destination),h.data);
});
test('review refuses source still present, missing marker, changed destination, or DB video mismatch',supported,async t=>{
    const h=await reviewFixture(t,'missing');
    await assert.rejects(h.review(),/SourcePresent/);
    assert.equal((await h.readReceipt()).reclaimState,'reclaiming');
    // Source existence is not inferred from a disconnected or redirected parent.
    await fs.unlink(path.join(h.src.path,'.mounted'));
    await assert.rejects(h.review());
    await fs.writeFile(path.join(h.src.path,'.mounted'),'marker');
    h.config.recording.storageReclaimReviewMode='retained';
    await h.videoRepo.update({id:22},{size:h.data.length+1});
    await assert.rejects(h.review(),/DestinationChanged/);
    await h.videoRepo.update({id:22},{size:h.data.length});
    await fs.writeFile(h.destination,Buffer.alloc(h.data.length,0x41));
    await assert.rejects(h.review(),/FileChanged|DigestChanged/);
    assert.equal((await h.readReceipt()).reclaimState,'reclaiming');
    assert.deepEqual(await fs.readFile(h.source),h.data);
});
test('review selection, active reference, config cancellation and CAS protect interrupted state',supported,async t=>{
    const h=await reviewFixture(t);
    const r=h.config.recording;
    r.storageReclaimSha256='0'.repeat(64);
    await assert.rejects(h.review(),/EvidenceMismatch/);
    r.storageReclaimSha256=h.evidence.sha256;
    assert.equal(await h.review(async()=>false).catch(()=>false),false);
    const owner={},token=randomUUID();
    assert.equal(recordingFileReferences.acquire(owner,token,99),true);
    try{assert.equal(await h.review(),false);}finally{recordingFileReferences.releaseOwner(owner);}
    let checks=0;
    await assert.rejects(h.review(async()=>{
        if(++checks===2)r.storageReclaimReviewMode='none';
        return true;
    }),/Deferred/);
    assert.equal((await h.readReceipt()).reclaimState,'reclaiming');
    r.storageReclaimReviewMode='retained';
    const stale=await h.readReceipt();
    assert.equal(await h.review(),true);
    await assert.rejects(h.records.reviewStorageRecoveryReclaim(stale,'missing',Date.now()),/StateChanged/);
    await assert.rejects(h.records.finishStorageRecoveryReclaim(stale,Number(stale.reclaimStartedAt),Date.now()),/StateChanged/);
    assert.deepEqual(await fs.readFile(h.source),h.data);
});
test('review worker uses explicit single receipt selection, terminal review cannot repeat',supported,async t=>{
    const h=await reviewFixture(t);
    const Worker=require('../../dist/model/operator/storage/StoragePublishRetryModel').default;
    const activity={updatedAt:Date.now(),encodeRunningCount:0,encodeWaitingCount:0,liveStreamCount:0,recordedStreamCount:1};
    let notified=0;
    const worker=new Worker({getLogger:()=>({system:{info(){},warn(){},error(){}}})},
        {getConfig:()=>h.config},h.records,{getPowerActivity:()=>activity,notifyClient:()=>notified++},
        {getPowerCounts:()=>({recordingCount:0,recordingPreparationCount:0})},{hasRunningJobs:()=>false},
        {findByStates:async()=>[]},h.videos);
    worker.start();t.after(()=>worker.stop());
    await worker.runOnce();
    assert.equal((await h.readReceipt()).reclaimState,'reclaiming');
    activity.recordedStreamCount=0;
    await Promise.all([worker.runOnce(),worker.runOnce()]);
    assert.equal((await h.readReceipt()).reclaimState,'review-retained');
    assert.equal(notified,1);
    await worker.runOnce();assert.equal(notified,1);
    assert.deepEqual(await fs.readFile(h.source),h.data);
});
