'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const {EventEmitter, once}=require('node:events');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const express=require('express');
const {randomUUID}=require('node:crypto');
const {RecordingFileReferences,recordingFileReferences}=require('../../dist/model/operator/storage/RecordingFileReferences');
const {withLocalVideoReference}=require('../../dist/model/operator/storage/LocalRecordingReference');
const {serveReferencedVideoFile}=require('../../dist/model/service/RecordedFileReference');
const IPCServer=require('../../dist/model/ipc/IPCServer').default;
const IPCClient=require('../../dist/model/ipc/IPCClient').default;
const {ModelName}=require('../../dist/model/ipc/IPCMessageDefine');

test('複数参照・排他の競合、異なる所有者と古い解放通知を区別する',()=>{
    const r=new RecordingFileReferences(), a={}, b={}, token=randomUUID();
    assert.equal(r.acquire(a,token),true);
    assert.equal(r.acquire(b,token),true);
    r.release(a,token);
    assert.equal(r.tryExclusive(),null);
    r.releaseOwner(b);
    const unlock=r.tryExclusive();assert.equal(typeof unlock,'function');
    assert.equal(r.acquire(a,token),false);
    assert.equal(r.tryExclusive(),null);
    unlock();
    const next=r.tryExclusive();unlock();
    assert.equal(r.acquire(a,token),false);
    next();assert.equal(r.acquire(a,token),true);
});
test('IPC切断だけでは参照を解放せず、別所有者からの解除も拒む',()=>{
    const server=new IPCServer(...Array.from({length:17},()=>({})));
    const child=()=>{const c=new EventEmitter();c.connected=true;c.sent=[];c.send=m=>c.sent.push(m);return c;};
    const old=child(),next=child(), token=randomUUID();
    try {
        server.register(old);
        old.emit('message',{model:ModelName.recordingFileReference,func:'acquire',args:{token},id:1});
        assert.equal(old.sent.at(-1).result,true);
        old.connected=false;old.emit('disconnect');
        assert.equal(recordingFileReferences.tryExclusive(),null);
        server.register(next);
        next.emit('message',{model:ModelName.recordingFileReference,func:'release',args:{token},id:2});
        assert.equal(recordingFileReferences.tryExclusive(),null);
        recordingFileReferences.release(old,token);
        old.emit('exit');
        const unlock=recordingFileReferences.tryExclusive();assert.equal(typeof unlock,'function');unlock();
        next.emit('message',{model:ModelName.recordingFileReference,func:'acquire',args:{token},id:3});
        assert.equal(recordingFileReferences.hasReaders(),true);
        next.emit('message',{model:ModelName.recordingFileReference,func:'release',args:{token},id:4});
    }finally{old.emit('exit');next.emit('exit');}
});
test('IPC取得失敗時は同じトークンを解放し、成功時の解放は冪等',async()=>{
    const client=Object.create(IPCClient.prototype),calls=[];
    client.send=async msg=>{calls.push(msg);if(msg.func==='acquire')throw Error('IPCTimeout');};
    await assert.rejects(client.acquireRecordingFileReference(),/IPCTimeout/);
    assert.deepEqual(calls.map(c=>c.func),['acquire','release']);
    assert.equal(calls[0].args.token,calls[1].args.token);
    calls.length=0;client.send=async msg=>{calls.push(msg);return true;};
    const release=await client.acquireRecordingFileReference();await release();await release();
    assert.deepEqual(calls.map(c=>c.func),['acquire','release']);
});

