'use strict';
require('reflect-metadata');
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const express=require('express');
const {once}=require('node:events');
const {randomUUID}=require('node:crypto');
const {serveContinuationFile,responseContinuationReadError}=require('../../dist/model/service/ContinuationFileRead');
const {RecordingFileReferences}=require('../../dist/model/operator/storage/RecordingFileReferences');
const {continuationFileName}=require('../../dist/model/operator/recording/RecordingContinuationPlan');

async function fixture(t){
    const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'epg-fragment-read-')));
    await fs.writeFile(path.join(root,'.mounted'),'marker');
    const stat=await fs.stat(root);
    const plan={version:1,recordedId:11,videoFileId:22,reserveId:33,sessionId:44,segmentNo:2,destinationName:'backup',
        root,rootDevice:stat.dev,rootInode:stat.ino,marker:'.mounted',folder:'.epgstation-continuation-11-'+randomUUID(),createdAt:Date.now()};
    const folder=path.join(root,plan.folder),file=path.join(folder,continuationFileName(plan));
    await fs.mkdir(folder);
    const body=Buffer.alloc(188*40000,0x47);
    for(let i=0;i<body.length;i+=188)body[i+1]=(i/188)%256;
    await fs.writeFile(file,body);
    const info=await fs.stat(file);
    await fs.writeFile(path.join(folder,'manifest.json'),JSON.stringify({version:1,recordedId:11,sessionId:44,videoFileId:22,reserveId:33,
        destinationName:'backup',destinationDevice:String(stat.dev),segment:continuationFileName(plan)}));
    await fs.writeFile(path.join(folder,'finished.json'),JSON.stringify({version:1,observedFileSize:body.length,bytesAccepted:body.length}));
    const row={recordedId:11,sessionId:44,segmentNo:2,state:'closed',planJson:JSON.stringify(plan),
        identityJson:JSON.stringify({device:info.dev,inode:info.ino}),observedSize:body.length};
    const session={id:44,recordedId:11,reserveId:33,state:'FINISHED',endReason:'storage-segmented'};
    const recorded={id:11,isRecording:false,endReason:'storage-segmented',videoFiles:[{id:22,recordedId:11,type:'ts',isExternalFile:false}]};
    const config={recorded:[{name:'backup',path:root,mountMarker:'.mounted'}],recording:{storageContinuationReadEnabled:true}};
    const registry=new RecordingFileReferences(),owner={};
    let refs=0;
    const deps={config:()=>config,sessions:{findById:async id=>id===44?session:null},records:{
        findId:async id=>id===11?recorded:null,findRecordingContinuations:async(id,sid)=>id===11&&sid===44?[row]:[],
    },acquire:async videoFileId=>{
        assert.equal(videoFileId,22);
        const token=randomUUID();if(!registry.acquire(owner,token,11))throw Error('RecordingFileReferenceBusy');refs++;
        return async()=>{registry.release(owner,token);refs--;};
    }};
    const app=express();
    app.get('/fragment/:session/:segment',async(req,res)=>{
        try{await serveContinuationFile(req,res,Number(req.params.session),Number(req.params.segment),req.query.download==='true',deps);}
        catch(err){responseContinuationReadError(res,err.message);}
    });
    const server=app.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});});
    return {url:'http://127.0.0.1:'+server.address().port+'/fragment',root,file,folder,body,row,session,recorded,config,registry,deps,refs:()=>refs};
}
const wait=async predicate=>{for(let i=0;i<200;i++){if(predicate())return;await new Promise(r=>setTimeout(r,5));}assert.fail('timeout');};
const opts={skip:process.platform==='win32'};
test('verified fragment: actual HTTP Range, HEAD, full download, 416 and descriptor reference lifecycle',opts,async t=>{
    const h=await fixture(t),url=h.url+'/44/2';
    const unlock=h.registry.tryExclusive();assert.equal((await fetch(url)).status,409);unlock();
    const first=await fetch(url,{headers:{Range:'bytes=188-375'}});
    assert.equal(first.status,206);
    assert.equal(first.headers.get('content-range'),'bytes 188-375/'+h.body.length);
    assert.equal(first.headers.get('cache-control'),'no-store');
    assert.deepEqual(Buffer.from(await first.arrayBuffer()),h.body.subarray(188,376));await wait(()=>h.refs()===0);
    const head=await fetch(url,{method:'HEAD'});
    assert.equal(head.status,200);assert.equal(head.headers.get('content-length'),String(h.body.length));await wait(()=>h.refs()===0);
    const invalid=await fetch(url,{headers:{Range:'bytes=999999999-'}});
    assert.equal(invalid.status,416);assert.equal(invalid.headers.get('content-range'),'bytes */'+h.body.length);await wait(()=>h.refs()===0);
    const download=await fetch(url+'?download=true');
    assert.match(download.headers.get('content-disposition'),/recording-11-segment-2.ts/);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()),h.body);await wait(()=>h.refs()===0);
    assert.deepEqual(await fs.readFile(h.file),h.body);
});
test('unconfirmed, wrong ownership, replaced file, absent mount and disabled config fail closed',opts,async t=>{
    const h=await fixture(t),url=h.url+'/44/2';
    assert.equal((await fetch(h.url+'/99/2')).status,404);
    assert.equal((await fetch(h.url+'/44/3')).status,404);
    assert.equal((await fetch(h.url+'/44/0')).status,400);
    assert.equal((await fetch(h.url+'/44/1')).status,409);
    h.config.recording.storageContinuationReadEnabled=false;
    assert.equal((await fetch(url)).status,409);h.config.recording.storageContinuationReadEnabled=true;
    h.row.state='opened';assert.equal((await fetch(url)).status,409);h.row.state='closed';
    h.session.state='RECORDING';assert.equal((await fetch(url)).status,409);h.session.state='FINISHED';
    h.recorded.videoFiles[0].recordedId=999;assert.equal((await fetch(url)).status,409);h.recorded.videoFiles[0].recordedId=11;
    await fs.unlink(path.join(h.root,'.mounted'));assert.equal((await fetch(url)).status,409);
    await fs.writeFile(path.join(h.root,'.mounted'),'marker');
    await fs.rename(h.file,h.file+'.original');await fs.writeFile(h.file,h.body);
    assert.equal((await fetch(url)).status,409);
    assert.deepEqual(await fs.readFile(h.file+'.original'),h.body);await wait(()=>h.refs()===0);
});
test('HTTP disconnect during DB lookup or active fragment read releases only after operation ends',opts,async t=>{
    const h=await fixture(t),url=h.url+'/44/2';
    let proceed,calls=0;const find=h.deps.sessions.findById;
    h.deps.sessions.findById=async id=>{if(++calls===2)await new Promise(r=>proceed=r);return find(id);};
    const req=http.get(url);req.on('error',()=>{});
    await wait(()=>h.refs()===1&&typeof proceed==='function');assert.equal(h.registry.tryExclusive(11),null);
    const unrelated=h.registry.tryExclusive(12);assert.ok(unrelated);unrelated();
    const closed=new Promise(resolve=>req.once('close',resolve));req.destroy();await closed;assert.equal(h.refs(),1);proceed();await wait(()=>h.refs()===0);
    h.deps.sessions.findById=find;
    await new Promise((resolve,reject)=>{
        const r=http.get(url,res=>{
            res.on('error',()=>{});
            res.once('data',()=>{assert.equal(h.registry.tryExclusive(),null);res.destroy();r.destroy();resolve();});
        });r.on('error',reject);
    });
    await wait(()=>h.refs()===0);
});

