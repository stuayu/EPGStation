'use strict';
// Child used only by isolated test. No production configuration, network or encoder.
const fs=require('node:fs'),p=require('node:path'),cp=require('node:child_process');
const dir=process.argv[3];
if(!dir||!p.basename(dir).startsWith('epg-encode-v2-')||!fs.existsSync(p.join(dir,'fixture-only')))process.exit(2);
if(process.argv[2]==='dummy'){
 fs.appendFileSync(p.join(dir,'child-starts'),'1\n');
 const start=Date.now();const timer=setInterval(()=>{ if(fs.existsSync(p.join(dir,'stop-dummy'))||Date.now()-start>8000){
   clearInterval(timer);fs.writeFileSync(p.join(dir,'dummy-ended'),'1');}},20);
} else if(process.argv[2]==='sqlite-inflight'){
 const db=new(require('better-sqlite3'))(p.join(dir,'encodeQueue.json.v2.sqlite'),{fileMustExist:true});
 db.pragma('cache_size = 2');db.exec('BEGIN IMMEDIATE');
 db.prepare('UPDATE ledger SET data=?,revision=revision+1 WHERE singleton=1').run('x'.repeat(256*1024));
 process.send('uncommitted');setInterval(()=>{},1000);
} else {
 require('reflect-metadata');const Store=require('../../dist/model/service/encode/EncodeQueueStoreModel').default;
 const Model=require('../../dist/model/service/encode/EncodeManageModel').default,Lock=require('../../dist/model/ExecutionManagementModel').default;
 const log={getLogger:()=>({encode:{info(){},warn(){},error(){}},system:{info(){},warn(){},error(){}}})};
 const store=new Store(log);store.filePath=p.join(dir,'encodeQueue.json');
 const mode=process.argv[2];const model=new Model(log,{getConfig:()=>({concurrentEncodeNum:1})},new Lock(log),async()=>({
   setOption(v){this.v=v;},getEncodeOption(){return this.v;},getEncodeId(){return this.v.encodeId;},setOnFinish(){},
   async start(){
     if(mode==='claimed-before-child'){process.send('claimed');return new Promise(()=>{});}
     const child=cp.spawn(process.execPath,[__filename,'dummy',dir],{stdio:'ignore',detached:true});child.unref();
     process.send('spawned');
   }
 }),{emitAddEncode(){},emitErrorEncode(){}},store);
 (async()=>{const opt={recordedId:1,sourceVideoFileId:2,mode:'fixture',parentDir:'fixture',removeOriginal:false};
   if(mode==='pending')model.emitNeedsCheckQueue=()=>{};
   await model.restore();if(mode==='pending'){await model.push(opt);process.send('pending');}
   else if(mode==='claimed-before-child'||mode==='active'){await model.push(opt);}
   else {process.send(model.isQueueHeld()?'held':'ready');}
   setInterval(()=>{},1000);
 })().catch(err=>{process.send(String(err));process.exitCode=1;});
}