async function serverFixture(t, resolveOverride){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'epgs-ref-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const file=path.join(dir,'video.ts');fs.writeFileSync(file,Buffer.alloc(4*1024*1024,0x47));
    const registry=new RecordingFileReferences(),owner={};
    let count=0;
    const acquire=async()=>{
        const token=randomUUID();
        if(!registry.acquire(owner,token))throw Error('RecordingFileReferenceBusy');
        count++;
        return async()=>{registry.release(owner,token);count--;};
    };
    const app=express();
    app.get('/video',async(req,res)=>{
        try{await serveReferencedVideoFile(req,res,resolveOverride??(async()=>({path:file,mime:'video/mp2t'})),'missing',false,acquire);}
        catch(e){if(!res.headersSent&&!res.destroyed)res.status(e.message==='RecordingFileReferenceBusy'?409:500).end();}
    });
    const server=app.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    return {url:'http://127.0.0.1:'+server.address().port+'/video',registry,count:()=>count};
}
const waitFor=async predicate=>{for(let i=0;i<100;i++){if(predicate())return;await new Promise(r=>setTimeout(r,10));}assert.fail('condition timed out');};
test('実HTTP: 排他中409、Range GET/HEAD/416終了後に参照を解放する',async t=>{
    const f=await serverFixture(t),unlock=f.registry.tryExclusive();
    assert.equal((await fetch(f.url)).status,409);unlock();
    const range=await fetch(f.url,{headers:{Range:'bytes=0-187'}});
    assert.equal(range.status,206);assert.equal((await range.arrayBuffer()).byteLength,188);
    await waitFor(()=>f.count()===0);
    const head=await fetch(f.url,{method:'HEAD',headers:{Range:'bytes=0-187'}});
    // Range は GET にだけ適用する (RFC 9110)。HEAD は全体の長さを返す
    assert.equal(head.status,200);assert.equal(head.headers.get('content-length'),String(4*1024*1024));
    await waitFor(()=>f.count()===0);
    assert.equal((await fetch(f.url,{headers:{Range:'bytes=99999999-'}})).status,416);
    await waitFor(()=>f.count()===0);
});
test('実HTTP: DB/path解決中の切断後に参照を解除する',async t=>{
    let proceed;
    const pending=new Promise(r=>{proceed=r;});
    const f=await serverFixture(t,()=>pending);
    const req=http.get(f.url);req.on('error',()=>{});
    await waitFor(()=>f.count()===1);
    assert.equal(f.registry.tryExclusive(),null);
    req.destroy();await once(req,'close').catch(()=>undefined);
    proceed(null);await waitFor(()=>f.count()===0);
});
test('実HTTP: 大容量応答を中断してもclose後に参照が残らない',async t=>{
    const f=await serverFixture(t);
    await new Promise((resolve,reject)=>{
        const req=http.get(f.url,res=>{
            res.once('data',()=>{res.destroy();req.destroy();resolve();});
            res.on('error',()=>{});
        });req.on('error',reject);
    });
    await waitFor(()=>f.count()===0);
});

test('参照scopeはstop要求で解放せず、実ファイルcloseと子プロセスcloseの両方を待つ',async()=>{
    const {RecordingReferenceScope}=require('../../dist/model/service/RecordingReferenceScope');
    const {PassThrough}=require('node:stream');
    const owner={},r=new RecordingFileReferences(),token=randomUUID();
    assert.equal(r.acquire(owner,token),true);
    const scope=new RecordingReferenceScope(async()=>r.release(owner,token));
    const child=new EventEmitter(),source=new PassThrough();
    scope.trackChild(child);scope.trackReadable(source);
    const finish=scope.finish();
    child.emit('exit',0);source.destroy();
    await once(source,'close');
    assert.equal(r.tryExclusive(),null);
    child.emit('close',0);await finish;
    assert.equal(scope.finish(),finish);
    const unlock=r.tryExclusive();assert.equal(typeof unlock,'function');unlock();
});
test('Serviceからの手動削除も参照取得済みなら実行せず、解放後だけ実行する',async()=>{
    const called=[];
    const deps=Array.from({length:17},()=>({}));
    const RecordedManageModel=require('../../dist/model/operator/recorded/RecordedManageModel').default;
    const manager=Object.create(RecordedManageModel.prototype);
    manager.videoFileDB={findId:async id=>({id,recordedId:7})};
    manager.recordedDB={findId:async()=>null};
    manager.deleteInner=async id=>called.push(id);
    manager.deleteVideoFileInner=async id=>called.push(id);
    deps[1]=manager;
    const container=require('../../dist/model/ModelContainer').default;
    container.bind('IVideoFileDB').toConstantValue(manager.videoFileDB);
    const server=new IPCServer(...deps);
    const child=new EventEmitter();child.connected=true;child.sent=[];child.send=m=>child.sent.push(m);
    const token=randomUUID();
    const send=(id,model,func,args)=>child.emit('message',{id,model,func,args});
    try{
        server.register(child);
        send(1,ModelName.recordingFileReference,'acquire',{token,videoFileId:8});
        await waitFor(()=>child.sent.some(x=>x.id===1));
        send(2,ModelName.recorded,'delete',{recordedId:7});
        await waitFor(()=>child.sent.some(x=>x.id===2));
        send(3,ModelName.recorded,'deleteVideoFile',{videoFileId:8});
        await waitFor(()=>child.sent.some(x=>x.id===3));
        assert.deepEqual(called,[]);
        assert.equal(child.sent.find(x=>x.id===2).error,'RecordingFileReferenceBusy');
        assert.equal(child.sent.find(x=>x.id===3).error,'RecordingFileReferenceBusy');
        send(4,ModelName.recordingFileReference,'release',{token});
        send(5,ModelName.recorded,'deleteVideoFile',{videoFileId:8});
        await waitFor(()=>child.sent.some(x=>x.id===5));
        assert.deepEqual(called,[8]);
    }finally{child.emit('exit');container.unbind('IVideoFileDB');}
});

