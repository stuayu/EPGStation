'use strict';
require('reflect-metadata');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {RecordingReferenceJournal:Journal}=require('../../dist/model/operator/storage/RecordingReferenceJournal');
const {RecordingFileReferences:Registry,recordingFileReferences}=require('../../dist/model/operator/storage/RecordingFileReferences');

function fixture(t){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'epg-ref-journal-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    return path.join(dir,'journal.db');
}
test('durable grant survives process restart; only current owner release removes its own row',t=>{
    const file=fixture(t),j=new Journal(file),r=new Registry(),old={},token=randomUUID(),normal=randomUUID();
    r.initializeJournal(j);r.registerServiceOwner(old);
    assert.equal(r.acquire(old,token,10),true);
    assert.equal(r.acquire(old,normal,11),true);
    r.release(old,normal);
    assert.deepEqual(j.load(),[10]);
    r.retireServiceOwner(old);
    j.close();
    const j2=new Journal(file),r2=new Registry(),fresh={};
    t.after(()=>j2.close());
    r2.initializeJournal(j2);r2.registerServiceOwner(fresh);
    assert.deepEqual(r2.retiredStatus(),{all:false,recordedIds:[10]});
    assert.equal(r2.tryExclusive(10),null);
    const unlock=r2.tryExclusive(11);assert.ok(unlock);unlock();
    assert.equal(r2.acquire(fresh,token,10),true);
    r2.release(fresh,token);
    assert.deepEqual(j2.load(),[10]);
    assert.equal(r2.tryExclusive(10),null);
});
test('actual abrupt Operator termination after grant but before exit handler keeps the reference',async t=>{
    const file=fixture(t);
    const registryPath=require.resolve('../../dist/model/operator/storage/RecordingFileReferences');
    const journalPath=require.resolve('../../dist/model/operator/storage/RecordingReferenceJournal');
    const code=`
        const {RecordingFileReferences}=require(process.argv[1]);
        const {RecordingReferenceJournal}=require(process.argv[2]);
        const r=new RecordingFileReferences();r.initializeJournal(new RecordingReferenceJournal(process.argv[3]));
        const owner={};r.registerServiceOwner(owner);
        r.acquireResolved(owner,process.argv[4],async()=>42).then(ok=>{
            process.send(ok);
            setInterval(()=>{},1000);
        });
    `;
    const child=spawn(process.execPath,['-e',code,registryPath,journalPath,file,randomUUID()],{stdio:['ignore','ignore','pipe','ipc']});
    t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');});
    const granted=Promise.race([once(child,'message'),once(child,'exit').then(()=>{throw Error('child ended before grant');})]);
    assert.equal((await granted)[0],true);
    const exited=once(child,'exit');
    child.kill('SIGKILL');
    await exited;
    const j=new Journal(file),r=new Registry();t.after(()=>j.close());
    r.initializeJournal(j);
    assert.deepEqual(r.retiredStatus(),{all:false,recordedIds:[42]});
    assert.equal(r.tryExclusive(42),null);
});
test('normal release is durable and unresolved or failed grants leave no authorized rows',async t=>{
    const file=fixture(t),j=new Journal(file),r=new Registry(),owner={};
    r.initializeJournal(j);r.registerServiceOwner(owner);
    const token=randomUUID();let calls=0;
    assert.equal(await r.acquireResolved(owner,token,async()=>++calls===1?8:9),false);
    assert.deepEqual(j.load(),[]);
    assert.equal(await r.acquireResolved(owner,token,async()=>8),true);
    assert.deepEqual(j.load(),[8]);
    r.release(owner,token);r.retireServiceOwner(owner);j.close();
    const next=new Journal(file);t.after(()=>next.close());
    const fresh=new Registry();fresh.initializeJournal(next);
    assert.deepEqual(fresh.retiredStatus(),{all:false,recordedIds:[]});
    assert.equal(fresh.isBusy(),false);
});
test('journal failure disables reference protection without failing Service requests',()=>{
    const r=new Registry(),owner={},rows=new Map();let fail=false;
    const journal={load:()=>[],grant:(id,token,scope)=>{if(fail)throw Error('disk full');rows.set(token,scope);},
        release:(id,token)=>{if(fail)throw Error('disk full');rows.delete(token);}};
    r.initializeJournal(journal);r.registerServiceOwner(owner);
    const token=randomUUID();assert.equal(r.acquire(owner,token,10),true);
    fail=true;
    r.release(owner,token);
    assert.deepEqual(r.retiredStatus(),{all:false,recordedIds:[],journalUnavailable:true});
    assert.equal(r.acquire(owner,randomUUID(),11),true);
    assert.ok(r.tryExclusive(11));assert.equal(rows.get(token),10);
});
test('replaced or corrupt journal is not treated as an empty healthy journal',t=>{
    const file=fixture(t),j=new Journal(file),r=new Registry(),owner={};
    r.initializeJournal(j);r.registerServiceOwner(owner);
    assert.equal(r.acquire(owner,randomUUID(),10),true);
    fs.renameSync(file,file+'.old');fs.writeFileSync(file,'not a database');
    assert.equal(r.acquire(owner,randomUUID(),11),true);
    assert.equal(r.retiredStatus().journalUnavailable,true);
    j.close();
    assert.throws(()=>new Journal(file));
    assert.throws(()=>new Journal(file+'.old'),/IdentityPairMissing/);
    // Inspect the old DB without constructing a new Operator journal identity.
    const old=new (require('better-sqlite3'))(file+'.old',{readonly:true});t.after(()=>old.close());
    assert.deepEqual(old.prepare('SELECT scope FROM recording_reference_v1').all(),[{scope:10}]);
});
test('startup recovery is not skipped by a hold left from a dead process',async t=>{
    const file=fixture(t),j=new Journal(file);
    j.grant(randomUUID(),randomUUID(),88);j.close();
    const restored=new Journal(file);t.after(()=>restored.close());
    recordingFileReferences.initializeJournal(restored);
    const Model=require('../../dist/model/operator/recording/RecordingManageModel').default;
    const model=Object.create(Model.prototype);
    const recorded={id:88,reserveId:100,isRecording:true,videoFiles:[]};
    const session={id:12,recordedId:88,reserveId:100,state:'RECORDING'};
    const reserve={id:100,isSkip:false,isOverlap:false,endAt:Date.now()+60000};
    model.log={system:{info(){},warn(){},error(){},fatal(){}}};
    model.config={recorded:[],recording:{resultRetentionDays:0}};
    const inspected=[];
    model.recordingSessionDB={findByState:async state=>state==='RECORDING'?[session]:[]};
    model.recordedDB={findId:async()=>{inspected.push('session');throw Error('stop here');},
        findAll:async()=>[[{...recorded,id:88}],1],findContinuationReserveIds:async()=>[],
        findRecordingContinuation:async()=>{inspected.push('row');throw Error('stop here');}};
    model.reserveDB={findLists:async()=>[],findId:async()=>reserve};
    model.recordingIndex={};
    // 残った保留は読み込みの参照であり、録画の再開と確定は従来どおり行う
    await model.cleanup().catch(()=>undefined);
    assert.ok(inspected.includes('session'));
});

