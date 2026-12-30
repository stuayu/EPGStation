'use strict';
require('reflect-metadata');
const test=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),p=require('node:path'),
 {randomUUID}=require('node:crypto'),{DataSource}=require('typeorm'),cp=require('node:child_process'),{once}=require('node:events');
const {contract,receiver,seed}=require('../support/auto-encode-outbox-probe.cjs');
const {persistAutoEncodeFinish,drainAutoEncode,autoEncodeBlocksDeletion}=require('../../dist/model/service/encode/AutoEncodeHandoff');
async function fx(t){
 const dir=fs.mkdtempSync(p.join(os.tmpdir(),'epg-r58-')),opts={type:'better-sqlite3',database:p.join(dir,'app.db'),entities:[p.resolve(__dirname,'../../dist/db/entities/*.js')]};
 const db=await new DataSource({...opts,synchronize:true}).initialize(),other=await new DataSource(opts).initialize();
 t.after(async()=>{await db.destroy();await other.destroy();fs.rmSync(dir,{recursive:true,force:true});});
 return {dir,db,other};
}
test('actual independent SQL connections + local ledgers: recording finish and 3-slot acceptance survive rollback or a missing reply without a duplicate',async t=>{
 const {dir,db,other}=await fx(t);await contract(db,other,dir);
});
test('capacity and start/stop: action stays durable when disabled, 256-full, stale generation, or provider fails in the middle',async t=>{
 const {dir,db}=await fx(t),o=randomUUID(),v=await seed(db,3201);await persistAutoEncodeFinish(db,v,o);
 const {m,st}=receiver(dir);await m.restore();const repo=db.getRepository('AutoEncodeOutbox');
 const prev=m.encoderModelProvider;let i=0;m.encoderModelProvider=async()=>{if(++i===2)throw Error('fixture provider failed');return prev();};
 await a.rejects(drainAutoEncode(db,o,m,()=>true));a.equal((await st.load()).items.length,0);
 a.equal((await repo.findOneBy({recordedId:3201})).state,'pending');
 m.encoderModelProvider=prev;m.concurrentEncodeNum=0;await a.rejects(drainAutoEncode(db,o,m,()=>true),/Backpressure/);
 m.concurrentEncodeNum=1;m.waitQueue=Array(254).fill({});await a.rejects(drainAutoEncode(db,o,m,()=>true),/Backpressure/);
 m.waitQueue=[];let alive=true;
 const proxy={identity:()=>m.identity(),receipt:(...x)=>m.receipt(...x),admit:async(...x)=>{const ids=await m.admit(...x);alive=false;return ids;}};
 a.equal(await drainAutoEncode(db,o,proxy,()=>alive),0);a.equal((await repo.findOneBy({recordedId:3201})).state,'pending');
 a.equal(await drainAutoEncode(db,o,m,()=>true),1);a.equal((await st.load()).items.length,3);
});
test('force kill producer after DB commit and Service between local commit and DB ACK: successor reuses the exact durable 3 IDs',async t=>{
 const {dir,db}=await fx(t),v=await seed(db,3301),owner=randomUUID();
 fs.writeFileSync(p.join(dir,'fixture-only'),JSON.stringify({v,owner}));const local=p.join(dir,'ledger');fs.mkdirSync(local);
 for(const mode of ['producer','firstpin','receiver']){
   const c=cp.fork(require.resolve('../support/auto-encode-crash-worker.cjs'),[dir,mode],{stdio:['ignore','ignore','pipe','ipc']});
   let err='';c.stderr.on('data',d=>err+=d);const end=once(c,'exit');
   try{const [msg]=await Promise.race([once(c,'message'),end.then(()=>{throw Error(err||'early exit');})]);a.equal(msg,mode);}
   finally{if(c.exitCode===null&&c.signalCode===null)c.kill('SIGKILL');await end;}
   if(mode==='firstpin'){const cli=require('../../tools/review-encode-queue.cjs'),cold=fs.realpathSync(local),snap=cli.inspect(cold);
    a.equal(snap.report.requiresAppDatabaseReconciliation,true);a.equal(snap.report.jobs.length,0);
    await a.rejects(cli.main(['--prepare',cold,p.join(p.dirname(cold),'new'),snap.reviewDigest,'QA','--all-writers-stopped-and-outputs-reconciled']),/reconciled together/);}
   a.equal((await db.getRepository('AutoEncodeOutbox').findOneBy({recordedId:v.recordedId})).state,'pending');
 }
 const {m,st}=receiver(local);await m.restore();a.equal(await drainAutoEncode(db,owner,m,()=>true),1);
 const rows=await st.load();a.deepEqual(rows.items.map(x=>x.encodeId),[1,2,3]);a.equal(await autoEncodeBlocksDeletion(db,v.recordedId),true);
});
test('application migration refuses destructive rollback while outbox evidence exists',async t=>{
 const E=require('../../dist/db/entities/AutoEncodeOutbox').default,M=require('../../dist/db/migrations/sqlite/1797600130000-AutoEncodeOutbox').AutoEncodeOutbox1797600130000;
 const ds=await new DataSource({type:'better-sqlite3',database:':memory:',entities:[E],migrations:[M]}).initialize();t.after(()=>ds.destroy());
 await ds.query('CREATE TABLE recorded(id INTEGER PRIMARY KEY)');await ds.query('CREATE TABLE video_file(id INTEGER PRIMARY KEY,recordedId INTEGER)');
 await ds.runMigrations();await ds.getRepository(E).insert({recordedId:1,delivery:randomUUID(),owner:null,ledger:null,state:'review',digest:'c'.repeat(64),payload:'{"sourceId":2}',acceptedIds:null});
 await ds.query('INSERT INTO recorded VALUES(1)');await ds.query('INSERT INTO video_file VALUES(2,1)');
 await a.rejects(ds.query('DELETE FROM video_file WHERE id=2'),/AutoEncodeSourceHeld/);await a.rejects(ds.query('DELETE FROM recorded WHERE id=1'),/AutoEncodeSourceHeld/);
 await a.rejects(ds.undoLastMigration(),/ColdRollback/);a.equal(await ds.getRepository(E).count(),1);
});