test('simultaneous Range requests share inspection, but each opens its own verified descriptor',opts,async t=>{
    const h=await fixture(t),url=h.url+'/44/2';
    const results=await Promise.all(Array.from({length:8},async(_,i)=>{
        const start=i*188, end=start+187;
        const response=await fetch(url,{headers:{Range:`bytes=${start}-${end}`}});
        assert.equal(response.status,206);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()),h.body.subarray(start,end+1));
        return response.headers.get('content-range');
    }));
    assert.equal(new Set(results).size,8);
    await wait(()=>h.refs()===0);
});
test('timeout returns 503, keeps the owner ref until in-flight DB operation actually settles',opts,async t=>{
    const h=await fixture(t);
    h.deps.prepareTimeoutMs=100;
    let proceed,calls=0;
    const find=h.deps.sessions.findById;
    h.deps.sessions.findById=async id=>{if(++calls===2)await new Promise(r=>proceed=r);return find(id);};
    const response=await fetch(h.url+'/44/2');
    assert.equal(response.status,503);
    assert.equal((await response.json()).message,'ContinuationReadBusy');
    assert.equal(h.refs(),1);
    assert.equal(h.registry.tryExclusive(11),null);
    const other=h.registry.tryExclusive(12);assert.ok(other);other();
    proceed();await wait(()=>h.refs()===0);
    assert.deepEqual(await fs.readFile(h.file),h.body);
});
test('changed DB plan after owner reference acquisition is never used as a filesystem path',opts,async t=>{
    const h=await fixture(t),original=h.row.planJson;
    const acquire=h.deps.acquire;
    h.deps.acquire=async id=>{
        const release=await acquire(id);
        h.row.planJson=JSON.stringify({...JSON.parse(original),folder:'../outside'});
        return release;
    };
    assert.equal((await fetch(h.url+'/44/2')).status,409);
    await wait(()=>h.refs()===0);
    assert.deepEqual(await fs.readFile(h.file),h.body);
});