test('journal identity sidecar prevents missing/recreated DB from silently dropping holds',t=>{
    const file=fixture(t),j=new Journal(file);
    j.grant('owner','token',11);j.close();
    fs.renameSync(file,file+'.save');
    assert.throws(()=>new Journal(file),/JournalMissing/);
    assert.equal(fs.existsSync(file),false);
    const empty=new (require('better-sqlite3'))(file);
    empty.exec('CREATE TABLE recording_reference_v1(owner TEXT,token TEXT,scope INTEGER)');empty.close();
    assert.throws(()=>new Journal(file),/IdentityPairMissing/);
    fs.unlinkSync(file);fs.renameSync(file+'.save',file);
    const reopened=new Journal(file);assert.deepEqual(reopened.load(),[11]);reopened.close();
    fs.unlinkSync(file+'.identity');
    assert.throws(()=>new Journal(file),/IdentityPairMissing/);
});
test('changed journal identity sidecar prevents grant and offline mutation',t=>{
    const file=fixture(t),j=new Journal(file);
    j.grant('owner','token',11);
    fs.writeFileSync(file+'.identity','0'.repeat(36)+'\n');
    assert.throws(()=>j.grant('owner','new',22),/MarkerReplaced/);
    j.close();
    assert.throws(()=>new Journal(file),/MarkerMismatch/);
});
