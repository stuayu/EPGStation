'use strict';
require('reflect-metadata');
const assert=require('node:assert/strict');
const test=require('node:test');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs/promises');
const {DataSource}=require('typeorm');
const RecordedDB=require('../../dist/model/db/RecordedDB').default;
const {recoverPublication,recoverRetainedOriginalToAlternative}=require('../../dist/model/operator/storage/StoragePublishRecovery');

test('SQLite + actual FD copies: alternate republish commits current path, terminal state and immutable history atomically',async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'epg-republish-db-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const dirs=Object.fromEntries(['tmp','NAS','NAS2'].map(name=>[name,{name,path:path.join(root,name),mountMarker:'.mounted'}]));
    for(const dir of Object.values(dirs)){await fs.mkdir(dir.path);await fs.writeFile(path.join(dir.path,'.mounted'),'');}
    const data=Buffer.alloc(376,0x47);await fs.writeFile(path.join(dirs.tmp.path,'original.ts'),data);
    const ds=new DataSource({type:'better-sqlite3',database:':memory:',synchronize:true,entities:[path.join(__dirname,'../../dist/db/entities/**/*.js')]});
    await ds.initialize();t.after(()=>ds.destroy());
    const records=ds.getRepository('Recorded'),videos=ds.getRepository('VideoFile'), receipts=ds.getRepository('StorageRecoveryReceipt');
    for(const id of [1,2]){
        await records.save({id,reserveId:null,channelId:1,isProtected:false,isRecording:false,startAt:0,endAt:1000,duration:1000,
            name:'test',halfWidthName:'test',recordingStatus:'completed',endReason:'storage-publish-failed'});
        await videos.save({id,recordedId:id,parentDirectoryName:'tmp',filePath:id===1?'original.ts':'other.ts',type:'ts',name:'TS',size:376,isExternalFile:false});
    }
    const db=new RecordedDB({getConnection:async()=>ds},{run:fn=>fn()},{},{},{getLogger:()=>({system:{error(){}}})});
    await recoverPublication(dirs.tmp,dirs.NAS,1,await videos.findOneBy({id:1}),async(filePath,size,proof)=>{
        await db.commitStoragePublication(1,1,'original.ts','NAS',filePath,size,proof);
    },1000);
    const receipt=await receipts.findOneByOrFail({videoFileId:1}), old=JSON.parse(receipt.evidenceJson);
    const oldPath=path.join(dirs.NAS.path,old.destination.relativePath);
    // fixture-only: lose the recovered file by moving it away. unlink would let Linux reuse its inode for the replacement
    await fs.rename(oldPath,path.join(root,'lost-recovered.ts'));
    let replacement;
    await recoverRetainedOriginalToAlternative(dirs.tmp,dirs.NAS2,receipt,receipt.id,old.sha256,'NAS2',async(_fp,_size,proof)=>{
        replacement=proof;
    },1000);
    const copy=path.join(dirs.NAS2.path,replacement.destination.relativePath);
    const unchanged=async()=>{
        assert.equal((await receipts.findOneByOrFail({id:receipt.id})).reclaimState,'retained');
        assert.equal((await videos.findOneByOrFail({id:1})).parentDirectoryName,'NAS');
        assert.equal(await db.findStorageRecoveryRepublishReceipt(receipt.id),null);
        assert.deepEqual(await fs.readFile(copy),data);
    };
    await assert.rejects(db.commitStorageRepublish(receipt,{...replacement,sha256:'b'.repeat(64)}),/EvidenceMismatch/);
    await unchanged();
    await videos.update({id:2},{parentDirectoryName:'NAS2',filePath:replacement.destination.relativePath});
    await assert.rejects(db.commitStorageRepublish(receipt,replacement),/DestinationReferenced/);
    await unchanged();
    await videos.update({id:2},{parentDirectoryName:'tmp',filePath:'other.ts'});
    await records.update({id:1},{isRecording:true});
    await assert.rejects(db.commitStorageRepublish(receipt,replacement),/RecordingChanged/);await unchanged();
    await records.update({id:1},{isRecording:false});
    await ds.query("CREATE TRIGGER reject_republish_history BEFORE INSERT ON storage_recovery_republish_receipt BEGIN SELECT RAISE(ABORT, 'fixture history failure'); END");
    await assert.rejects(db.commitStorageRepublish(receipt,replacement),/fixture history failure/);await unchanged();
    await ds.query('DROP TRIGGER reject_republish_history');
    await db.beginStorageRecoveryReclaim(receipt,old.verifiedAt+1);
    await assert.rejects(db.commitStorageRepublish(receipt,replacement),/ReceiptChanged/);
    await receipts.update({id:receipt.id},{reclaimState:'retained',reclaimStartedAt:null}); // fixture reset only
    await db.commitStorageRepublish(receipt,replacement);
    const current=await receipts.findOneByOrFail({id:receipt.id});
    assert.equal(current.reclaimState,'republished');assert.equal(current.evidenceJson,receipt.evidenceJson);
    assert.equal((await videos.findOneByOrFail({id:1})).parentDirectoryName,'NAS2');
    const history=await db.findStorageRecoveryRepublishReceipt(receipt.id);
    assert.equal(history.originalEvidenceJson,receipt.evidenceJson);
    assert.deepEqual(JSON.parse(history.evidenceJson),replacement);
    await assert.rejects(db.commitStorageRepublish(receipt,replacement),/ReceiptChanged/);
    await assert.rejects(db.beginStorageRecoveryReclaim(receipt,old.verifiedAt+2),/DestinationChanged|StateChanged/);
    assert.deepEqual(await fs.readFile(path.join(dirs.tmp.path,'original.ts')),data);
    assert.deepEqual(await fs.readFile(copy),data);
    await db.deleteRecordedWithRelatedData(1,null);
    assert.equal((await db.findStorageRecoveryRepublishReceipt(receipt.id)).id,history.id);
});