test('primary partial TS reads only with persisted primary identity, valid mount and exact DB size',opts,async t=>{
    const h=await fixture(t),url=h.url+'/44/1';
    // The original is on the current filesystem; the backup device in the first
    // plan is simulated as detached. Primary reads must not access that backup.
    const alternate=process.env.TEST_CONTINUATION_SECOND_ROOT;
    const mainRoot=alternate?await fs.realpath(await fs.mkdtemp(path.join(alternate,'epg-primary-read-'))):h.root;
    if(alternate)t.after(()=>fs.rm(mainRoot,{recursive:true,force:true}));
    await fs.writeFile(path.join(mainRoot,'.mounted'),'marker');
    const primary=path.join(mainRoot,'primary.ts'),body=Buffer.alloc(188*100,0x27);
    await fs.writeFile(primary,body);
    const stat=await fs.stat(primary);
    const firstPlan=JSON.parse(h.row.planJson);
    if(alternate)assert.notEqual(stat.dev,firstPlan.rootDevice);
    const plan={...firstPlan,primaryDevice:stat.dev,primaryInode:stat.ino,rootDevice:alternate?firstPlan.rootDevice:stat.dev+1};
    h.row.planJson=JSON.stringify(plan);
    Object.assign(h.recorded.videoFiles[0],{parentDirectoryName:'main',filePath:'primary.ts',size:body.length});
    h.config.recorded.push({name:'main',path:mainRoot,mountMarker:'.mounted'});
    h.row.state='opened';
    const response=await fetch(url,{headers:{Range:'bytes=188-375'}});
    assert.equal(response.status,206);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),body.subarray(188,376));
    await wait(()=>h.refs()===0);
    if(alternate){
        h.row.state='closed';
        const continuation=await fetch(h.url+'/44/2',{headers:{Range:'bytes=0-187'}});
        assert.equal(continuation.status,206);
        assert.deepEqual(Buffer.from(await continuation.arrayBuffer()),h.body.subarray(0,188));
        await wait(()=>h.refs()===0);
    }
    const video=h.recorded.videoFiles[0];
    video.size=body.length+188;assert.equal((await fetch(url)).status,409);video.size=body.length;
    video.filePath='../outside.ts';assert.equal((await fetch(url)).status,409);video.filePath='primary.ts';
    h.config.recorded[1].mountMarker=undefined;assert.equal((await fetch(url)).status,409);
    h.config.recorded[1].mountMarker='.mounted';
    await fs.rename(primary,primary+'.old');
    await fs.writeFile(primary,body);
    assert.equal((await fetch(url)).status,409);
    await wait(()=>h.refs()===0);
    assert.deepEqual(await fs.readFile(primary+'.old'),body);
});