test('古いServiceの削除操作は新しいServiceへ応答を誤配送せず、完了まで排他を保持する',async()=>{
    let resolveDelete, started=false;
    const deps=Array.from({length:17},()=>({}));
    const RecordedManageModel=require('../../dist/model/operator/recorded/RecordedManageModel').default;
    const manager=Object.create(RecordedManageModel.prototype);
    manager.deleteInner=async()=>{started=true;await new Promise(r=>resolveDelete=r);};
    deps[1]=manager;
    const server=new IPCServer(...deps);
    const child=()=>{const c=new EventEmitter();c.connected=true;c.sent=[];c.send=m=>c.sent.push(m);return c;};
    const old=child(),fresh=child(),token=randomUUID();
    try{
        server.register(old);
        old.emit('message',{id:1,model:ModelName.recorded,func:'delete',args:{recordedId:7}});
        await waitFor(()=>started);
        old.connected=false;old.emit('exit');
        server.register(fresh);
        assert.equal(recordingFileReferences.tryExclusive(7,{userRequest:true}),null);
        resolveDelete();
        await waitFor(()=>!recordingFileReferences.isBusy());
        assert.equal(fresh.sent.some(m=>m.id===1),false);
        fresh.emit('message',{id:3,model:ModelName.recordingFileReference,func:'acquire',args:{token}});
        assert.equal(fresh.sent.at(-1).result,true);
        fresh.emit('message',{id:4,model:ModelName.recordingFileReference,func:'release',args:{token}});
    }finally{old.emit('exit');fresh.emit('exit');}
});