test('republish migration: actual SQLite up/down and nonempty history/state guard; other dialect DDL',async()=>{
    const mods=['1797600010000-AddStorageRecoveryReceipt','1797600020000-AddStorageRecoveryReclaimState',
        '1797600050000-AddStorageRecoveryReviewedAt','1797600060000-AddStorageRecoveryRepublishReceipt'];
    const migrations=mods.map(name=>Object.values(require('../../dist/db/migrations/sqlite/'+name))[0]);
    const ds=new DataSource({type:'better-sqlite3',database:':memory:',migrations,synchronize:false});await ds.initialize();
    try{
        await ds.runMigrations();await ds.undoLastMigration();await ds.runMigrations();
        await ds.query("INSERT INTO storage_recovery_receipt (videoFileId,recordedId,verifiedAt,evidenceJson,reclaimState) VALUES (1,1,1,'{}','republished')");
        await assert.rejects(ds.undoLastMigration(),/RepublishStateExists/);
        await ds.query("UPDATE storage_recovery_receipt SET reclaimState='retained'");
        await ds.query("INSERT INTO storage_recovery_republish_receipt (receiptId,recordedId,videoFileId,verifiedAt,originalEvidenceJson,evidenceJson) VALUES (1,1,1,1,'{}','{}')");
        await assert.rejects(ds.undoLastMigration(),/RepublishHistoryExists/);
        await assert.rejects(ds.query("INSERT INTO storage_recovery_republish_receipt (receiptId,recordedId,videoFileId,verifiedAt,originalEvidenceJson,evidenceJson) VALUES (1,1,1,1,'{}','{}')"),/UNIQUE/);
    }finally{await ds.destroy();}
    for(const dialect of ['mysql','postgres']){
        const Migration=Object.values(require('../../dist/db/migrations/'+dialect+'/'+mods[3]))[0], migration=new Migration();
        const queries=[];await migration.up({query:async sql=>queries.push(sql)});
        assert.match(queries[0],/CREATE TABLE .*storage_recovery_republish_receipt/);assert.match(queries[0],/UNIQUE/);
        await assert.rejects(migration.down({query:async()=>[{count:1}]}),/RepublishHistoryExists/);
        let count=0;await assert.rejects(migration.down({query:async()=>[{count:count++}]}),/RepublishStateExists/);
    }
});

