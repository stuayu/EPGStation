'use strict';
require('reflect-metadata');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {DataSource}=require('typeorm');
const RecordedDB=require('../../dist/model/db/RecordedDB').default;
const API=require('../../dist/model/api/recorded/RecordingSessionApiModel').default;
const Entity=require('../../dist/db/entities/RecordingContinuationIndex').default;
const {AddRecordingContinuationIndex1797600030000:Migration}=require('../../dist/db/migrations/sqlite/1797600030000-AddRecordingContinuationIndex');
const {AddContinuationOrdinal1797600040000:OrdinalMigration}=require('../../dist/db/migrations/sqlite/1797600040000-AddContinuationOrdinal');
const {parseContinuationPlan}=require('../../dist/model/operator/recording/RecordingContinuationPlan');
const plan=(root)=>({version:1,recordedId:11,videoFileId:22,reserveId:33,sessionId:44,destinationName:'backup',root,rootDevice:1,rootInode:1,marker:'.mounted',
    folder:'.epgstation-continuation-11-12345678-1234-4123-8123-123456789abc',createdAt:100});
test('SQLite: intent, ownership, atomic rollback, durable states and CAS',async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'epg-cont-index-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const config={type:'better-sqlite3',database:path.join(root,'test.db'),synchronize:true,
        entities:[path.join(__dirname,'../../dist/db/entities/**/*.js')]};
    let ds=new DataSource(config);await ds.initialize();
    const db=new RecordedDB({getConnection:async()=>ds},{run:fn=>fn()},{},{},{getLogger:()=>({system:{error(){}}})});
    try{
        const records=ds.getRepository('Recorded');
        const sessions=ds.getRepository('RecordingSession');
        await records.save({id:11,reserveId:33,channelId:1,isProtected:false,isRecording:true,startAt:0,endAt:1000,duration:1000,name:'test',halfWidthName:'test'});
        await ds.getRepository('VideoFile').save({id:22,recordedId:11,parentDirectoryName:'main',filePath:'a.ts',type:'ts',name:'TS',size:188,isExternalFile:false});
        await sessions.save({id:44,reserveId:33,recordedId:11,channelId:1,state:'RECORDING',scheduledStartAt:0,scheduledEndAt:1000,
            createdAt:1,updatedAt:1,retryCount:0});
        const p={...plan(root),segmentNo:2,primaryDevice:3},ident={device:1,inode:2};
        await assert.rejects(db.planRecordingContinuation({...p,videoFileId:23}),/OwnerChanged/);
        assert.equal((await records.findOneBy({id:11})).endReason,null);
        await assert.rejects(db.planRecordingContinuation({...p,folder:'../escape'}),/InvalidContinuationPlan/);
        await db.planRecordingContinuation(p);
        assert.equal((await records.findOneBy({id:11})).endReason,'storage-segmented');
        assert.equal((await db.findRecordingContinuation(11,44)).state,'planned');
        await assert.rejects(fs.access(path.join(root,p.folder)),{code:'ENOENT'});
        await records.update({id:11},{endReason:'write-error'});
        await assert.rejects(db.planRecordingContinuation(p),/OrdinalChanged/);
        assert.equal((await records.findOneBy({id:11})).endReason,'write-error');
        await assert.rejects(db.closeRecordingContinuation(p,ident,188),/StateChanged/);
        await db.openRecordingContinuation(p,ident);
        await assert.rejects(db.openRecordingContinuation(p,{device:1,inode:3}),/StateChanged/);
        await assert.rejects(db.closeRecordingContinuation(p,{device:1,inode:3},188),/StateChanged/);
        await assert.rejects(db.closeRecordingContinuation(p,ident,189),/InvalidContinuationSize/);
        await ds.destroy();ds=new DataSource({...config,synchronize:false});await ds.initialize();
        assert.equal((await db.findRecordingContinuation(11,44)).state,'opened');
        await db.closeRecordingContinuation(p,ident,376);
        assert.equal((await db.findRecordingContinuation(11,44)).state,'closed');
        assert.equal((await db.findRecordingContinuation(11,44)).observedSize,376);
        assert.equal(await db.findRecordingContinuation(11,45),null);
        assert.deepEqual(await db.findContinuationReserveIds(),[33]);
        const api=new API({findById:id=>ds.getRepository('RecordingSession').findOneBy({id}),findAttemptsBySessionId:async()=>[]},db);
        const result=await api.getRecordingResultDetail(44);
        assert.deepEqual(result.continuation,{segmentNo:2,state:'closed',destinationName:'backup',folder:p.folder,createdAt:100,observedSize:376});
        assert.ok(!JSON.stringify(result.continuation).includes(root));
        const third={...p,segmentNo:3,folder:'.epgstation-continuation-11-abcdef12-1234-4123-8123-123456789abc'};
        await assert.rejects(db.planRecordingContinuation({...third,segmentNo:4}),/OrdinalChanged/);
        await assert.rejects(db.planRecordingContinuation({...third,primaryDevice:4}),/OwnerChanged/);
        await db.planRecordingContinuation(third);
        await db.openRecordingContinuation(third,{device:1,inode:3});
        assert.deepEqual((await db.findRecordingContinuations(11,44)).map(r=>[r.segmentNo,r.state]),[[2,'closed'],[3,'opened']]);
        assert.equal((await db.findRecordingContinuation(11,44)).segmentNo,3);
        const multi=await api.getRecordingResultDetail(44);
        assert.deepEqual(multi.continuations.map(r=>[r.segmentNo,r.state]),[[2,'closed'],[3,'opened']]);
        assert.equal(multi.continuation.segmentNo,3);
        await assert.rejects(db.closeRecordingContinuation(p,ident,376),/StateChanged/);

    }finally{if(ds.isInitialized)await ds.destroy();}
});
test('migration preserves nonempty evidence; empty migration is reversible',async t=>{
    const ds=new DataSource({type:'better-sqlite3',database:':memory:',entities:[Entity],migrations:[Migration,OrdinalMigration],synchronize:false});
    await ds.initialize();t.after(()=>ds.destroy());
    await ds.runMigrations();
    const repo=ds.getRepository(Entity);
    await repo.insert({recordedId:11,segmentNo:2,sessionId:44,state:'planned',planJson:'{}',identityJson:null,observedSize:null,updatedAt:1});
    await ds.undoLastMigration();
    await assert.rejects(ds.undoLastMigration(),/RecordingContinuationIndexExists/);
    await ds.runMigrations();
    assert.equal(await repo.count(),1);
    await repo.delete({recordedId:11});await ds.undoLastMigration();await ds.undoLastMigration();await ds.runMigrations();assert.equal(await repo.count(),0);
});
test('MySQL/PostgreSQL DDL guard',async()=>{
    for(const dialect of ['mysql','postgres']){
        const {AddRecordingContinuationIndex1797600030000:M}=require('../../dist/db/migrations/'+dialect+'/1797600030000-AddRecordingContinuationIndex');
        const m=new M(),statements=[];
        await m.up({query:async sql=>statements.push(sql)});
        assert.match(statements[0],/CREATE TABLE .*recording_continuation_index/);
        await assert.rejects(m.down({query:async()=>[{count:'1'}]}),/RecordingContinuationIndexExists/);
    }
});
