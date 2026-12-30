'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),net=require('node:net');
const {fork}=require('node:child_process'),{once,EventEmitter}=require('node:events');
const {onChildClosed,WorkerLifetime,ServiceListeners}=require('../../dist/util/ServiceLifetime');
const pause=ms=>new Promise(ok=>setTimeout(ok,ms));
const bind=async(port=0)=>{const s=http.createServer((_q,r)=>r.end('original'));s.listen(port,'127.0.0.1');await once(s,'listening');return s;};
function worker(t,port,mode){
 const c=fork(require.resolve('../support/service-lifecycle-fixture.cjs'),[String(port),mode],{stdio:['ignore','ignore','pipe','ipc']});
 let stderr='';c.stderr.on('data',d=>stderr+=d);
 const done=once(c,'exit');t.after(async()=>{if(c.exitCode===null&&c.signalCode===null)c.kill();await done;});
 const message=key=>new Promise((ok,no)=>{const closed=()=>no(Error('premature child exit '+stderr));
 const f=m=>{if(m[key]!==undefined){c.off('message',f);c.off('exit',closed);ok(m[key]);}};c.on('message',f);c.once('exit',closed);});
 return {c,done,message};
}
test('real ServiceExecutor and HTTP: parent loss closes existing GUI connection and frees same port', {timeout:12000}, async t=>{
 const w=worker(t,0,'normal'),port=await w.message('ready');
 assert.deepEqual(await (await fetch('http://127.0.0.1:'+port+'/ordinary')).json(),{fixture:true,restores:1});
 const socket=net.connect(port,'127.0.0.1');await once(socket,'connect');socket.on('error',()=>{});const closed=once(socket,'close');
 w.c.disconnect();assert.deepEqual(await w.done,[1,null]);await closed;
 const next=await bind(port);try{assert.equal(await (await fetch('http://127.0.0.1:'+port)).text(),'original');}finally{next.closeAllConnections();await new Promise(r=>next.close(r));}
});
test('occupied HTTP port is not reported ready and previous owner continues serving', {timeout:10000},async t=>{
 const held=await bind();t.after(()=>new Promise(r=>{held.closeAllConnections();held.close(r);}));
 const port=held.address().port,w=worker(t,port,'normal');let ready=0,restores;w.c.on('message',m=>{if(m.ready)++ready;if(m.fatal)restores=m.restores;});
 assert.equal(await w.message('fatal'),'EADDRINUSE');assert.deepEqual(await w.done,[1,null]);assert.equal(ready,0);assert.equal(restores,0);
 assert.equal(await (await fetch('http://127.0.0.1:'+port)).text(),'original');
});
test('parent lost before restore completes cannot open late HTTP listener',{timeout:10000},async t=>{
 const w=worker(t,0,'wait');let ready=false;w.c.on('message',m=>{if(m.ready)ready=true;});
 const port=await w.message('restoring');await assert.rejects(fetch('http://127.0.0.1:'+port+'/ordinary'));w.c.disconnect();assert.deepEqual(await w.done,[1,null]);assert.equal(ready,false);
});
test('a failed secondary bind rolls back a successful sibling and never closes unrelated listeners',async()=>{
 const h=await bind(),p=h.address().port;const a=http.createServer(),b=http.createServer(),g=new ServiceListeners();
 try{await assert.rejects(g.open([{server:a,port:0,host:'127.0.0.1'},{server:b,port:p,host:'127.0.0.1'}]),{code:'EADDRINUSE'});
 assert.equal(a.listening,false);assert.equal(h.listening,true);
 }finally{g.close();await new Promise(r=>h.close(r));}
});
test('worker replacement only once after close, never on send failure, exit or draining Operator',async()=>{
 const c=new EventEmitter();let restarts=0,errors=0,stopping=false;onChildClosed(c,()=>stopping,()=>++restarts,()=>++errors,5);
 c.emit('error',Error('fixture IPC'));c.emit('error',Error('fixture IPC'));c.emit('disconnect');await pause(10);
 assert.deepEqual([restarts,errors],[0,2]);c.emit('exit',1);c.emit('close',1);await pause(15);assert.equal(restarts,1);
 const d=new EventEmitter();onChildClosed(d,()=>stopping,()=>++restarts,()=>{},5);d.emit('close',1);stopping=true;await pause(15);assert.equal(restarts,1);
});
test('stuck drain times out and signals never run two cleanups',async()=>{
 let starts=0;const codes=[];const life=new WorkerLifetime(async()=>{++starts;await new Promise(()=>{});},c=>codes.push(c),20);
 await Promise.all([life.stop(0),life.stop(1)]);assert.deepEqual([starts,codes,life.stopping],[1,[1],true]);
});

test('actual EPGUpdateExecutor exits on IPC disconnect instead of running a second update loop',{timeout:6000},async t=>{
 const w=worker(t,0,'epg');await w.message('epg');w.c.disconnect();assert.deepEqual(await w.done,[1,null]);
});