test('separate SQLite connections/processes racing the same retained receipt commit only one history', {timeout:15000}, async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'epg-republish-race-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const dbPath=path.join(root,'db.sqlite'), entities=path.join(__dirname,'../../dist/db/entities/**/*.js');
    const ds=new DataSource({type:'better-sqlite3',database:dbPath,synchronize:true,entities:[entities]});await ds.initialize();
    const db=new RecordedDB({getConnection:async()=>ds},{run:fn=>fn()},{},{},{getLogger:()=>({system:{error(){}}})});
    await ds.getRepository('Recorded').save({id:1,reserveId:null,channelId:1,isProtected:false,isRecording:false,startAt:0,endAt:1000,duration:1000,
        name:'test',halfWidthName:'test',recordingStatus:'completed',endReason:'storage-publish-failed'});
    await ds.getRepository('VideoFile').save({id:1,recordedId:1,parentDirectoryName:'tmp',filePath:'original.ts',type:'ts',name:'TS',size:188,isExternalFile:false});
    const location=(name,ino,relativePath)=>({name,root:path.join(root,name),relativePath,marker:'.mounted',identity:{dev:'1',ino:String(ino),size:188,mtimeMs:1,ctimeMs:1}});
    const old={version:1,recordedId:1,videoFileId:1,verifiedAt:100,sha256:'a'.repeat(64),size:188,source:location('tmp',1,'original.ts'),destination:location('NAS',2,'recovered-1-1.ts')};
    await db.commitStoragePublication(1,1,'original.ts','NAS','recovered-1-1.ts',188,old);
    const receipt=await ds.getRepository('StorageRecoveryReceipt').findOneByOrFail({videoFileId:1});
    await ds.destroy();
    const candidates=['NAS2','NAS3'].map((name,i)=>({...old,verifiedAt:101,destination:location(name,3+i,'recovered-1-1.ts')}));
    const code=`
        require('reflect-metadata');
        const {DataSource}=require('typeorm');
        const RecordedDB=require('./dist/model/db/RecordedDB').default;
        const cfg=JSON.parse(process.argv[1]);
        (async()=>{
            const ds=new DataSource({type:'better-sqlite3',database:cfg.dbPath,synchronize:false,entities:[cfg.entities]});
            await ds.initialize();await ds.query('PRAGMA busy_timeout=2000');
            const db=new RecordedDB({getConnection:async()=>ds},{run:fn=>fn()},{},{},{getLogger:()=>({system:{error(){}}})});
            process.send({ready:true});
            process.once('message',async()=>{
                try{await db.commitStorageRepublish(cfg.receipt,cfg.proof);process.send({ok:true});}
                catch(err){process.send({ok:false,error:String(err)});}
                finally{await ds.destroy();process.disconnect();}
            });
        })().catch(err=>{console.error(err);process.exit(1);});
    `;
    const cp=require('node:child_process');
    const jobs=candidates.map(proof=>{
        const child=cp.spawn(process.execPath,['-e',code,JSON.stringify({dbPath,entities,receipt,proof})],{
            cwd:path.join(__dirname,'../..'),stdio:['ignore','ignore','pipe','ipc']});
        t.after(()=>{if(child.exitCode===null)child.kill();});
        let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
        const ready=new Promise((resolve,reject)=>{child.on('message',v=>{if(v.ready)resolve();});child.on('exit',n=>{if(n!==0)reject(new Error(stderr));});});
        const result=new Promise((resolve,reject)=>{child.on('message',v=>{if('ok'in v)resolve(v);});child.on('exit',n=>{if(n!==0)reject(new Error(stderr));});});
        return {child,ready,result};
    });
    await Promise.all(jobs.map(j=>j.ready));for(const j of jobs)j.child.send('go');
    const result=await Promise.all(jobs.map(j=>j.result));
    assert.equal(result.filter(x=>x.ok).length,1,JSON.stringify(result));
    assert.match(result.find(x=>!x.ok).error,/StorageRepublishReceiptChanged|SQLITE_BUSY/);
    const read=new DataSource({type:'better-sqlite3',database:dbPath,synchronize:false,entities:[entities]});await read.initialize();
    try{
        const history=await read.getRepository('StorageRecoveryRepublishReceipt').find();
        assert.equal(history.length,1);
        const row=await read.getRepository('VideoFile').findOneByOrFail({id:1});
        assert.equal(row.parentDirectoryName,JSON.parse(history[0].evidenceJson).destination.name);
        assert.equal((await read.getRepository('StorageRecoveryReceipt').findOneByOrFail({id:receipt.id})).reclaimState,'republished');
        assert.equal(history[0].originalEvidenceJson,receipt.evidenceJson);
    }finally{await read.destroy();}
});