test('a competing outer transaction on the shared TypeORM SQLite connection cannot roll back an admitted destination pin',async t=>{
 const {dir,db,other}=await fx(t),owner=randomUUID(),v=await seed(db,3501);await persistAutoEncodeFinish(db,v,owner);
 const {m}=receiver(dir);await m.restore();const outer=db.createQueryRunner();await outer.startTransaction();
 // Force the shared handle to hold a write reservation. The independent mailbox
 // may fail/retry, but no local job is admitted before a durably pinned target.
 await outer.query('UPDATE recorded SET name=name WHERE id=3501');
 await a.rejects(drainAutoEncode(db,owner,m,()=>true),/locked|busy/i);a.equal(m.getEncodeInfo().waitQueue.length,0);
 await outer.rollbackTransaction();await outer.release();
 a.equal((await other.getRepository('AutoEncodeOutbox').findOneBy({recordedId:3501})).ledger,null);
 a.equal(await drainAutoEncode(db,owner,m,()=>true),1);a.equal(m.getEncodeInfo().waitQueue.length,3);
});
test('concurrent service pins on independent SQL connections: exactly one full cohort durable before any first start',async t=>{
 const {dir,db,other}=await fx(t),o=randomUUID(),v=await seed(db,3671);await persistAutoEncodeFinish(db,v,o);
 const dirs=['A','B'].map(s=>p.join(dir,s));dirs.forEach(d=>fs.mkdirSync(d));
 const choices=dirs.map(d=>receiver(d)),seen=[];await Promise.all(choices.map(x=>x.m.restore()));
 choices.forEach(({m},i)=>{m.emitNeedsCheckQueue=()=>{const file=p.join(dirs[i],'encodeQueue.json.v2.sqlite');
   const raw=new (require('better-sqlite3'))(file,{readonly:true});
   try{seen.push(JSON.parse(raw.prepare('SELECT data FROM ledger').get().data).items.map(x=>x.encodeId));
    a.equal(raw.prepare('SELECT count(*) n FROM auto_encode_receipt_v1').get().n,1);}finally{raw.close();}
 };});
 await Promise.allSettled(choices.map((x,i)=>drainAutoEncode(i?other:db,o,x.m,()=>true)));
 for(const x of choices)await drainAutoEncode(db,o,x.m,()=>true);
 const q=await db.getRepository('AutoEncodeOutbox').findOneBy({recordedId:v.recordedId});
 a.deepEqual(seen,[[1,2,3]]);a.equal(q.state,'accepted');a.deepEqual(choices.map(x=>x.m.getEncodeInfo().waitQueue.length).sort(),[0,3]);
 const winner=choices.findIndex(x=>x.m.identity()===q.ledger);
 const cli=require('../../tools/review-encode-queue.cjs'),cold=fs.realpathSync(dirs[winner]),inspect=cli.inspect(cold);a.equal(inspect.report.requiresAppDatabaseReconciliation,true);
 await a.rejects(cli.main(['--prepare',cold,p.join(p.dirname(cold),'new'),inspect.reviewDigest,'R58','--all-writers-stopped-and-outputs-reconciled']),/reconciled together/);
 a.equal(fs.existsSync(p.join(dir,'new')),false);
});
test('offline reviewed keep-original can resolve only a never-assigned review; stale pin, assigned receipt, and arbitrary resubmission refused',async t=>{
 const {db,dir}=await fx(t),{preserve}=require('../../tools/review-auto-encode.cjs'),v=await seed(db,3692);
 await persistAutoEncodeFinish(db,v,null);const repo=db.getRepository('AutoEncodeOutbox'),before=await repo.findOneBy({recordedId:v.recordedId});
 const preview=await preserve(db,v.recordedId);await a.rejects(preserve(db,v.recordedId,'0'.repeat(64),'QA'));a.equal((await repo.findOneBy({recordedId:v.recordedId})).state,'review');
 await preserve(db,v.recordedId,preview.pin,'R58-TEST');const after=await repo.findOneBy({recordedId:v.recordedId});
 a.equal(after.state,'retired');a.equal(after.payload,before.payload);a.equal(after.digest,before.digest);a.equal(after.reviewRecord,'keep:R58-TEST');
 a.equal((await db.getRepository('Recorded').findOneBy({id:v.recordedId})).isProtected,true);
 a.equal(await db.getRepository('VideoFile').countBy({id:v.sourceId}),1);await a.rejects(preserve(db,v.recordedId,preview.pin,'OTHER'));
 const pinned=await seed(db,3693);await persistAutoEncodeFinish(db,pinned,null);await repo.update({recordedId:3693},{ledger:randomUUID()});
 await a.rejects(preserve(db,3693));a.equal(await autoEncodeBlocksDeletion(db,3693),true);
});
test('startup finalizer: query outage holds a closing recording; recovered original and session finish together and are delivered without original removal',async t=>{
 const {db,dir}=await fx(t),o=randomUUID(),v=await seed(db,3701),r=db.getRepository('Recorded'),s=db.getRepository('RecordingSession');
 const Model=require('../../dist/model/operator/recording/RecordingManageModel').default;
 const manager=Object.create(Model.prototype);manager.log={system:{info(){},warn(){},error(){}}};
 manager.config={recorded:[{name:'qa',path:dir}],recording:{resultRetentionDays:0}};manager.recordingIndex={};
 manager.reserveDB={findId:async()=>v.reserve};manager.recordingUtil={updateVideoFileSize:async()=>{}};let unavailable=true,events=0;
 manager.recordingSessionDB={findByState:async state=>{if(state==='FINALIZING'&&unavailable)throw Error('temporary');return s.findBy({state});}};
 manager.recordedDB={findAll:async()=>[await r.findBy({isRecording:true})],findRecordingContinuation:async()=>null,findId:id=>r.findOne({where:{id},relations:{videoFiles:true}}),
    finishWithAutoEncode:x=>persistAutoEncodeFinish(db,x,o),removeRecording:()=>{throw Error('unatomic flag write forbidden');}};
 manager.recordingEvent={emitFinishRecording(){events++;}};await manager.cleanup();
 a.equal(events,0);a.equal((await r.findOneBy({id:3701})).isRecording,true);a.equal(manager.blockedContinuations().has(v.reserve.id),true);
 unavailable=false;await manager.cleanup();const row=await db.getRepository('AutoEncodeOutbox').findOneBy({recordedId:3701});
 // 従来も再起動で確定した録画はエンコードした。元ファイルの削除指定だけは引き継がない。
 a.equal(events,1);a.equal(row.state,'pending');a.equal(row.ledger,null);a.equal((await s.findOneBy({id:v.sessionId})).state,'FINISHED');
 const {m}=receiver(dir);await m.restore();a.equal(await drainAutoEncode(db,o,m,()=>true),1);a.equal(m.getEncodeInfo().waitQueue.length,3);
 a.ok(JSON.parse(row.payload).jobs.every(j=>j.removeOriginal===false));
});
test('unpersisted first data/link never authorizes normal encoding; close the sole exact session and hold, refuse conflicting histories',async t=>{
 const {db,dir}=await fx(t),owner=randomUUID(),session=db.getRepository('RecordingSession'),repo=db.getRepository('AutoEncodeOutbox');
 const v=await seed(db,3811);await session.update({id:v.sessionId},{state:'WAITING_BOUNDARY',recordedId:null});
 await persistAutoEncodeFinish(db,{...v,postCloseFrom:'WAITING_BOUNDARY'},owner);
 const closed=await session.findOneBy({id:v.sessionId});a.equal(closed.state,'FINISHED');a.equal(closed.recordedId,v.recordedId);
 a.equal((await repo.findOneBy({recordedId:v.recordedId})).state,'review');
 const {m}=receiver(dir);await m.restore();a.equal(await drainAutoEncode(db,owner,m,()=>true),0);
 const w=await seed(db,3812);await session.update({id:w.sessionId},{state:'WAITING_BOUNDARY',recordedId:null});
 const s=await session.findOneBy({id:w.sessionId});await session.insert({...s,id:s.id+40000});
 await a.rejects(persistAutoEncodeFinish(db,{...w,postCloseFrom:'WAITING_BOUNDARY'},owner),/SessionChanged/);
 a.equal((await db.getRepository('Recorded').findOneBy({id:w.recordedId})).isRecording,true);a.equal(await repo.countBy({recordedId:w.recordedId}),0);
});
test('administrator CLI rejects random paths and pins; changes only the named cold SQLite clone and protects its original',async t=>{
 const {db,dir}=await fx(t),v=await seed(db,3850);await persistAutoEncodeFinish(db,v,null);
 const dest=p.join(fs.realpathSync(dir),'epg_review.sqlite');fs.copyFileSync(db.options.database,dest);
 const cli=require.resolve('../../tools/review-auto-encode.cjs'),run=args=>cp.spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});
 const base=['--sqlite-copy',dest,'-',String(v.recordedId)];
 const dry=run(['--inspect',...base]);a.equal(dry.status,0,dry.stderr);const pin=JSON.parse(dry.stdout).pin;
 a.notEqual(run(['--keep-original',...base,'f'.repeat(64),'OFFLINE','--verified-cold-clone']).status,0);
 a.notEqual(run(['--inspect','--sqlite-copy',db.options.database,'-',String(v.recordedId)]).status,0);
 const ok=run(['--keep-original',...base,pin,'OFFLINE','--verified-cold-clone']);a.equal(ok.status,0,ok.stderr);
 a.equal(JSON.parse(ok.stdout).originalProtected,true);a.equal((await db.getRepository('AutoEncodeOutbox').findOneBy({recordedId:v.recordedId})).state,'review');
});
