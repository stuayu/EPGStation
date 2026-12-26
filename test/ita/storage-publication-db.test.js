'use strict';
require('reflect-metadata');
const assert=require('node:assert/strict');
const test=require('node:test');
const path=require('node:path');
const {DataSource}=require('typeorm');
const RecordedDB=require('../../dist/model/db/RecordedDB').default;
const evidence=(id,oldPath,destinationPath)=>({version:1,recordedId:id,videoFileId:id,verifiedAt:12345,sha256:'a'.repeat(64),size:376,
    source:{name:'tmp',root:path.resolve('tmp'),relativePath:oldPath,marker:null,identity:{dev:'1',ino:'1',size:376,mtimeMs:1,ctimeMs:1}},
    destination:{name:'NAS',root:path.resolve('nas'),relativePath:destinationPath,marker:'.mounted',identity:{dev:'2',ino:'2',size:376,mtimeMs:1,ctimeMs:1}}});
test('SQLite: 保留原本の復旧はDBパスと復旧状態を一括更新し、古いパスではrollbackする',async t=>{
    const ds=new DataSource({type:'better-sqlite3',database:':memory:',synchronize:true,entities:[path.join(__dirname,'../../dist/db/entities/**/*.js')]});
    await ds.initialize();t.after(()=>ds.destroy());
    const records=ds.getRepository('Recorded'), videos=ds.getRepository('VideoFile');
    for(const id of [1,2,3]) {
        await records.save({id,reserveId:null,channelId:1,isProtected:false,isRecording:id===3,startAt:0,endAt:1000,duration:1000,name:'test',halfWidthName:'test',recordingStatus:'completed',endReason:'storage-publish-failed'});
        await videos.save({id,recordedId:id,parentDirectoryName:'tmp',filePath:id+'.ts',type:'ts',name:'TS',size:188,isExternalFile:false});
    }
    const db=new RecordedDB({getConnection:async()=>ds},{run:fn=>fn()},{},{},{getLogger:()=>({system:{error(){}}})});
    assert.deepEqual((await db.findPendingStoragePublications(0,16)).map(x=>x.id),[1,2]);
    await assert.rejects(db.commitStoragePublication(1,1,'wrong.ts','NAS','new.ts',376,evidence(1,'wrong.ts','new.ts')),/PathChanged/);
    assert.equal((await records.findOneBy({id:1})).endReason,'storage-publish-failed');
    assert.equal((await videos.findOneBy({id:1})).parentDirectoryName,'tmp');
    assert.equal(await db.countPendingStoragePublications(),2);
    assert.equal(await db.countStorageRecoveryReceipts(),0);
    await videos.update({id:2},{parentDirectoryName:'NAS',filePath:'new.ts'});
    await assert.rejects(db.commitStoragePublication(1,1,'1.ts','NAS','new.ts',376,evidence(1,'1.ts','new.ts')),/DestinationReferenced/);
    assert.equal((await records.findOneBy({id:1})).endReason,'storage-publish-failed');
    await videos.update({id:2},{parentDirectoryName:'tmp',filePath:'2.ts'});
    await db.commitStoragePublication(1,1,'1.ts','NAS','new.ts',376,evidence(1,'1.ts','new.ts'));
    assert.equal(await db.countPendingStoragePublications(),1);
    const receipts=await db.findStorageRecoveryReceipts();
    assert.equal(receipts.length,1);
    assert.deepEqual(JSON.parse(receipts[0].evidenceJson),evidence(1,'1.ts','new.ts'));
    assert.equal(await db.countStorageRecoveryReceipts(),1);
    assert.equal((await records.findOneBy({id:1})).endReason,'storage-publish-recovered');
    assert.equal((await videos.findOneBy({id:1})).filePath,'new.ts');
    assert.equal((await videos.findOneBy({id:1})).size,376);
    assert.deepEqual((await db.findPendingStoragePublications(0,16)).map(x=>x.id),[2]);
    await assert.rejects(db.commitStoragePublication(1,1,'1.ts','NAS','new.ts',376,evidence(1,'1.ts','new.ts')),/StateChanged/);
    await assert.rejects(db.commitStoragePublication(3,3,'3.ts','NAS','3-new.ts',376,evidence(3,'3.ts','3-new.ts')),/StateChanged/);
    // receipt衝突時に動画パス・復旧状態をrollbackする。
    await ds.getRepository('StorageRecoveryReceipt').insert({recordedId:2,videoFileId:2,verifiedAt:12345,evidenceJson:JSON.stringify(evidence(2,'2.ts','2-new.ts'))});
    await assert.rejects(db.commitStoragePublication(2,2,'2.ts','NAS','2-new.ts',376,evidence(2,'2.ts','2-new.ts')),/UNIQUE/);
    assert.equal((await records.findOneBy({id:2})).endReason,'storage-publish-failed');
    assert.equal((await videos.findOneBy({id:2})).filePath,'2.ts');
    await db.deleteRecordedWithRelatedData(1,null);
    assert.equal(await db.countStorageRecoveryReceipts(),2);
    assert.equal((await db.findStorageRecoveryReceipts()).some(r=>r.videoFileId===1),true);
});
