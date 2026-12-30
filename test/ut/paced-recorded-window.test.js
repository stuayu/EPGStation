'use strict';
require('reflect-metadata');
const test = require('node:test'), assert = require('node:assert/strict');
const { PassThrough, Readable } = require('node:stream');
const { setTimeout: sleep } = require('node:timers/promises');
const Store = require('../../dist/model/service/stream/util/HLSMemoryStoreModel').default;
const Paced = require('../../dist/model/service/stream/llhls/PacedRecordedFragmentSequence').default;
const make = () => new Store({ getLogger:()=>({stream:{info(){}},system:{info(){}}}) });
test('only actual complete segment GET opens the read-ahead window; byte and history bounds hold', async () => {
    const s=make(), w=s.openPacedRecording(1,2,2,5), sig=new AbortController().signal;
    const put=(n,init=null)=>w.append(init, Buffer.alloc(2,n),1,0);
    put(0,Buffer.from('init')); put(1);
    let woke=false;const waiting=w.wait(sig,2).then(()=>woke=true);
    assert.match(s.getPlaylist(1),/stream1-0.m4s/);await s.getPart(1,1,0);s.getInitSegment(1);assert.equal(s.getSegment(1,2),null);
    await sleep(10);assert.equal(woke,false); s.getSegment(1,0); await waiting;put(2);
    assert.equal(w.stats().mediaBytes,4);assert.equal(s.getSegment(1,0),null);
    assert.throws(()=>put(3)); await assert.rejects(w.wait(sig,6));w.close();
});
test('deleting/replacing entry wakes blocked owner; stale close and finish cannot touch replacement', async () => {
    for (const replace of [true,false]) {
        const s=make(),w=s.openPacedRecording(9,1,1,8);w.append(Buffer.from('init'),Buffer.from('a'),1,0);
        const waiting=w.wait(new AbortController().signal);
        if (replace) s.create(9,'live');else {s.delete(9);s.create(9,'live');}
        await assert.rejects(waiting,/replaced/);assert.throws(()=>w.finish(0));w.close();assert.equal(s.has(9),true);
    }
});
test('unexpected metadata or empty input cannot produce a clean playlist; active producer stopped once', async () => {
    for (const bytes of [Buffer.alloc(0),Buffer.from([0,0,0,9,101,109,115,103,0])]) {
        const s=make(),w=s.openPacedRecording(1),p=new Paced(w,200,50);let opened=0,stops=0;
        const f=()=>{opened++;return { output:Readable.from([bytes]),finished:Promise.resolve(),stop:async()=>{stops++;} };};
        const r=await p.run([f,f]);assert.equal(r.ended,false);assert.equal(r.sourceCleanupConfirmed,true);
        assert.equal(s.has(1),false);assert.equal(stops,1);assert.equal(opened,1);
    }
});
test('unresponsive source times out; uncertain close keeps reference pending until evidence arrives', async () => {
    const s=make(), w=s.openPacedRecording(3);let close,stops=0;
    const gate=new Promise(r=>close=r), forever=new Promise(()=>{});
    const f=()=>({output:new PassThrough(),finished:forever,stop:async()=>{stops++;await gate;}});
    const r=await new Paced(w,25,20).run([f,f]);assert.equal(r.ended,false);assert.equal(stops,1);
    assert.equal(s.has(3),false);assert.equal(r.sourceCleanupConfirmed,false);close();assert.equal(await r.lateCleanup,true);
});
test('cancel while factory is opening releases only its own late-confirmed source', async () => {
    const s=make(),w=s.openPacedRecording(4),ctrl=new AbortController();let resolveFactory,stops=0;
    const f=()=>new Promise(r=>{resolveFactory=r;});
    const result=new Paced(w,200,20).run([f,f],ctrl.signal);
    while (!resolveFactory) await sleep(1);
    ctrl.abort();const r=await result;assert.equal(s.has(4),false);assert.equal(r.sourceCleanupConfirmed,false);
    s.create(4,'live');resolveFactory({ output:new PassThrough(),finished:Promise.resolve(),stop:async()=>{stops++;} });
    assert.equal(await r.lateCleanup,true);assert.equal(stops,1);assert.equal(s.has(4),true);
});
test('progressive playlist keeps the declared target across refreshes, refuses unexpected longer fragments', () => {
    const s=make(),w=s.openPacedRecording(15,4,1,1024,2);
    w.append(Buffer.from('init'),Buffer.from('a'),0.9,0);assert.match(s.getPlaylist(15),/#EXT-X-TARGETDURATION:2\n/);
    w.append(null,Buffer.from('b'),1.8,0);assert.match(s.getPlaylist(15),/#EXT-X-TARGETDURATION:2\n/);
    assert.throws(()=>w.append(null,Buffer.from('c'),2.3,0),/invalid paced/);assert.equal(w.stats().nextSeq,2);w.close();
});
test('ambiguous store close does not bypass child cleanup or turn failure into ENDLIST', async () => {
    const s=make(),w=s.openPacedRecording(19);let stops=0;
    const f=()=>({output:Readable.from([]),finished:Promise.resolve(),stop:async()=>{stops++;}});
    const r=await new Paced({...w,close:()=>{throw Error('store failure');}},200,20).run([f,f]);
    assert.equal(r.ended,false);assert.equal(r.sourceCleanupConfirmed,true);assert.equal(r.storeCleanupConfirmed,false);
    assert.equal(stops,1);assert.equal(s.getPlaylist(19),null);w.close();
});
test('HTTP HEAD, non-200, interrupted GET, and late finish after replacement cannot advance paced demand',async()=>{
    const {EventEmitter}=require('node:events'),Service=require('../../dist/model/service/ServiceServer').default;
    const s=make();const svc=Object.assign(Object.create(Service.prototype),{hlsMemoryStore:s,log:{system:{debug(){}}}});
    const request=async method=>{
        const res=Object.assign(new EventEmitter(),{statusCode:0,writableFinished:false,headers:{},
            setHeader(k,v){this.headers[k]=v;},status(n){this.statusCode=n;return this;},send(b){this.data=b;},end(){}});
        await svc.serveInMemoryHLSFile({method,params:{filename:'stream20-0.m4s'},query:{}},res,()=>assert.fail());
        return res;
    };
    const w=s.openPacedRecording(20,1,1,8);w.append(Buffer.from('i'),Buffer.from('blob'),1,0);
    const sig=new AbortController().signal;let woke=false;
    const wait=w.wait(sig).then(()=>{woke=true;});
    const head=await request('HEAD');assert.equal(head.headers['Content-Length'],'4');assert.equal(head.data,undefined);
    const incomplete=await request('GET');incomplete.emit('close');incomplete.writableFinished=true;incomplete.emit('finish');const conditional=await request('GET');
    conditional.statusCode=304;conditional.writableFinished=true;conditional.emit('finish');
    await sleep(10);assert.equal(woke,false);const delayed=await request('GET'),ok=await request('GET');
    assert.equal(ok.data.toString(),'blob');ok.writableFinished=true;ok.emit('finish');await wait;
    w.close();const replacement=s.openPacedRecording(20,1,1,8);replacement.append(Buffer.from('i'),Buffer.from('new'),1,0);
    let newWake=false;const later=replacement.wait(sig).then(()=>newWake=true);
    delayed.writableFinished=true;delayed.emit('finish');await sleep(10);assert.equal(newWake,false);
    s.peekPacedSegment(20,0).confirm();await later;replacement.close();
});
test('deletion or split-track replacement cancels an actively hung input without waiting for source timeout',async()=>{
    for(const role of [undefined,'v']){
        const s=make(),w=s.openPacedRecording(23);let opened=0,stops=0;
        const f=()=>{opened++;return {output:new PassThrough(),finished:new Promise(()=>{}),stop:async()=>{stops++;}};};
        const active=new Paced(w,5000,50,5000).run([f,f]);while(!opened)await sleep(1);
        if(role===undefined)s.delete(23);s.create(23,'live',role);
        const r=await Promise.race([active,sleep(600).then(()=>null)]);assert.ok(r);
        assert.equal(r.ended,false);assert.equal(r.sourceCleanupConfirmed,true);assert.equal(stops,1);
        assert.equal(s.has(23,role),true);
    }
});
test('keeping a paused viewer neither advances media nor fires source timeout; absent viewer expires independently',async()=>{
    for(const sendKeep of [false,true]){
        const s=make(),w=s.openPacedRecording(24,1);w.append(Buffer.from('i'),Buffer.from('a'),1,0);
        const ctrl=new AbortController();let opened=0;const factory=()=>{opened++;throw Error('should not prefetch');};
        const task=new Paced(w,30,40,110).run([factory,factory],ctrl.signal);
        if(sendKeep){
            const keep=setInterval(()=>w.keep(),10);
            try{await sleep(230);assert.equal(s.has(24),true);assert.equal(w.stats().nextSeq,1);}
            finally{clearInterval(keep);ctrl.abort();}
        }
        const r=await task;assert.equal(opened,0);assert.equal(r.ended,false);if(!sendKeep)assert.match(r.reason,/viewer lease expired/);
        assert.equal(s.has(24),false);assert.equal(w.keep(),false);
    }
});
test('noncooperative Readable cannot disable deadlines, and a pending iterator is not confirmed closed',async()=>{
    let unblock;const read=new Promise(r=>unblock=r);let stops=0;
    const source=new PassThrough();source[Symbol.asyncIterator]=()=>({
        next:()=>read,return:async()=>({done:true}),[Symbol.asyncIterator](){return this;},
    });
    const s=make(),w=s.openPacedRecording(25);
    const f=()=>({output:source,finished:new Promise(()=>{}),stop:async()=>{stops++;}});
    const r=await new Paced(w,25,20).run([f,f]);
    assert.equal(stops,1);assert.equal(s.has(25),false);assert.equal(r.ended,false);assert.equal(r.sourceCleanupConfirmed,false);
    unblock({done:true});assert.equal(await r.lateCleanup,true);
});