test('explicit republish worker is off by default, excludes reclaim and busy references, commits only valid isolated fixture', {skip:process.platform==='win32'}, async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'epg-republish-worker-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const dirs=Object.fromEntries(['tmp','NAS','NAS2','NAS3'].map(name=>[name,{name,path:path.join(root,name),mountMarker:'.mounted'}]));
    for(const d of Object.values(dirs)){await fs.mkdir(d.path);await fs.writeFile(path.join(d.path,'.mounted'),'');}
    const bytes=Buffer.alloc(376,0x47);const source=path.join(dirs.tmp.path,'original.ts');await fs.writeFile(source,bytes);
    const ds=new DataSource({type:'better-sqlite3',database:':memory:',synchronize:true,entities:[path.join(__dirname,'../../dist/db/entities/**/*.js')]});
    await ds.initialize();t.after(()=>ds.destroy());
    const records=ds.getRepository('Recorded'), videos=ds.getRepository('VideoFile');
    await records.save({id:1,reserveId:null,channelId:1,isProtected:false,isRecording:false,startAt:0,endAt:1000,duration:1000,
        name:'test',halfWidthName:'test',recordingStatus:'completed',endReason:'storage-publish-failed'});
    await videos.save({id:1,recordedId:1,parentDirectoryName:'tmp',filePath:'original.ts',type:'ts',name:'TS',size:376,isExternalFile:false});
    const db=new RecordedDB({getConnection:async()=>ds},{run:fn=>fn()},{},{},{getLogger:()=>({system:{error(){}}})});
    await recoverPublication(dirs.tmp,dirs.NAS,1,await videos.findOneBy({id:1}),async(name,size,e)=>db.commitStoragePublication(1,1,'original.ts','NAS',name,size,e),1000);
    const receipt=await ds.getRepository('StorageRecoveryReceipt').findOneByOrFail({videoFileId:1}), proof=JSON.parse(receipt.evidenceJson);
    // fixture-only: move away instead of unlink so Linux cannot reuse the inode for a later file
    await fs.rename(path.join(dirs.NAS.path,proof.destination.relativePath),path.join(root,'lost-recovered.ts'));
    const config={recorded:[dirs.NAS,dirs.NAS2,dirs.NAS3],recordedTmp:dirs.tmp.path,recording:{storageTmpMountMarker:'.mounted',
        storageReclaimEnabled:false,storageRepublishReceiptId:receipt.id,storageRepublishSha256:proof.sha256,
        storageRepublishDestinationDirectory:'NAS2',storageFallbackMarginMB:0}};
    const activity={updatedAt:Date.now(),encodeRunningCount:0,encodeWaitingCount:0,liveStreamCount:0,recordedStreamCount:0};
    let notified=0, logs=[];
    const {default:Model,republishSelection}=require('../../dist/model/operator/storage/StoragePublishRetryModel');
    const {reclaimSelection}=require('../../dist/model/operator/storage/StorageRecoveryReclaim');
    const {reviewSelection}=require('../../dist/model/operator/storage/StorageRecoveryReclaimReview');
    const {recordingFileReferences}=require('../../dist/model/operator/storage/RecordingFileReferences');
    const worker=new Model({getLogger:()=>({system:{info(){},warn(msg){logs.push(msg)},error(){}}})},{getConfig:()=>config},db,
        {getPowerActivity:()=>activity,notifyClient:()=>notified++},{getPowerCounts:()=>({recordingCount:0,recordingPreparationCount:0})},
        {hasRunningJobs:()=>false},{findByStates:async()=>[]},{findAll:()=>videos.find()});
    worker.start();t.after(()=>worker.stop());
    const alt=path.join(dirs.NAS2.path,'recovered-1-1.ts'), alt2=path.join(dirs.NAS3.path,'recovered-1-1.ts');
    const absent=fn=>assert.rejects(fs.access(fn),{code:'ENOENT'});
    assert.equal(republishSelection(config),null);await worker.runOnce();await absent(alt);
    config.recording.storageRepublishEnabled=true;
    config.recording.storageReclaimEnabled=true;config.recording.storageReclaimReceiptId=receipt.id;config.recording.storageReclaimSha256=proof.sha256;
    assert.equal(reclaimSelection(config),null);assert.equal(republishSelection(config),null);
    await worker.runOnce();await absent(alt);assert.deepEqual(await fs.readFile(source),bytes);
    config.recording.storageReclaimEnabled=false;config.recording.storageReclaimReviewMode='retained';
    assert.equal(reviewSelection(config),null);await worker.runOnce();await absent(alt);
    config.recording.storageReclaimReviewMode='none';assert.ok(republishSelection(config));
    activity.recordedStreamCount=1;await worker.runOnce();await absent(alt);
    activity.recordedStreamCount=0;
    const owner={}, token=require('node:crypto').randomUUID();
    assert.equal(recordingFileReferences.acquire(owner,token,99),true);
    try{await worker.runOnce();await absent(alt);}finally{recordingFileReferences.releaseOwner(owner);}
    const originalOpen=fs.open.bind(fs), realAlt=path.join(await fs.realpath(dirs.NAS2.path),'recovered-1-1.ts');
    t.mock.method(fs,'open',async(...args)=>{
        const handle=await originalOpen(...args);
        if(args[0]===realAlt){
            const write=handle.write.bind(handle);
            t.mock.method(handle,'write',async(...a)=>{const result=await write(...a);config.recording.storageRepublishEnabled=false;return result;});
        }
        return handle;
    });
    await worker.runOnce();
    assert.ok(logs.some(s=>/StorageRepublishDeferred/.test(s)),JSON.stringify(logs));
    assert.equal((await db.findStorageRecoveryReceipt(receipt.id)).reclaimState,'retained');
    assert.equal((await videos.findOneByOrFail({id:1})).parentDirectoryName,'NAS');
    assert.deepEqual(await fs.readFile(alt),bytes);assert.equal(notified,0);
    config.recording.storageRepublishEnabled=true;
    await worker.runOnce(); // existing ambiguous candidate is preserved, never reused
    assert.equal(await db.findStorageRecoveryRepublishReceipt(receipt.id),null);
    assert.deepEqual(await fs.readFile(alt),bytes);
    config.recording.storageRepublishDestinationDirectory='NAS3';
    await worker.runOnce();
    assert.equal((await videos.findOneByOrFail({id:1})).parentDirectoryName,'NAS3',JSON.stringify(logs));
    assert.equal((await db.findStorageRecoveryReceipt(receipt.id)).reclaimState,'republished');
    assert.equal(notified,1);assert.deepEqual(await fs.readFile(alt2),bytes);assert.deepEqual(await fs.readFile(source),bytes);
    await worker.runOnce();assert.equal(notified,1);
});
