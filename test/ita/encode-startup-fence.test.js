'use strict';
require('reflect-metadata');const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const Events=require('node:events'),Model=require('../../dist/model/service/encode/EncodeManageModel').default,Store=require('../../dist/model/service/encode/EncodeQueueStoreModel').default;
const IPC=require('../../dist/model/ipc/IPCServer').default,Api=require('../../dist/model/api/encode/EncodeApiModel').default;
const option={recordedId:1,sourceVideoFileId:2,parentDir:'fixture',mode:'mock',removeOriginal:false,encodeId:5};
const logger={getLogger:()=>({encode:{error(){},info(){}},system:{error(){}}})};
function manager(store,provider){const m=new Model(logger,{getConfig:()=>({concurrentEncodeNum:1})},{},provider,{},store);m.emitNeedsCheckQueue=()=>{};return m;}
test('incomplete persisted queue preserves every original byte; no partial provider or cancel/write on error',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'encode-qa-'));t.after(()=>fs.rmSync(tmp,{force:true,recursive:true}));const file=path.join(tmp,'encodeQueue.json');
 for(const invalid of ['{bad',JSON.stringify({idCnt:8,items:[option,null]}),JSON.stringify({idCnt:8,items:[option,option]})]){
  fs.writeFileSync(file,invalid);const store=new Store(logger);store.filePath=file;let allocations=0;
  const m=manager(store,async()=>{allocations++;return {};});await m.restore();assert.equal(m.isQueueHeld(),true);assert.equal(allocations,0);
  assert.equal((await new Api(m,{},{},{}).getAll(false)).restoreHeld,true);
  await assert.rejects(m.push(option),/EncodeQueueUnavailable/);await assert.rejects(m.cancel(5),/EncodeQueueUnavailable/);
  assert.equal(fs.readFileSync(file,'utf8'),invalid);assert.equal(fs.existsSync(file+'.tmp'),false);
 }
});
test('slow restore does not assign a duplicate job ID and empty saved list preserves its high-water mark',async()=>{
 let resume,factory=0;const store={load:()=>new Promise(r=>{resume=r;}),save:async()=>{}};
 const m=manager(store,async()=>{++factory;return {setOption(){}}});
 const starting=m.restore();await assert.rejects(m.push(option),/EncodeQueueUnavailable/);resume({format:2,claims:{},idCnt:41,items:[option]});await starting;
 assert.equal(m.isQueueHeld(),false);assert.equal(factory,1);assert.equal(m.idCnt,41);await m.restore();assert.equal(factory,1);
 const e=manager({load:async()=>({format:2,claims:{},idCnt:80,items:[]})},async()=>{});await e.restore();assert.equal(e.idCnt,80);
});
test('failed provider preparation never starts or publishes a partial restored list',async()=>{
 let n=0;const m=manager({load:async()=>({format:2,claims:{},idCnt:7,items:[option,{...option,encodeId:6}]})},async()=>{if(++n===2)throw Error('fixture unavailable');return {setOption(){}};});
 await m.restore();assert.equal(m.isQueueHeld(),true);assert.deepEqual(m.getEncodeInfo(),{runningQueue:[],waitQueue:[]});
});
test('Operator never hands a raw encode action to either old or replacement child via IPC',()=>{
 const server=new IPC(...Array.from({length:17},()=>({})));const a=new Events(),b=new Events();const sent=[];
 for(const c of [a,b]){c.connected=true;c.send=(msg)=>sent.push(msg);}
 try{server.register(a);a.emit('message',{type:'encodeAdmission',state:'ready'});a.connected=false;a.emit('exit');
 server.register(b);b.emit('message',{type:'encodeAdmission',state:'ready'});a.emit('message',{type:'encodeAdmission',state:'ready'});
 assert.equal(typeof server.setEncode,'undefined');assert.equal(sent.filter(m=>m.type==='pushEncode').length,0);}
 finally{b.emit('exit');}
});