test('録画ID別の参照・削除は他番組と競合せず、全体cleanupだけ全参照と競合する',()=>{
    const r=new RecordingFileReferences(),owner={},token=randomUUID();
    assert.equal(r.acquire(owner,token,10),true);
    assert.equal(r.tryExclusive(10),null);
    const unlock=r.tryExclusive(11);assert.ok(unlock);
    assert.equal(r.acquire(owner,randomUUID(),11),false);
    assert.equal(r.acquire(owner,randomUUID(),12),true);
    assert.equal(r.tryExclusive(),null);
    const other=r.tryExclusive(13);assert.ok(other);
    unlock();other();r.releaseOwner(owner);
    const global=r.tryExclusive();assert.ok(global);
    assert.equal(r.acquire(owner,token,10),false);global();
});
test('DB照会中のrelease/Service終了・所属変更で参照が復活しない',async()=>{
    for(const exit of [false,true]){
        const r=new RecordingFileReferences(),owner={},token=randomUUID();let complete;
        const pending=r.acquireResolved(owner,token,()=>new Promise(resolve=>complete=resolve));
        assert.equal(r.isBusy(),true);
        if(exit)r.releaseOwner(owner);else r.release(owner,token);
        complete(10);assert.equal(await pending,false);assert.equal(r.isBusy(),false);
    }
    const r=new RecordingFileReferences(),owner={},token=randomUUID();let calls=0;
    assert.equal(await r.acquireResolved(owner,token,async()=>++calls===1?10:11),false);
    assert.equal(r.isBusy(),false);
    await assert.rejects(r.acquireResolved(owner,token,async()=>{throw Error('DB offline');}),/DB offline/);
    assert.equal(r.isBusy(),false);
});
test('ローカル TS は録画を参照保護し、外部 TS はサムネイル生成と同じく録画ロックを取らない',async()=>{
    const recordedId=987654321;
    const videoDB={findId:async id=>({id,recordedId,isExternalFile:id===2})};
    await withLocalVideoReference(videoDB,1,async()=>{
        assert.equal(recordingFileReferences.tryExclusive(recordedId),null);
    });
    await withLocalVideoReference(videoDB,2,async()=>{
        const unlock=recordingFileReferences.tryExclusive(recordedId);
        assert.equal(typeof unlock,'function');
        unlock();
    });
});
test('所属再確認中は対象録画の削除を拒否し、別録画の削除は許可する',async()=>{
    const r=new RecordingFileReferences(),owner={},token=randomUUID();let complete,calls=0;
    const pending=r.acquireResolved(owner,token,async()=>++calls===1?10:new Promise(resolve=>complete=resolve));
    await waitFor(()=>calls===2);
    assert.equal(r.tryExclusive(10),null);
    const unlock=r.tryExclusive(11);assert.ok(unlock);unlock();
    r.release(owner,token);complete(10);assert.equal(await pending,false);
    assert.equal(r.isBusy(),false);
});
test('動画IDからOperatorのDBで録画IDを解決し、同じ録画の別動画も保護する',async t=>{
    const container=require('../../dist/model/ModelContainer').default;
    const RecordedManageModel=require('../../dist/model/operator/recorded/RecordedManageModel').default;
    const manager=Object.create(RecordedManageModel.prototype),calls=[];
    const videoDB={findId:async id=>id===99?null:{id,recordedId:id===8?11:10,isExternalFile:id===20}};
    manager.videoFileDB=videoDB;
    manager.recordedDB={findId:async()=>null};
    manager.deleteInner=async id=>calls.push(id);
    manager.deleteVideoFileInner=async id=>calls.push(id);
    container.bind('IVideoFileDB').toConstantValue(videoDB);
    t.after(()=>container.unbind('IVideoFileDB'));
    const deps=Array.from({length:17},()=>({}));deps[1]=manager;
    const server=new IPCServer(...deps),child=new EventEmitter();child.connected=true;child.sent=[];child.send=m=>child.sent.push(m);
    const send=async(id,model,func,args)=>{
        child.emit('message',{id,model,func,args});
        await waitFor(()=>child.sent.some(x=>x.id===id));return child.sent.find(x=>x.id===id);
    };
    try{
        server.register(child);const token=randomUUID();
        assert.equal((await send(1,ModelName.recordingFileReference,'acquire',{token,videoFileId:7})).result,true);
        assert.equal((await send(2,ModelName.recorded,'delete',{recordedId:10})).error,'RecordingFileReferenceBusy');
        assert.equal((await send(3,ModelName.recorded,'deleteVideoFile',{videoFileId:9})).error,'RecordingFileReferenceBusy');
        assert.equal((await send(4,ModelName.recorded,'delete',{recordedId:11})).error,undefined);
        assert.equal((await send(5,ModelName.recorded,'deleteVideoFile',{videoFileId:8})).error,undefined);
        assert.deepEqual(calls,[11,8]);
        await send(6,ModelName.recordingFileReference,'release',{token});
        // 外部登録ファイルは削除で unlink されないので、他の録画の削除は止めない。全体 cleanup だけ止める。
        assert.equal((await send(7,ModelName.recordingFileReference,'acquire',{token,videoFileId:20})).result,true);
        assert.equal((await send(8,ModelName.recorded,'delete',{recordedId:11})).error,undefined);
        assert.equal(recordingFileReferences.tryExclusive(),null);
        await send(9,ModelName.recordingFileReference,'release',{token});
        assert.equal((await send(10,ModelName.recordingFileReference,'acquire',{token,videoFileId:-1})).error,'InvalidRecordingFileReference');
    }finally{child.emit('exit');}
});

test('通常のtmp移動は移動中の削除を拒み、DBの移動先変更を検出する',async()=>{
    const RecordingUtilModel=require('../../dist/model/operator/recording/RecordingUtilModel').default;
    const model=Object.create(RecordingUtilModel.prototype),r=recordingFileReferences,owner={},token=randomUUID();
    let row={id:7,recordedId:10,parentDirectoryName:'tmp',filePath:'original.ts'},calls=0;
    model.videoFileDB={findId:async()=>row};
    model.movingFromTmpInner=async()=>{
        calls++;
        assert.equal(r.tryExclusive(10,{userRequest:true}),null);
        const other=randomUUID();assert.equal(r.acquire(owner,other,11),true);r.release(owner,other);
        return '/new.ts';
    };
    assert.equal(r.acquire(owner,token,10),true);
    try{
        // 視聴中の参照があっても移動できる
        assert.equal(await model.movingFromTmp({},7),'/new.ts');assert.equal(calls,1);
        r.release(owner,token);
        let reads=0;model.videoFileDB.findId=async()=>++reads===1?row:{...row,filePath:'changed.ts'};
        await assert.rejects(model.movingFromTmp({},7),/RecordingFilePathChanged/);assert.equal(calls,1);
        assert.equal(r.isBusy(),false);
    }finally{r.releaseOwner(owner);}
});
