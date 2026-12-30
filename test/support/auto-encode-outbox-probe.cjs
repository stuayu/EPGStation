'use strict';
require('reflect-metadata');const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto'),Store=require('../../dist/model/service/encode/EncodeQueueStoreModel').default,
 Model=require('../../dist/model/service/encode/EncodeManageModel').default,Lock=require('../../dist/model/ExecutionManagementModel').default;
const {persistAutoEncodeFinish,drainAutoEncode,autoEncodeBlocksDeletion}=require('../../dist/model/service/encode/AutoEncodeHandoff');
const logger={getLogger:()=>({encode:{info(){},error(){},warn(){}},system:{error(){}}})};
function receiver(dir,disabled=false){
 const st=new Store(logger);st.filePath=path.join(dir,'encodeQueue.json');
 const m=new Model(logger,{getConfig:()=>({concurrentEncodeNum:disabled?0:2})},new Lock(logger),async()=>({
    setOption(v){this.v=v;},getEncodeOption(){return this.v;},getEncodeId(){return this.v.encodeId;},getProgressInfo(){return null;},
    setOnFinish(){},start(){throw Error('fixture forbids process creation');}
 }),{emitAddEncode(){},emitErrorEncode(){},emitCancelEncode(){}},st);m.emitNeedsCheckQueue=()=>{};
 return {m,st};
}
async function seed(ds,id=3101,modes=3){
 const source=id+10000,reserve=id+20000,session=id+30000;
 await ds.getRepository('Recorded').insert({id,reserveId:reserve,channelId:42,startAt:1000,endAt:4000,duration:3000,isRecording:true,name:'合成録画',halfWidthName:'qa'});
 await ds.getRepository('VideoFile').insert({id:source,recordedId:id,parentDirectoryName:'qa',filePath:id+'.ts',type:'ts',name:'TS',size:188,isExternalFile:false});
 await ds.getRepository('RecordingSession').insert({id:session,reserveId:reserve,recordedId:id,channelId:42,state:'FINALIZING',
   scheduledStartAt:1000,scheduledEndAt:4000,createdAt:1000,updatedAt:1000});
 return {reserve:{id:reserve,encodeMode1:'qa',encodeMode2:modes>=2?'qa':null,encodeMode3:modes===3?'qa-3':null,
   encodeDirectory1:'slot-1',encodeDirectory2:'slot-2',encodeDirectory3:'slot-3',isDeleteOriginalAfterEncode:true},
   recordedId:id,sourceId:source,sessionId:session,status:'completed',endReason:'schedule-end',defaultDirectory:'qa',recovered:false};
}
async function contract(ds,other,dir,base=3101){
 const owner=randomUUID(),wrongOwner=randomUUID(),aDir=path.join(dir,'a'),bDir=path.join(dir,'b');
 fs.mkdirSync(aDir);fs.mkdirSync(bDir);
 const v=await seed(ds,base),repo=ds.getRepository('AutoEncodeOutbox');
 await assert.rejects(persistAutoEncodeFinish(ds,{...v,sessionId:v.sessionId+1},owner));
 assert.equal((await ds.getRepository('Recorded').findOneBy({id:base})).isRecording,true);
 assert.equal(await repo.countBy({recordedId:base}),0);await persistAutoEncodeFinish(ds,v,owner);
 await persistAutoEncodeFinish(other,v,owner);await assert.rejects(persistAutoEncodeFinish(ds,{...v,defaultDirectory:'changed'},owner));
 assert.equal((await repo.findOneBy({recordedId:base})).state,'pending');
 assert.equal((await ds.getRepository('RecordingSession').findOneBy({id:v.sessionId})).state,'FINISHED');
 assert.equal(await autoEncodeBlocksDeletion(ds,base),true);
 const a=receiver(aDir),b=receiver(bDir);await a.m.restore();await b.m.restore();assert.notEqual(a.m.identity(),b.m.identity());
 assert.equal(await drainAutoEncode(ds,wrongOwner,b.m,()=>true),0);assert.equal((await repo.findOneBy({recordedId:base})).ledger,null);
 const proxy={arm:()=>a.m.arm(),identity:()=>a.m.identity(),receipt:(...x)=>a.m.receipt(...x),admit:async(...x)=>{
    await a.m.admit(...x);throw Error('lost ACK after local COMMIT');}};
 await assert.rejects(drainAutoEncode(ds,owner,proxy,()=>true),/lost ACK/);
 const before=await repo.findOneBy({recordedId:base});assert.equal(before.state,'pending');assert.equal(before.ledger,a.m.identity());
 assert.deepEqual(a.m.getEncodeInfo().waitQueue.map(x=>x.id),[1,2,3]);
 assert.equal(await drainAutoEncode(other,owner,b.m,()=>true),0);assert.equal(b.m.getEncodeInfo().waitQueue.length,0);
 assert.equal(await drainAutoEncode(other,owner,a.m,()=>true),1);assert.equal(a.m.getEncodeInfo().waitQueue.length,3);
 const after=await repo.findOneBy({recordedId:base});assert.equal(after.state,'accepted');assert.equal(after.acceptedIds,'[1,2,3]');
 assert.equal(await autoEncodeBlocksDeletion(ds,base),true);
 await assert.rejects(a.m.receipt(before.delivery,'0'.repeat(64)));
 assert.deepEqual((await a.st.load()).items.map(x=>x.removeOriginal),[true,true,true]); // 予約の指定 (completed) を従来どおり引き継ぐ
 for(const id of [1,2,3])await a.m.cancel(id);
 await drainAutoEncode(ds,owner,a.m,()=>true);assert.equal((await repo.findOneBy({recordedId:base})).state,'retired');
 assert.equal(await autoEncodeBlocksDeletion(ds,base),false);
 const one=await seed(ds,base+1,1);await persistAutoEncodeFinish(ds,one,owner);
 await ds.getRepository('VideoFile').update({id:one.sourceId},{filePath:'changed.ts'});
 await drainAutoEncode(ds,owner,a.m,()=>true);assert.equal((await repo.findOneBy({recordedId:base+1})).state,'review');
 assert.equal(await autoEncodeBlocksDeletion(ds,base+1),true);
 const two=await seed(ds,base+2);await persistAutoEncodeFinish(ds,two,null);await persistAutoEncodeFinish(other,two,owner);
 assert.equal((await repo.findOneBy({recordedId:base+2})).owner,null);
 assert.equal((await repo.findOneBy({recordedId:base+2})).state,'review');assert.equal((await ds.getRepository('Recorded').findOneBy({id:base+2})).isRecording,false);
 const parallel=await seed(ds,base+3);await persistAutoEncodeFinish(ds,parallel,owner);
 await Promise.allSettled([drainAutoEncode(ds,owner,a.m,()=>true),drainAutoEncode(other,owner,b.m,()=>true)]);
 for(const candidate of [a,b])await drainAutoEncode(ds,owner,candidate.m,()=>true);
 const pinned=await repo.findOneBy({recordedId:base+3}),win=[a,b].find(c=>c.m.identity()===pinned.ledger);
 assert.ok(win);assert.equal(pinned.state,'accepted');assert.equal(a.m.getEncodeInfo().waitQueue.length+b.m.getEncodeInfo().waitQueue.length,3);
 for(const id of JSON.parse(pinned.acceptedIds))await win.m.cancel(id);
 await drainAutoEncode(ds,owner,win.m,()=>true);assert.equal((await repo.findOneBy({recordedId:base+3})).state,'retired');
 return {parallelPins:'one winner',committedSlots:3,afterReplyLoss:'same-receipt',pinnedOtherLedger:'refused',changedSource:'held',sourceAndSession:'atomic',activeSourceProtected:true};
}
module.exports={seed,contract,receiver};
