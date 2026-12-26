'use strict';
require('reflect-metadata');
const test=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),p=require('node:path');
const cp=require('node:child_process'),events=require('node:events'),Database=require('better-sqlite3');
const Store=require('../../dist/model/service/encode/EncodeQueueStoreModel').default,Model=require('../../dist/model/service/encode/EncodeManageModel').default;
const Lock=require('../../dist/model/ExecutionManagementModel').default;
const Pre=require('../../dist/model/service/encode/NoEncodeSlotBeforeSpawn').EncodePreflightRejected;
const log={getLogger:()=>({encode:{info(){},error(){},warn(){}},system:{error(){}}})};
const item={encodeId:1,recordedId:1,sourceVideoFileId:2,mode:'fixture',parentDir:'test',removeOriginal:false};
const snap=(n,items=[],claims={})=>({format:2,idCnt:n,items,claims});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const until=async fn=>{for(let i=0;i<150;i++){if(fn())return;await delay(20);}throw Error('fixture wait expired');};
function fixture(t){
 const dir=fs.mkdtempSync(p.join(os.tmpdir(),'epg-encode-v2-'));fs.writeFileSync(p.join(dir,'fixture-only'),'1');
 const file=p.join(dir,'encodeQueue.json'); const make=()=>{const s=new Store(log);s.filePath=file;return s;};
 t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));return {dir,file,make};
}
function model(store,start,finish=()=>{}){
 return new Model(log,{getConfig:()=>({concurrentEncodeNum:1})},new Lock(log),async()=>({
 setOption(v){this.v=v;},getEncodeOption(){return this.v;},getEncodeId(){return this.v.encodeId;},getProgressInfo(){return null;},
 setOnFinish(f){this.done=f;},async start(admit){return start(this,admit);}
 }),{emitAddEncode(){},emitErrorEncode(){},emitFinishEncode:finish,emitCancelEncode(){}},store);
}
function fork(f,mode){const child=cp.fork(p.join(__dirname,'encode-ledger-worker.cjs'),[mode,f.dir],{stdio:['ignore','ignore','pipe','ipc']});
 const messages=[];child.on('message',m=>messages.push(m));const closed=events.once(child,'exit');return {
 wait:async m=>{await until(()=>messages.includes(m));},kill:async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');await closed;}};}
test('true SIGKILL at pending / claimed-before-spawn / surviving dummy child boundaries: no replay of any uncertain attempt, and the queue stays usable',async t=>{
 for(const [mode,signal] of [['pending','pending'],['claimed-before-child','claimed'],['active','spawned']]){
   const f=fixture(t),one=fork(f,mode);let two;
   try{
    await one.wait(signal);if(mode==='active')await until(()=>fs.existsSync(p.join(f.dir,'child-starts')));
    await one.kill();
    const dbrow=await f.make().load();a.equal(dbrow.items.length,1);a.equal(Object.keys(dbrow.claims).length,mode==='pending'?0:1);
    two=fork(f,'restart');await two.wait(mode==='pending'?'spawned':'ready');
    if(mode!=='claimed-before-child')await until(()=>fs.existsSync(p.join(f.dir,'child-starts')));
    await delay(80);
    if(mode!=='pending'){const after=await f.make().load();a.equal(after.items.length,0);a.deepEqual(after.claims,{});}
    if(mode==='claimed-before-child')a.equal(fs.existsSync(p.join(f.dir,'child-starts')),false);
    else {a.equal(fs.readFileSync(p.join(f.dir,'child-starts'),'utf8'),'1\n');a.equal(fs.existsSync(p.join(f.dir,'dummy-ended')),false);}
   }finally{await one.kill();if(two)await two.kill();fs.writeFileSync(p.join(f.dir,'stop-dummy'),'1');
      if(fs.existsSync(p.join(f.dir,'child-starts')))await until(()=>fs.existsSync(p.join(f.dir,'dummy-ended')));}
 }
});
test('separate Service transactions cannot overwrite a newer claim; DB lock error leaves previous snapshot and can recover in a new generation',async t=>{
 const f=fixture(t),a1=f.make(),b=f.make();await a1.load();await a1.save(snap(2,[item]));await b.load();
 const claim='fc9a6c1c-2d2b-4729-8e29-72b5a96d60b1';await a1.save(snap(2,[item],{1:claim}));
 await a.rejects(b.save(snap(3,[])),/Stale/);a.equal((await f.make().load()).claims[1],claim);
 const db=new Database(f.file+'.v2.sqlite');try{db.exec('BEGIN IMMEDIATE');await a.rejects(a1.save(snap(2,[])),/locked|busy/i);db.exec('ROLLBACK');}finally{db.close();}
 a.equal((await f.make().load()).claims[1],claim);
});
test('legacy nonempty and corrupt queues stay byte-identical and uncopied; empty old queue preserves high watermark; lost marker/legacy edit hold',async t=>{
 for(const src of [JSON.stringify({idCnt:33,items:[item]}),'{broken']){
   const f=fixture(t);fs.writeFileSync(f.file,src);let starts=0;const m=model(f.make(),()=>starts++);
   await m.restore();a.equal(m.isQueueHeld(),true);a.equal(starts,0);a.equal(fs.readFileSync(f.file,'utf8'),src);
   a.equal(fs.existsSync(f.file+'.v2.sqlite'),false);
 }
 const f=fixture(t),original=JSON.stringify({idCnt:55,items:[]});fs.writeFileSync(f.file,original);const s=f.make();a.equal((await s.load()).idCnt,55);
 fs.writeFileSync(f.file,original+' ');await a.rejects(s.save(snap(56,[])));await a.rejects(f.make().load());fs.writeFileSync(f.file,original);
 fs.renameSync(f.file+'.v2.sqlite.identity',p.join(f.dir,'kept'));await a.rejects(f.make().load());
});
test('claim commit failure never invokes encoder, blocks new admissions and reports an uncertain finish only once',async t=>{
 const f=fixture(t),s=f.make(),save=s.save.bind(s);let n=0,started=0,holds=0;s.save=async v=>{if(++n===2)throw Error('disk temporarily full');return save(v);};
 const m=model(s,()=>started++);m.onQueueHold(()=>holds++);await m.restore();await m.push(item);await until(()=>m.isQueueHeld());
 await a.rejects(m.push(item),/EncodeQueueUnavailable/);a.equal(holds,1);a.equal(started,0);
 const disk=await f.make().load();a.equal(disk.items.length,1);a.deepEqual(disk.claims,{});
});
test('finish keeps its claim until acknowledged; unconfirmed registration does not hold the queue; failed start is not retried',async t=>{
 for(const mode of ['unknown','success','before']){
  const f=fixture(t);let done,notify,calls=0;
  const m=model(f.make(),e=>{calls++;if(mode==='before')throw new Pre(Error('source missing'));done=e.done;},info=>notify=info);
  await m.restore();await m.push(item);await until(()=>calls>0);
  if(mode!=='before'){done(false,'output.mp4');a.ok(notify);a.equal(Object.keys((await f.make().load()).claims).length,1);
    notify.acknowledgeOutcome(mode==='success');}
  await until(()=>m.getEncodeInfo().runningQueue.length===0);await delay(25);
  a.equal((await f.make().load()).items.length,0);a.equal(m.isQueueHeld(),false);
  a.equal(calls,1);
 }
});
test('no late spawn on shutdown or runtime hold while preflight is awaiting a synthetic lookup',async t=>{
 for(const mode of ['stop','hold']){
  let resume,spawn=0;const f=fixture(t);const m=model(f.make(),async(_e,admit)=>{await new Promise(r=>resume=r);if(admit())spawn++;else throw new Pre(Error('admission closed'));});
  await m.restore();await m.push(item);await until(()=>resume);
  if(mode==='stop')m.stopAdmission();else m.hold('simulated uncertainty');
  resume();await delay(25);a.equal(spawn,0);a.equal(Object.keys((await f.make().load()).claims).length,1);
 }
});

test('offline review binds exact bytes + decision: no in-place changes; legacy or claimed jobs archive only, pending retained under fresh identity',async t=>{
 const review=require('../../tools/review-encode-queue.cjs');
 for(const kind of ['old','v2']){
  const f=fixture(t),dir=p.join(fs.realpathSync(f.dir),'frozen'),dest=p.join(fs.realpathSync(f.dir),'candidate');
  fs.mkdirSync(dir);const file=p.join(dir,'encodeQueue.json');
  if(kind==='old'){fs.writeFileSync(file,JSON.stringify({idCnt:11,items:[item]}));}
  else {const s=new Store(log);s.filePath=file;await s.load();await s.save(snap(11,[item,{...item,encodeId:7}],{1:'c7e96396-65ef-4d5d-a0db-22adc3d5a648'}));}
  const inspected=review.inspect(dir);
  await a.rejects(review.main(['--prepare',dir,dest,'incorrect','QA-A','--all-writers-stopped-and-outputs-reconciled']));a.equal(fs.existsSync(dest),false);
  await a.rejects(review.main(['--prepare',dir,dir,inspected.reviewDigest,'QA-A','--all-writers-stopped-and-outputs-reconciled']));
  await review.main(['--prepare',dir,dest,inspected.reviewDigest,'QA-A','--all-writers-stopped-and-outputs-reconciled']);
  a.equal(review.inspect(dir).reviewDigest,inspected.reviewDigest);a.equal(review.inspect(p.join(dest,'review-evidence')).reviewDigest,inspected.reviewDigest);
  const s=new Store(log);s.filePath=p.join(dest,'encodeQueue.json');const newq=await s.load();a.deepEqual(newq.items.map(x=>x.encodeId),kind==='old'?[]:[7]);
  a.deepEqual(newq.claims,{});a.equal(newq.idCnt,11);const pin=JSON.parse(fs.readFileSync(p.join(dest,'REVIEWED.json'))).successorDigest;
  a.ok(review.verify(dest,inspected.reviewDigest,'QA-A',pin).verified);
  a.throws(()=>review.verify(dest,'0'.repeat(64),'QA-A',pin));a.throws(()=>review.verify(dest,inspected.reviewDigest,'QA-B',pin));
  fs.appendFileSync(p.join(dest,'encodeQueue.json.v2.sqlite.identity'),' ');a.throws(()=>review.verify(dest,inspected.reviewDigest,'QA-A',pin));
 }
});

test('kill an actual SQLite writer mid-transaction: old pending data/identity recover; lost successful claim ACK never spawns or replays',async t=>{
 const f=fixture(t),s=f.make();await s.load();await s.save(snap(2,[item]));
 const writer=fork(f,'sqlite-inflight');try{await writer.wait('uncommitted');}finally{await writer.kill();}
 a.deepEqual(await f.make().load(),snap(2,[item]));
 const repo=f.make(),save=repo.save.bind(repo);repo.save=async q=>{await save(q);throw Error('claim ack lost after COMMIT');};
 let starts=0;const m=model(repo,()=>starts++);await m.restore();await until(()=>m.isQueueHeld());a.equal(starts,0);
 const q=await f.make().load();a.equal(Object.keys(q.claims).length,1);
 const second=model(f.make(),()=>starts++);await second.restore();await delay(25);
 a.equal(second.isQueueHeld(),false);a.equal(starts,0);a.equal((await f.make().load()).items.length,0);
});

test('a valid older candidate where the same job was pending cannot satisfy a later independently pinned review after claim',async t=>{
 const f=fixture(t),root=fs.realpathSync(f.dir),review=require('../../tools/review-encode-queue.cjs');
 const s=f.make();await s.load();await s.save(snap(2,[item]));
 const snapshots=[];
 for(const [n,ref] of [['previous','QA-1'],['latest','QA-2']]){
  const source=p.join(root,n),dest=p.join(root,n+'-prepared');fs.mkdirSync(source);
  for(const suffix of ['.v2.sqlite','.v2.sqlite.identity'])fs.copyFileSync(f.file+suffix,p.join(source,'encodeQueue.json'+suffix));
  const digest=review.inspect(source).reviewDigest;await review.main(['--prepare',source,dest,digest,ref,'--all-writers-stopped-and-outputs-reconciled']);
  const pin=JSON.parse(fs.readFileSync(p.join(dest,'REVIEWED.json'))).successorDigest;snapshots.push({dest,digest,ref,pin});
  if(n==='previous')await s.save(snap(2,[item],{1:'c7e96396-65ef-4d5d-a0db-22adc3d5a648'}));
 }
 const [old,next]=snapshots;a.equal(review.verify(old.dest,old.digest,old.ref,old.pin).pending,1);
 a.equal(review.verify(next.dest,next.digest,next.ref,next.pin).pending,0);
 a.throws(()=>review.verify(old.dest,next.digest,next.ref,next.pin));a.throws(()=>review.verify(next.dest,next.digest,next.ref,old.pin));
});

test('jobs behind an interrupted or unstartable one still run; an interrupted source is never removed',async t=>{
 const f=fixture(t),s=f.make();await s.load();
 const jobs=[{...item,removeOriginal:true},{...item,encodeId:2,removeOriginal:true},{...item,encodeId:3,sourceVideoFileId:9,removeOriginal:true}];
 await s.save(snap(4,jobs,{1:'c7e96396-65ef-4d5d-a0db-22adc3d5a648'}));
 const started=[];const m=model(f.make(),e=>{started.push(e.v);if(e.v.encodeId===2)throw Error('spawn EINVAL');});
 await m.restore();await until(()=>started.length===2);
 a.deepEqual(started.map(x=>[x.encodeId,x.removeOriginal]),[[2,false],[3,true]]);a.equal(m.isQueueHeld(),false);
 await m.push(item);a.equal((await f.make().load()).items.some(x=>x.encodeId===4),true);
});
