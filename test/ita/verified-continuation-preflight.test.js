'use strict';
require('reflect-metadata');
const assert=require('node:assert/strict'), test=require('node:test'), cp=require('node:child_process');
const {Readable}=require('node:stream'),{pipeline}=require('node:stream/promises');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{randomUUID}=require('node:crypto');
const Store=require('../../dist/model/service/stream/util/HLSMemoryStoreModel').default;
const Preflight=require('../../dist/model/service/stream/llhls/VerifiedContinuationPreflight').default;
const {RecordingFileReferences}=require('../../dist/model/operator/storage/RecordingFileReferences');
const {continuationFileName}=require('../../dist/model/operator/recording/RecordingContinuationPlan');
const noop=()=>{},log={info:noop,warn:noop,error:noop,debug:noop},logger={getLogger:()=>({system:log,stream:log})};
async function fixture(t, seconds=2, tagged=null, seekFixture=null){
    const probe=cp.spawnSync('ffmpeg',['-encoders'],{encoding:'utf8'});
    if(probe.error||!probe.stdout.includes('libx264')){t.skip('ffmpeg/libx264 absent');return null;}
    const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'epg-verified-sequence-')));
    const registry=new RecordingFileReferences(),owner={};
    t.after(async()=>{registry.releaseOwner(owner);await fs.rm(root,{recursive:true,force:true});});
    await fs.writeFile(path.join(root,'.mounted'),'marker');const stat=await fs.stat(root);
    const rows=[],files=[];
    for(const [i,color] of ['red','blue'].entries()){
        const plan={version:1,recordedId:11,videoFileId:22,reserveId:33,sessionId:44,segmentNo:i+2,destinationName:'backup',
            root,rootDevice:stat.dev,rootInode:stat.ino,marker:'.mounted',folder:'.epgstation-continuation-11-'+randomUUID(),createdAt:Date.now()};
        const folder=path.join(root,plan.folder);await fs.mkdir(folder);
        const file=path.join(folder,continuationFileName(plan));files.push(file);
        let gen;
        if(seekFixture){
            const n=seekFixture==='unaligned'?184320+1152:184320,input=Buffer.alloc(n*2);let rng=0x3d516fa2+i,lp=0;
            for(let j=0;j<n;j++){rng^=rng<<13;rng^=rng>>>17;rng^=rng<<5;lp=0.5*lp+0.5*((rng>>>0)/2**32*2-1);input.writeInt16LE(Math.round(lp*20000),j*2);}
            const graph="nullsrc=s=160x96:r=25:d=3.84,geq=lum='if(bitand(N+"+(50*i)+",pow(2,trunc(X/20))),210,32)':cb=128:cr=128";
            gen=cp.spawnSync('ffmpeg',['-nostdin','-v','error','-f','s16le','-ar','48000','-ac','1','-i','pipe:0','-f','lavfi','-i',graph,
                '-map','1:v','-map','0:a','-threads','1','-c:v','mpeg2video','-g','9','-bf','2','-c:a','mp2','-b:a','192k','-af','asetpts=PTS+481','-f','mpegts',file],{input,timeout:10000});
        }else gen=cp.spawnSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i',tagged?"nullsrc=s=160x96:r=25:d="+seconds+",geq=lum='if(bitand(N+"+(i*50)+",pow(2,trunc(X/20))),210,32)':cb=128:cr=128":'color='+color+':s=160x96:r=25:d='+seconds,
            '-f','lavfi','-i','sine=frequency=440:duration='+seconds,'-c:v','mpeg2video','-g','25','-bf',tagged?'2':'0','-c:a','mp2','-shortest','-f','mpegts',file],
            {encoding:'utf8',timeout:30000});
        assert.equal(gen.status,0,gen.stderr);if(tagged)await tagged(file,i);const info=await fs.stat(file);assert.equal(info.size%188,0);
        await fs.writeFile(path.join(folder,'manifest.json'),JSON.stringify({version:1,recordedId:11,sessionId:44,videoFileId:22,reserveId:33,
            destinationName:'backup',destinationDevice:String(stat.dev),segment:continuationFileName(plan)}));
        await fs.writeFile(path.join(folder,'finished.json'),JSON.stringify({version:1,observedFileSize:info.size,bytesAccepted:info.size}));
        rows.push({recordedId:11,sessionId:44,segmentNo:i+2,state:'closed',planJson:JSON.stringify(plan),
            identityJson:JSON.stringify({device:info.dev,inode:info.ino}),observedSize:info.size});
    }
    const session={id:44,recordedId:11,reserveId:33,state:'FINISHED',endReason:'storage-segmented'};
    const recorded={id:11,isRecording:false,endReason:'storage-segmented',videoFiles:[{id:22,recordedId:11,type:'ts',isExternalFile:false}]};
    const config={recorded:[{name:'backup',path:root,mountMarker:'.mounted'}],recording:{storageContinuationReadEnabled:true}};
    let count=0, refs=0;const lifecycle=[];
    const deps={config:()=>config,sessions:{findById:async id=>id===44?session:null},records:{findId:async id=>id===11?recorded:null,
        findRecordingContinuations:async(id,sid)=>id===11&&sid===44?rows:[]},acquire:async videoId=>{
        assert.equal(videoId,22);const token=randomUUID();if(!registry.acquire(owner,token,11))throw Error('RecordingFileReferenceBusy');
        const n=++count;refs++;lifecycle.push('acquire'+n+':'+refs);
        return async()=>{assert.equal(registry.tryExclusive(11),null);registry.release(owner,token);refs--;lifecycle.push('release'+n+':'+refs);};
    }};
    return {rows,files,session,config,registry,deps,lifecycle,refs:()=>refs};
}
function encoderFixture(h,afterClose=()=>{}){
    return (input,metadata)=>{
        assert.equal(metadata.videoFileId,22);assert.equal(metadata.recordedId,11);assert.equal(h.refs(),2);
        assert.equal(h.registry.tryExclusive(11),null);h.lifecycle.push('child open');
        const child=cp.spawn('ffmpeg',['-nostdin','-v','error','-f','mpegts','-i','pipe:0','-c:v','libx264','-pix_fmt','yuv420p',
            '-g','25','-bf','0','-sc_threshold','0','-c:a','aac','-movflags','+frag_keyframe+empty_moov+default_base_moof',
            '-f','mp4','pipe:1'],{stdio:['pipe','pipe','pipe']});
        let errors='';child.stderr.on('data',c=>errors+=c);
        const close=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>{
            assert.equal(h.refs(),2);assert.equal(h.registry.tryExclusive(11),null);h.lifecycle.push('child close');afterClose();
            code===0?resolve():reject(Error(errors));
        });});
        const feed=pipeline(input,child.stdin);
        return {output:child.stdout,finished:Promise.all([close,feed]).then(()=>undefined),
            stop:async()=>{input.destroy();child.kill();await Promise.allSettled([close,feed]);}};
    };
}
const opts={skip:process.platform==='win32'};
test('verified TS FD + actual FFmpeg children retain outer reference across fragments and release only after clean close',opts,async t=>{
    const h=await fixture(t);if(!h)return;
    const store=new Store(logger);
    const result=await new Preflight(store,h.deps).run(101,44,[2,3],encoderFixture(h));
    assert.equal(result.outcome,'committed',JSON.stringify(result));assert.equal(result.fragments,2);assert.equal(result.segments,4);
    assert.equal(h.refs(),0);assert.equal(result.sourceCleanupConfirmed,true);
    assert.deepEqual(h.lifecycle,['acquire1:1','acquire2:2','child open','child close','release2:1','acquire3:2','child open','child close','release3:1','release1:0']);
    assert.ok(store.getPlaylist(101).includes('#EXT-X-ENDLIST'));const release=h.registry.tryExclusive(11);assert.ok(release);release();
});
test('changed continuation snapshot after first child close refuses sequence, safely closes known resources',opts,async t=>{
    const h=await fixture(t);if(!h)return;const store=new Store(logger);
    let calls=0;
    const result=await new Preflight(store,h.deps).run(102,44,[2,3],encoderFixture(h,()=>{if(++calls===1)h.rows[1].state='opened';}));
    assert.equal(result.outcome,'fallback');assert.match(result.reason,/snapshot changed/);assert.equal(result.sourceCleanupConfirmed,true);
    assert.equal(h.refs(),0);assert.equal(store.has(102),false);assert.equal(calls,1);
});
test('unconfirmed encoder stop retains both outer and inner refs, no HLS store',opts,async t=>{
    const h=await fixture(t);if(!h)return;const store=new Store(logger);
    const captured=[];const open=fs.open.bind(fs);
    t.mock.method(fs,'open',async(...args)=>{const handle=await open(...args);if(args[0]===h.files[0])captured.push(handle);return handle;});
    const result=await new Preflight(store,h.deps).run(103,44,[2,3],()=>({output:Readable.from([]),
        finished:Promise.reject(Error('encoder failed')),stop:async()=>{throw Error('child still unconfirmed');}}));
    assert.equal(result.outcome,'fallback');assert.equal(result.sourceCleanupConfirmed,false);assert.equal(h.refs(),2);
    assert.equal(h.registry.tryExclusive(11),null);assert.equal(store.has(103),false);
    // Test-only explicit fd cleanup; production caller cannot assume this is safe.
    for(const handle of captured)await handle.close();
});
test('preflight owner selection blocks unrelated plan and no encoder touches unconfirmed source',opts,async t=>{
    const h=await fixture(t);if(!h)return;const store=new Store(logger);
    h.rows[1].planJson=JSON.stringify({...JSON.parse(h.rows[1].planJson),videoFileId:99});
    const result=await new Preflight(store,h.deps).run(104,44,[2,3],()=>assert.fail('encoder must not open'));
    assert.equal(result.outcome,'fallback');assert.equal(h.refs(),0);assert.equal(store.has(104),false);
});

test('late outer reference acquisition is released only after actual acquisition returns, no FS or encoder',opts,async t=>{
    const h=await fixture(t);if(!h)return;const store=new Store(logger);
    const acquire=h.deps.acquire;
    h.deps.acquire=async id=>{await new Promise(r=>setTimeout(r,80));return acquire(id);};
    const result=await new Preflight(store,h.deps,25).run(105,44,[2,3],()=>assert.fail('encoder must not open'));
    assert.equal(result.outcome,'fallback');assert.equal(result.sourceCleanupConfirmed,false);
    assert.ok(result.lateCleanup);assert.equal(await result.lateCleanup,true);
    assert.equal(h.refs(),0);assert.equal(store.has(105),false);assert.deepEqual(h.lifecycle,['acquire1:1','release1:0']);
});
test('late inner verifier closes descriptor/reference before outer late cleanup confirmation',opts,async t=>{
    const h=await fixture(t);if(!h)return;const store=new Store(logger);
    const original=h.deps.sessions.findById;let calls=0;
    // Outer selection=1; inner pre-acquire=2; post-acquire=3 (delayed).
    h.deps.sessions.findById=async id=>{if(++calls===3)await new Promise(r=>setTimeout(r,80));return original(id);};
    const result=await new Preflight(store,h.deps,25).run(106,44,[2,3],()=>assert.fail('encoder must not open'));
    assert.equal(result.outcome,'fallback');assert.equal(result.sourceCleanupConfirmed,false);
    assert.ok(result.lateCleanup);assert.equal(h.refs(),2);assert.equal(h.registry.tryExclusive(11),null);
    assert.equal(await result.lateCleanup,true);assert.equal(h.refs(),0);assert.equal(store.has(106),false);
    assert.deepEqual(h.lifecycle,['acquire1:1','acquire2:2','release2:1','release1:0']);
});

test('paced verified FD mode: confirmed source unchanged, two actual encoders, bounded start and ownership at every close',opts,async t=>{
    const h=await fixture(t,10);if(!h)return;const store=new Store(logger);
    const ctrl=new AbortController();t.after(()=>{ctrl.abort();store.delete(107);});
    const active=new Preflight(store,h.deps).runPaced(107,44,[2,3],encoderFixture(h),ctrl.signal);
    const sleep=ms=>new Promise(r=>setTimeout(r,ms)),deadline=Date.now()+8000;
    while(!(store.getPlaylist(107)||'').includes('stream107-7.m4s') && Date.now()<deadline)await sleep(5);
    assert.ok((store.getPlaylist(107)||'').includes('stream107-7.m4s'));assert.equal(h.lifecycle.filter(s=>s==='child open').length,1);
    assert.equal(h.registry.tryExclusive(11),null);
    let next=0;while(Date.now()<deadline){
        const list=store.getPlaylist(107)||'';
        for(const match of list.matchAll(/stream107-(\d+)\.m4s/g))if(+match[1]===next){assert.ok(store.getSegment(107,next));next++;}
        if(list.includes('#EXT-X-ENDLIST'))break;await sleep(5);
    }
    const r=await active;assert.equal(r.outcome,'committed',JSON.stringify(r));assert.equal(r.segments,next);assert.ok(next>=20);
    assert.equal(h.refs(),0);assert.equal(r.sourceCleanupConfirmed,true);
    assert.deepEqual(h.lifecycle,['acquire1:1','acquire2:2','child open','child close','release2:1','acquire3:2','child open','child close','release3:1','release1:0']);
});
test('paced verified FD mode: independent SQLite connection changes source evidence; no next child or clean playlist',opts,async t=>{
    const h=await fixture(t);if(!h)return;const store=new Store(logger);
    const {DatabaseSync}=require('node:sqlite'), file=path.join(path.dirname(h.files[0]),'private-evidence.sqlite');
    const a=new DatabaseSync(file), b=new DatabaseSync(file);
    t.after(()=>{b.close();a.close();});
    a.exec('CREATE TABLE evidence (segment_no INTEGER PRIMARY KEY, payload TEXT NOT NULL)');
    const q=a.prepare('INSERT INTO evidence VALUES (?,?)');h.rows.forEach(r=>q.run(r.segmentNo,JSON.stringify(r)));
    h.deps.records.findRecordingContinuations=async(id,sid)=>id===11&&sid===44?
        a.prepare('SELECT payload FROM evidence ORDER BY segment_no').all().map(r=>JSON.parse(r.payload)):[];
    let calls=0;
    const r=await new Preflight(store,h.deps).runPaced(108,44,[2,3],encoderFixture(h,()=>{
        if(++calls===1)b.prepare('UPDATE evidence SET payload=? WHERE segment_no=3').run(JSON.stringify({...h.rows[1],state:'opened'}));
    }));
    assert.equal(r.outcome,'fallback');assert.match(r.reason,/snapshot changed/);assert.equal(r.sourceCleanupConfirmed,true);
    assert.equal(calls,1);assert.equal(h.refs(),0);assert.equal(store.has(108),false);
});
test('disabled paced source and unrelated occupied stream never open an encoder',opts,async t=>{
    const h=await fixture(t);if(!h)return;const s=new Store(logger),pre=new Preflight(s,h.deps);
    h.config.recording.storageContinuationReadEnabled=false;
    assert.equal((await pre.runPaced(109,44,[2,3],()=>assert.fail())).outcome,'fallback');assert.deepEqual(h.lifecycle,[]);
    h.config.recording.storageContinuationReadEnabled=true;s.create(109,'live');s.setInit(109,Buffer.from('untouched'));
    const r=await pre.runPaced(109,44,[2,3],()=>assert.fail());assert.equal(r.outcome,'fallback');assert.equal(h.refs(),0);
    assert.equal(s.getInitSegment(109).toString(),'untouched');assert.equal(h.lifecycle.filter(v=>v==='child open').length,0);
});
test('ambiguous final outer release closes only its own paced window, never the replacement entry',opts,async t=>{
    const h=await fixture(t);if(!h)return;const s=new Store(logger),original=h.deps.acquire;let n=0;
    h.deps.acquire=async id=>{const release=await original(id);if(++n!==1)return release;
        return async()=>{s.create(110,'live');s.setInit(110,Buffer.from('replacement'));
            await release();throw Error('unconfirmed release ack');};};
    const r=await new Preflight(s,h.deps).runPaced(110,44,[2,3],encoderFixture(h));
    assert.equal(r.outcome,'fallback');assert.equal(r.sourceCleanupConfirmed,false);assert.equal(await r.lateCleanup,false);
    assert.equal(s.getInitSegment(110).toString(),'replacement');
});

async function previewHTTP(t,{seconds=10,startMs=5000,leaseMs=1500,prepare,tagged,seekEvidence=false,seekFixture=null,readback=false,intercept}={}){
    const h=await fixture(t,seconds,tagged,seekFixture);if(!h)return null;
    const express=require('express'),app=express(),{DatabaseSync}=require('node:sqlite');
    const Scope=require('../../dist/model/service/playback/ContinuationPreviewHttp').default;
    const Service=require('../../dist/model/service/ServiceServer').default,Auth=require('../../dist/model/auth/AuthModel').default;
    const Manager=require('../../dist/model/service/stream/manager/StreamManageModel').default;
    const Execution=require('../../dist/model/ExecutionManagementModel').default;
    const {createSessionToken}=require('../../dist/model/auth/SessionToken');
    h.session.channelId=100001;h.config.ffmpeg='ffmpeg';h.config.auth={enabled:true,allowAnonymous:true};
    Object.assign(h.config.recording,{storageContinuationPreviewEnabled:true,storageContinuationPreviewRouting:'single-service'});
    const db=new DatabaseSync(':memory:');t.after(()=>db.close());
    db.exec('CREATE TABLE recordings (id INTEGER PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE segments (n INTEGER PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE users (id INTEGER PRIMARY KEY, tokenVersion INTEGER, role TEXT);');
    db.prepare('INSERT INTO recordings VALUES (?,?)').run(44,JSON.stringify(h.session));
    for(const row of h.rows)db.prepare('INSERT INTO segments VALUES (?,?)').run(row.segmentNo,JSON.stringify(row));
    for(const id of [1,2])db.prepare('INSERT INTO users VALUES (?,1,?)').run(id,'user');
    h.deps.sessions.findById=async id=>{const r=db.prepare('SELECT value FROM recordings WHERE id=?').get(id);return r?JSON.parse(r.value):null;};
    h.deps.records.findRecordingContinuations=async(id,sid)=>id===11&&sid===44?db.prepare('SELECT value FROM segments ORDER BY n').all().map(r=>JSON.parse(r.value)):[];
    const key=randomUUID(),auth=new Auth({getConfig:()=>h.config},{findById:async id=>db.prepare('SELECT * FROM users WHERE id=?').get(id)??null},
        {getSigningKey:purpose=>key+purpose});
    const token=(id,ttl=30000)=>createSessionToken({uid:id,name:'synthetic',role:'user',exp:Date.now()+ttl,ver:1},key+'session');
    const one=token(1),two=token(2),legacy=new Store(logger),svc=Object.assign(Object.create(Service.prototype),{hlsMemoryStore:legacy,log:{system:log}});
    const manager=new Manager(logger,new Execution(logger),{notifyClient(){}},{});
    const Pool=require('../../dist/model/service/encode/EncodeProcessManageModel').default;
    const pool=new Pool({getLogger:()=>({encode:log})},{getConfig:()=>({encodeProcessNum:1})});pool.setMaxProcessNum(1);
    if(prepare)prepare({h,manager,auth,pool});
    const prefix='/sub/api/recording-preview';
    if(intercept)intercept(app);
    const scope=new Scope(prefix,auth,h.deps,logger,manager,pool,(req,res,store)=>svc.serveInMemoryHLSFile(req,res,()=>res.status(404).end(),store),startMs,leaseMs,seekEvidence,readback?()=>base:undefined);scope.mount(app);
    app.get('/sub/streamfiles/:filename',(req,res)=>svc.serveInMemoryHLSFile(req,res,()=>res.status(404).end()));
    const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});t.after(async()=>{
        await manager.stopAll(true);server.closeAllConnections();await new Promise(r=>server.close(r));
    });
    const base='http://127.0.0.1:'+server.address().port;
    const request=(method,path,session=one,extra={})=>fetch(base+prefix+path,{method,headers:{...(session?{Cookie:'epgstation_session='+session}:{}),
        'X-EPG-Preview':'1',...extra}});
    return {h,app,db,auth,one,two,token,legacy,manager,pool,base,prefix,request,scope};
}
test('authenticated HTTP AV preview opens pinned TS through real manager and FFmpeg; legacy namespace and private ownership stay distinct',opts,async t=>{
    const x=await previewHTTP(t);if(!x)return;const {h,request,manager,one,two}=x;
    const start=()=>request('POST','/start/44');
    h.config.recording.storageContinuationPreviewEnabled=false;assert.equal((await start()).status,404);
    h.config.recording.storageContinuationPreviewEnabled=true;delete h.config.recording.storageContinuationPreviewRouting;
    assert.equal((await start()).status,404);h.config.recording.storageContinuationPreviewRouting='single-service';
    h.config.auth.enabled=false;assert.equal((await start()).status,404);h.config.auth.enabled=true;
    assert.equal((await request('POST','/start/44',null)).status,401);assert.equal(h.refs(),0);
    const prior=x.pool.reserveExternalSlot();assert.ok(prior);assert.equal((await start()).status,429);assert.equal(h.refs(),0);prior();
    const started=await start();assert.equal(started.status,201);
    assert.equal(x.pool.reserveExternalSlot(),null);await assert.rejects(x.pool.create({}),/EncodeProcessManageModelCreateError/);
    const out=await started.json(),id=out.id;assert.equal(out.firstSegment,2);assert.equal(out.seekOutsideWindow,false);assert.equal(out.captions,false);
    assert.equal((await start()).status,429);const infos=manager.getStreamInfos(true);assert.equal(infos.length,1);
    assert.deepEqual(manager.getStreamInfos(),[]);assert.throws(()=>manager.getStreamInfo(infos[0].streamId));
    assert.throws(()=>manager.keep(infos[0].streamId));await assert.rejects(manager.stop(infos[0].streamId));
    let ordinaryStops=0;
    const ordinary={start:async()=>{},stop:async()=>{ordinaryStops++;},keep(){},setExitStream(){},
        getInfo:()=>({type:'RecordedHLS',videoFileId:777,mode:0,isEnable:true})};
    const ordinaryId=await manager.start(ordinary);assert.deepEqual(manager.getStreamInfos().map(x=>x.streamId),[ordinaryId]);
    await manager.stopAll();assert.equal(ordinaryStops,1);assert.equal(manager.getStreamInfos(true).length,1);
    const list='/'+id+'/media/stream0.m3u8',seg='/'+id+'/media/stream0-0.m4s';
    assert.equal((await request('GET',list,two)).status,404);assert.equal((await request('PUT','/'+id+'/keep',two)).status,404);
    assert.equal((await request('DELETE','/'+id,two)).status,404);assert.equal((await request('GET',seg,null)).status,401);
    assert.equal((await request('GET',list,x.token(1,-500))).status,401);assert.equal((await request('GET',list,x.token(1,50000))).status,404);
    assert.equal((await fetch(x.base+'/sub/streamfiles/stream0.m3u8')).status,404);
    assert.equal((await request('POST','/start/44',two,{Origin:'https://unrelated.invalid'})).status,403);
    assert.equal((await request('GET',list+'?ss=120')).status,400);
    const seen=await request('GET',list);assert.equal(seen.status,200);assert.match(await seen.text(),/EXTM3U/);
    assert.match(seen.headers.get('cache-control'),/no-store/);assert.equal((await request('HEAD',seg)).status,200);
    assert.ok((await (await request('GET',seg)).arrayBuffer()).byteLength>200);
    assert.equal((await request('PUT','/'+id+'/keep',one)).status,204);
    assert.equal((await request('DELETE','/'+id,one)).status,204);
    assert.equal(h.refs(),0);assert.deepEqual(manager.getStreamInfos(true),[]);
    const again=await start();assert.equal(again.status,201);const replacement=(await again.json()).id;assert.notEqual(replacement,id);
    assert.equal((await request('GET',seg)).status,404);assert.equal((await request('DELETE','/'+id)).status,404);
    x.db.exec('UPDATE users SET tokenVersion=2 WHERE id=1');
    assert.equal((await request('GET','/'+replacement+'/media/stream0.m3u8')).status,401);
    assert.equal((await request('PUT','/'+replacement+'/keep')).status,401);
    x.db.exec('UPDATE users SET tokenVersion=1 WHERE id=1');
    assert.equal((await request('DELETE','/'+replacement)).status,204);
});
test('HTTP keep timeout closes confirmed children and release tokens; a late manager acquisition cannot start FFmpeg',opts,async t=>{
    const idle=await previewHTTP(t,{leaseMs:250});if(!idle)return;
    const r=await idle.request('POST','/start/44');assert.equal(r.status,201);const {id}=await r.json();
    const due=Date.now()+4000;while(idle.manager.getStreamInfos(true).length&&Date.now()<due)await new Promise(r=>setTimeout(r,15));
    assert.equal(idle.h.refs(),0);assert.equal((await idle.request('PUT','/'+id+'/keep')).status,404);
    let give,arrived=false;const blocked=await previewHTTP(t,{startMs:100,prepare:({manager})=>{
        const reg=manager.start.bind(manager);manager.start=async(...args)=>{arrived=true;await new Promise(r=>give=r);return reg(...args);};
    }});
    const waiting=await blocked.request('POST','/start/44');assert.equal(waiting.status,503);assert.equal(arrived,true);
    assert.equal(blocked.h.refs(),0);assert.equal((await blocked.request('POST','/start/44')).status,429);
    give();await new Promise(r=>setTimeout(r,60));assert.equal(blocked.h.refs(),0);assert.deepEqual(blocked.manager.getStreamInfos(true),[]);
});

if(process.env.EPG_TEST_SCOPED_PREVIEW_UI==='1')test('built recording-results GUI to authenticated preview and real frames',opts,async t=>{
    const x=await previewHTTP(t,{seconds:18,leaseMs:16000});if(!x)return;
    const pw=require('../e2e/node_modules/playwright'), express=require('express');const fixtureApi=(await import('../e2e/fixtures.mjs')).api;
    x.app.use('/sub',express.static(path.resolve(__dirname,'../../client/dist')));
    for(const name of (process.env.EPG_TEST_PREVIEW_BROWSER?[process.env.EPG_TEST_PREVIEW_BROWSER]:['chromium','webkit']))await t.test(name,async()=>{
        const browser=await pw[name].launch({headless:true,...(name==='chromium'?{args:['--autoplay-policy=no-user-gesture-required','--mute-audio']}: {})});
        try{
            const ctx=await browser.newContext();await ctx.addCookies([{name:'epgstation_session',value:x.one,url:x.base,httpOnly:true,sameSite:'Lax'}]);
            await ctx.routeWebSocket(/.*/,s=>s.close());const page=await ctx.newPage();const actual=[],errors=[];
            page.on('response',r=>{const p=new URL(r.url()).pathname;if(p.includes('/recording-preview/'))actual.push([r.request().method(),p.replace(/[0-9a-f-]{36}/g,'<id>'),r.status()]);});
            page.on('pageerror',e=>{if(!e.message.includes('ResizeObserver'))errors.push(e.message);});
            const now=Date.now(),summary={...x.h.session,name:'合成プレビュー試験',scheduledStartAt:now-60000,scheduledEndAt:now,
                actualStartAt:now-60000,actualEndAt:now,resultStatus:'partial',retryCount:0};
            await ctx.route('**/*',async route=>{
                const u=new URL(route.request().url());if(u.origin!==x.base)return route.abort();const p=u.pathname.replace(/^\/sub/,'');
                if(p.startsWith('/api/recording-preview/')||!p.startsWith('/api/'))return route.continue();
                let value=fixtureApi[route.request().method()+' '+p];
                if(p==='/api/auth')value={enabled:true,initialized:true,user:{id:1,name:'fixture',role:'user'},providers:[],allowAnonymous:true};
                else if(p==='/api/recording-results')value={items:[summary],total:1};
                else if(p==='/api/recording-results/44')value={session:summary,attempts:[],continuationReadEnabled:true,continuationPreviewEnabled:true,
                    continuation:{segmentNo:3,state:'closed',folder:'f3',destinationName:'fixture'},continuations:[
                        {segmentNo:2,state:'closed',folder:'f2',destinationName:'fixture'},{segmentNo:3,state:'closed',folder:'f3',destinationName:'fixture'}]};
                return route.fulfill({status:value===undefined?404:200,json:value??{}});
            });
            await page.goto(x.base+'/sub/#/recording-results');await page.getByText('合成プレビュー試験',{exact:true}).click();
            const section=page.getByRole('region',{name:'分割録画の連続プレビュー'});await section.waitFor({timeout:7000});
            const start=performance.now();await section.getByRole('button',{name:'連続プレビューを開始'}).click();
            const measured=await section.locator('video').evaluate(async v=>{
                const canvas=document.createElement('canvas');canvas.width=2;canvas.height=2;
                const ctx=canvas.getContext('2d'),end=performance.now()+7000;let rgb=[],sampled=0;
                while(performance.now()<end){
                    if(v.readyState>=2&&v.videoWidth>0){ctx.drawImage(v,0,0,2,2);rgb=[...ctx.getImageData(0,0,1,1).data];sampled++;
                        if(rgb[0]>180&&rgb[2]<55&&rgb[3]===255)break;}
                    await new Promise(r=>setTimeout(r,20));
                }
                return {rgb,sampled,videoWidth:v.videoWidth,time:v.currentTime,state:v.readyState,error:v.error?.code??null};
            });
            const firstFrame=Math.round(performance.now()-start);
            assert.ok(measured.rgb[0]>180&&measured.rgb[2]<55&&measured.rgb[3]===255,JSON.stringify({measured,actual}));
            await section.getByRole('button',{name:'一時停止'}).click();assert.equal(await section.locator('video').evaluate(v=>v.paused),true);
            await section.getByRole('button',{name:'音を出す'}).click();assert.equal(await section.locator('video').evaluate(v=>v.muted),false);
            // While paused the actual GUI keep succeeds. It must not rely on playlist/HEAD polls.
            await page.waitForResponse(r=>r.url().includes('/recording-preview/')&&r.url().endsWith('/keep')&&r.status()===204,{timeout:13000});
            await section.getByRole('button',{name:'再生',exact:true}).click();
            const stopAck=page.waitForResponse(r=>r.request().method()==='DELETE'&&r.url().includes('/recording-preview/'),{timeout:6000});
            await section.getByRole('button',{name:'プレビューを停止'}).click();assert.equal((await stopAck).status(),204);
            assert.equal(x.h.refs(),0);assert.deepEqual(x.manager.getStreamInfos(true),[]);assert.deepEqual(errors,[]);
            assert.equal(actual.filter(e=>e[0]==='POST').length,1);assert.ok(actual.some(e=>e[0]==='GET'&&e[1].endsWith('.m4s')&&e[2]===200));
            console.log(JSON.stringify({engine:name,clickToRedFrameMs:firstFrame,keep204:true,stop204:true,remainingRefs:x.h.refs()}));
        }finally{await browser.close();}
    });
});

test('private HTTP playlist decodes all 100 color frames, rejects different program and supports scoped service drain',opts,async t=>{
    const x=await previewHTTP(t,{seconds:2,leaseMs:8000});if(!x)return;
    const start=()=>x.request('POST','/start/44');let r=await start();assert.equal(r.status,201);
    const owner=(await r.json()).id,base='/'+owner+'/media/',due=Date.now()+3000;
    let list='';while(!list.includes('#EXT-X-ENDLIST')&&Date.now()<due){list=await (await x.request('GET',base+'stream0.m3u8')).text();await new Promise(r=>setTimeout(r,5));}
    assert.match(list,/#EXT-X-ENDLIST/);assert.match(list,/DISCONTINUITY/);
    const out=await fs.mkdtemp(path.join(os.tmpdir(),'epg-scoped-verified-'));t.after(()=>fs.rm(out,{recursive:true,force:true}));
    const names=[...new Set(list.match(/stream0-(?:[a-z\d-]+)\.(?:mp4|m4s)/g))];assert.equal(names.length,6);
    for(const file of names){const response=await x.request('GET',base+file);assert.equal(response.status,200);await fs.writeFile(path.join(out,file),Buffer.from(await response.arrayBuffer()));}
    await fs.writeFile(path.join(out,'seen.m3u8'),list);
    const decoded=cp.spawnSync('ffmpeg',['-nostdin','-v','error','-i',path.join(out,'seen.m3u8'),'-map','0:v','-vf','scale=2:2','-fps_mode','passthrough',
        '-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{timeout:10000});assert.equal(decoded.status,0,String(decoded.stderr));
    assert.equal(decoded.stdout.length,1200);
    for(let i=0;i<100;i++){const red=decoded.stdout[i*12],blue=decoded.stdout[i*12+2];assert.ok(i<50?red>180&&blue<55:blue>180&&red<55,'frame '+i);}
    assert.equal((await x.request('DELETE','/'+owner)).status,204);
    const mismatch={...x.h.session,channelId:100002};
    x.db.prepare('UPDATE recordings SET value=? WHERE id=44').run(JSON.stringify(mismatch));assert.equal((await start()).status,409);
    for(let i=0;i<40&&x.manager.getStreamInfos(true).length;i++)await new Promise(r=>setTimeout(r,10));
    assert.equal(x.h.refs(),0);assert.equal(x.manager.getStreamInfos(true).length,0);
    x.db.prepare('UPDATE recordings SET value=? WHERE id=44').run(JSON.stringify(x.h.session));r=await start();assert.equal(r.status,201);
    const final=(await r.json()).id;assert.equal(await x.scope.shutdown(2000),true);assert.equal(x.h.refs(),0);
    assert.equal((await x.request('GET','/'+final+'/media/stream0.m3u8')).status,404);assert.equal((await start()).status,404);
});
test('unconfirmed outer release keeps original capacity reserved; actual late acknowledgment retires it',opts,async t=>{
    let releaseOuter;const x=await previewHTTP(t,{seconds:12,leaseMs:15000,prepare:({h})=>{
        const real=h.deps.acquire;let first=true;h.deps.acquire=async id=>{const release=await real(id);
            if(!first)return release;first=false;return async()=>{await new Promise(r=>releaseOuter=r);await release();};};
    }});if(!x)return;
    const r=await x.request('POST','/start/44');assert.equal(r.status,201);const id=(await r.json()).id;
    const stop=await x.request('DELETE','/'+id);assert.equal(stop.status,503);assert.equal(x.h.refs(),1);
    assert.equal(x.pool.reserveExternalSlot(),null);assert.equal((await x.request('POST','/start/44')).status,429);
    releaseOuter();const due=Date.now()+2000;while(x.manager.getStreamInfos(true).length&&Date.now()<due)await new Promise(r=>setTimeout(r,15));
    assert.equal(x.h.refs(),0);assert.deepEqual(x.manager.getStreamInfos(true),[]);const slot=x.pool.reserveExternalSlot();assert.ok(slot);slot();
});

test('client disconnect during second login verification drains only the unclaimed preview before auth returns',opts,async t=>{
    let confirmArrival,allowAuth,checks=0;
    const arrived=new Promise(r=>confirmArrival=r),held=new Promise(r=>allowAuth=r);
    const x=await previewHTTP(t,{seconds:12,prepare:({auth})=>{
        const verify=auth.verifyFreshSession.bind(auth);
        auth.verifyFreshSession=async token=>{if(++checks===2){confirmArrival();await held;}return verify(token);};
    }});if(!x)return;
    const ctrl=new AbortController();
    const attempt=fetch(x.base+x.prefix+'/start/44',{method:'POST',headers:{Cookie:'epgstation_session='+x.one,'X-EPG-Preview':'1'},signal:ctrl.signal});
    try{
        await arrived;assert.equal(x.manager.getStreamInfos(true).length,1);assert.equal(x.pool.reserveExternalSlot(),null);
        ctrl.abort();await assert.rejects(attempt);
        const due=Date.now()+2500;while(x.manager.getStreamInfos(true).length&&Date.now()<due)await new Promise(r=>setTimeout(r,10));
        assert.equal(x.manager.getStreamInfos(true).length,0);assert.equal(x.h.refs(),0);
        const free=x.pool.reserveExternalSlot();assert.ok(free);free();
    }finally{allowAuth();}
});

test('R53: selected ARIB cue and broadcast clock across split recordings independently measured against actual authenticated HLS presentation frames',opts,async t=>{
    const {START,annotateRealTS,captionPacketBytes}=require('../fixtures/r53-broadcast-ts.cjs');
    const {collectBroadcastEvidence}=require('../../dist/model/service/playback/ContinuationBroadcastEvidence');
    const {projectCaptionEvidence,compareBroadcastInstants,MeasuredPresentationRun}=require('../../dist/model/service/playback/ContinuationCaptionProjection');
    function pts(file){
        const r=cp.spawnSync('ffprobe',['-v','error','-select_streams','v:0','-show_frames','-show_entries','frame=pts_time','-of','json',file],{encoding:'utf8',timeout:10000});
        assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout).frames.map(f=>{assert.ok(f.pts_time!==undefined);return Math.round(Number(f.pts_time)*90000);});
    }
    function visual(file){
        const ts=pts(file),r=cp.spawnSync('ffmpeg',['-nostdin','-v','error','-i',file,'-map','0:v:0','-vf','scale=160:96','-fps_mode','passthrough','-pix_fmt','gray','-f','rawvideo','pipe:1'],{timeout:10000,maxBuffer:3000000});
        assert.equal(r.status,0,String(r.stderr));assert.equal(r.stdout.length,ts.length*160*96);
        return ts.map((pts90k,i)=>{let n=0;for(let bit=0;bit<8;bit++){
            const v=r.stdout[i*160*96+48*160+bit*20+10];assert.ok(v<50||v>190,'ambiguous visual marker');if(v>190)n+=2**bit;
        }return {id:String(n),pts90k};});
    }
    const records=[],source=[];
    const x=await previewHTTP(t,{seconds:2,leaseMs:15000,tagged:async(file,i)=>{
        const probe=cp.spawnSync('ffprobe',['-v','error','-select_streams','v:0','-show_packets','-show_entries','packet=pts,dts','-of','json',file],{encoding:'utf8',timeout:10000});
        assert.equal(probe.status,0,probe.stderr);assert.ok(JSON.parse(probe.stdout).packets.some(p=>Number.isFinite(p.pts)&&Number.isFinite(p.dts)&&p.pts!==p.dts),'fixture must contain reordered video packets');
        const cue=pts(file)[12],letter=i?'後':'前',bytes=annotateRealTS(await fs.readFile(file),{base:START+i*10000,letter,cuePts:cue});
        await fs.writeFile(file,bytes); // before stat, journal, completion markers or verified opens
        const e=collectBroadcastEvidence(bytes,1,i+1,11);assert.equal(e.clockCoverage,'bounded');assert.equal(e.cues.length,1);
        assert.deepEqual(e.cues[0].bytes,captionPacketBytes(letter));assert.equal(e.cues[0].pts33,cue);
        records.push(e);source.push(visual(file));
    }});if(!x)return;
    const r=await x.request('POST','/start/44');assert.equal(r.status,201);const owner=(await r.json()).id,base='/'+owner+'/media/';
    const due=Date.now()+8000;let list='';
    while(!list.includes('#EXT-X-ENDLIST')&&Date.now()<due){list=await(await x.request('GET',base+'stream0.m3u8')).text();await new Promise(r=>setTimeout(r,10));}
    assert.match(list,/#EXT-X-ENDLIST/);assert.match(list,/#EXT-X-DISCONTINUITY/);
    assert.doesNotMatch(list,/SUBTITLES|PROGRAM-DATE-TIME/); // R53 is evidence, not a new public media route.
    const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'epg-tagged-hls-'));t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
    const fingerprint=require('node:crypto').createHash('sha256').update(list);
    for(const name of new Set(list.match(/stream0-(?:[a-z\d-]+)\.(?:mp4|m4s)/g))){
        const res=await x.request('GET',base+name);assert.equal(res.status,200);const bytes=Buffer.from(await res.arrayBuffer());fingerprint.update(name+':'+bytes.length+':').update(bytes);await fs.writeFile(path.join(tmp,name),bytes);
    }
    const file=path.join(tmp,'local.m3u8');await fs.writeFile(file,list);
    const output=visual(file);assert.deepEqual(output.map(f=>+f.id),Array.from({length:100},(_,i)=>i));
    const run=new MeasuredPresentationRun(11,1,fingerprint.digest('hex'),output);
    const projected=records.map((e,i)=>{
        assert.deepEqual(source[i].map(f=>+f.id),Array.from({length:50},(_,j)=>i*50+j));
        const cue=projectCaptionEvidence(e,{generation:i+1,serviceId:1,sourceSha256:e.sha256,source:source[i],run,firstFrame:i*50})[0];
        const actual=START+i*10000+e.cues[0].pts33/90;
        assert.ok(cue.broadcast && cue.broadcast.earliestMs<=actual && actual<cue.broadcast.latestMs,JSON.stringify(cue.broadcast));
        assert.equal(cue.media90k,output[i*50+12].pts90k);return cue;
    });
    const jump=compareBroadcastInstants(projected[0],projected[1]);assert.equal(jump.state,'gap');
    const expected=10000-(output[62].pts90k-output[12].pts90k)/90;
    assert.ok(jump.deltaMs.earliestMs<=expected && expected<=jump.deltaMs.latestMs);
    assert.equal((await x.request('DELETE','/'+owner)).status,204);assert.equal(x.h.refs(),0);
    if(process.env.EPG_TEST_R53_CAPTION_SVG==='1'){
        const pw=require('../e2e/node_modules/playwright');
        for(const engine of ['chromium','webkit']){
            const browser=await pw[engine].launch({headless:true});
            try{
                const page=await browser.newPage();await page.route('**/*',r=>r.abort());
                await page.setContent('<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540"></svg>');
                await page.addScriptTag({path:require.resolve('aribb24.js')});
                for(const [idx,c] of projected.entries()){
                    const actual=await page.evaluate(({bytes,seconds})=>{
                        const svg=document.querySelector('svg'),info=new window.aribb24js.SVGProvider(Uint8Array.from(bytes),seconds).render({svg});
                        return {text:info.textContent,glyph:svg.querySelector('text')?.textContent,at:info.startTime};
                    },{bytes:[...c.cue.bytes],seconds:c.media90k/90000});
                    const want=idx?'後':'前';assert.deepEqual(actual,{text:want,glyph:want,at:c.media90k/90000});
                }
                console.log(JSON.stringify({R53:'separate offline SVG glyphs',engine,glyphs:['前','後']}));
            }finally{await browser.close();}
        }
    }
    console.log(JSON.stringify({R53:'decoded-source-to-HTTP-output',matched:output.length,cueFrames:[12,62],mediaSeconds:projected.map(c=>c.media90k/90000),
        utcWidthMs:projected.map(c=>c.broadcast.latestMs-c.broadcast.earliestMs),jump,expectedGapMs:expected,remainingRefs:x.h.refs()}));
});
function bindSeekTrial(x,controller=new AbortController()){
    // Fixture-only bridge. The service router never registers this endpoint.
    x.app.get('/r54-local-trial/:id/:segment/:ticks',async(req,res)=>{
        try {const p=await x.scope.rehearseSeek(req,req.params.id,Number(req.params.segment),Number(req.params.ticks),controller.signal);res.status(200).json(p);}
        catch(e){res.status(409).send(String(e.message));}
    });
    return async(id,n,ticks,token=x.one)=>fetch(x.base+'/r54-local-trial/'+id+'/'+n+'/'+ticks,{headers:token?{cookie:'epgstation_session='+token}:{}});
}
test('R54: same-FD selected program random-access trial matches sequential pixels and PCM to EOF without replacing the authorized old generation',opts,async t=>{
    const x=await previewHTTP(t,{seekEvidence:true,seconds:4,leaseMs:20000,tagged:async()=>{},prepare:({pool})=>pool.setMaxProcessNum(2)});if(!x)return;
    const trial=bindSeekTrial(x);const start=await x.request('POST','/start/44');assert.equal(start.status,201);
    const {id,seekOutsideWindow}=await start.json();assert.equal(seekOutsideWindow,false);
    await waitOldMedia(x,id);
    assert.equal((await x.request('POST','/'+id+'/seek')).status,404);assert.equal((await trial(id,3,230400,x.two)).status,409);
    assert.equal((await trial(id,3,230400,null)).status,409);
    const result=await trial(id,3,230400);const body=await result.text();assert.equal(result.status,200,body);const p=JSON.parse(body);
    assert.equal(p.generation,id);assert.equal(p.segmentNo,3);assert.equal(p.targetFrame,64);assert.equal(p.frames,100);
    assert.ok(p.restartByte>188*16 && p.restartPts90k<p.targetPts90k);assert.equal(p.verifiedVideoFrames,36);assert.ok(p.verifiedAudioBlocks>35);
    assert.ok(p.targetAudioPts90k<=p.targetPts90k && p.targetPts90k-p.targetAudioPts90k<2400);
    const oracle=cp.spawnSync('ffmpeg',['-nostdin','-v','error','-i',x.h.files[1],'-map','0:p:1:v:0','-vf','select=eq(n\\,64)','-frames:v','1','-pix_fmt','yuv420p','-f','rawvideo','pipe:1'],{timeout:5000});
    assert.equal(oracle.status,0,String(oracle.stderr));assert.equal(oracle.stdout.length,160*96*1.5);
    let tag=0;for(let i=0;i<8;i++)if(oracle.stdout[48*160+i*20+10]>150)tag|=(1<<i);
    assert.equal(tag,114);assert.equal(require('node:crypto').createHash('sha256').update(oracle.stdout).digest('hex'),p.targetVideoHash);
    assert.equal((await trial(id,3,90000*6)).status,409);assert.equal((await x.request('PUT','/'+id+'/keep')).status,204);
    assert.equal((await x.request('GET','/'+id+'/media/stream0.m3u8')).status,200);
    assert.equal((await x.request('DELETE','/'+id)).status,204);assert.equal(x.h.refs(),0);
    assert.equal((await trial(id,3,230400)).status,409);
    console.log(JSON.stringify({R54:'verified local FD trial',frame:p.targetFrame,sourceVisualTag:tag,sourceBytes:p.bytes,restartByte:p.restartByte,
        targetPts90k:p.targetPts90k,restartPts90k:p.restartPts90k,videoTail:p.verifiedVideoFrames,audioTail:p.verifiedAudioBlocks,oldKept:true,finalRefs:x.h.refs()}));
});
async function waitOldMedia(x,id) {
    const url='/'+id+'/media/stream0.m3u8',due=Date.now()+7000;
    while(Date.now()<due){const r=await x.request('GET',url);if(r.status===200){const list=await r.text();if(list.includes('#EXT-X-ENDLIST'))return;
            const media=list.split('\n').filter(l=>/^stream0-\d+\.m4s$/.test(l)).at(-1);
            if(media){const res=await x.request('GET','/'+id+'/media/'+media);await res.arrayBuffer();}}
        await new Promise(r=>setTimeout(r,20));}
    assert.fail('old private media not completely prepared');
}
function pauseTrialRead(t,file) {
    let notify,resume,once=true;const entered=new Promise(r=>notify=r),gate=new Promise(r=>resume=r);
    const open=fs.open.bind(fs);t.mock.method(fs,'open',async(...a)=>{
        const h=await open(...a);if(once&&a[0]===file){once=false;const read=h.read.bind(h);let first=true;
            t.mock.method(h,'read',async(...args)=>{if(first){first=false;notify();await gate;}return read(...args);});}
        return h;});
    t.after(()=>resume());
    return{entered:()=>Promise.race([entered,new Promise((_,j)=>{const timer=setTimeout(()=>j(Error('candidate never reached pinned FD')),4000);timer.unref();})]),resume};
}
test('R54: replacing the pathname with identical content after acquiring the pinned FD refuses candidate without degrading cached old media',opts,async t=>{
    const x=await previewHTTP(t,{seekEvidence:true,seconds:2,leaseMs:20000,tagged:async()=>{},prepare:({pool})=>pool.setMaxProcessNum(2)});if(!x)return;
    const trial=bindSeekTrial(x),id=(await(await x.request('POST','/start/44')).json()).id;await waitOldMedia(x,id);
    const f=x.h.files[1],hold=pauseTrialRead(t,f),pending=trial(id,3,115200);
    await hold.entered();const original=f+'.test-original';await fs.rename(f,original);await fs.copyFile(original,f);
    assert.notEqual((await fs.stat(f)).ino,(await fs.stat(original)).ino);hold.resume();
    const r=await pending;assert.equal(r.status,409);assert.match(await r.text(),/ContinuationReadUnconfirmed/);
    assert.equal((await x.request('PUT','/'+id+'/keep')).status,204);assert.equal((await x.request('GET','/'+id+'/media/stream0.m3u8')).status,200);
    assert.equal((await x.request('DELETE','/'+id)).status,204);assert.equal(x.h.refs(),0);
});
test('R54: late old-generation candidate never affects a replacement and never steals capacity while preview is at capacity',opts,async t=>{
    const x=await previewHTTP(t,{seekEvidence:true,seconds:2,leaseMs:20000,tagged:async()=>{}});if(!x)return;
    const trial=bindSeekTrial(x),id=(await(await x.request('POST','/start/44')).json()).id;await waitOldMedia(x,id);
    const full=await trial(id,3,115200);assert.equal(full.status,409);assert.match(await full.text(),/spare non-preemptive slot/);
    assert.equal((await x.request('PUT','/'+id+'/keep')).status,204);x.pool.setMaxProcessNum(2);
    const hold=pauseTrialRead(t,x.h.files[1]),pending=trial(id,3,115200);await hold.entered();
    assert.equal((await trial(id,3,115200)).status,409);
    assert.equal((await x.request('DELETE','/'+id)).status,204);
    const newStart=await x.request('POST','/start/44');assert.equal(newStart.status,201);const fresh=(await newStart.json()).id;assert.notEqual(fresh,id);
    hold.resume();assert.equal((await pending).status,409);
    assert.equal((await x.request('PUT','/'+id+'/keep')).status,404);assert.equal((await x.request('PUT','/'+fresh+'/keep')).status,204);
    assert.equal((await x.request('GET','/'+fresh+'/media/stream0.m3u8')).status,200);
    assert.equal((await x.request('DELETE','/'+fresh)).status,204);assert.equal(x.h.refs(),0);
});
test('R54: revoked login during a pending trial never receives proof, selected video packet loss refuses seek before decode',opts,async t=>{
    const x=await previewHTTP(t,{seekEvidence:true,seconds:2,leaseMs:20000,tagged:async()=>{},prepare:({pool})=>pool.setMaxProcessNum(2)});if(!x)return;
    const trial=bindSeekTrial(x),id=(await(await x.request('POST','/start/44')).json()).id;await waitOldMedia(x,id);
    const hold=pauseTrialRead(t,x.h.files[1]),pending=trial(id,3,115200);await hold.entered();
    x.db.prepare('UPDATE users SET tokenVersion=2 WHERE id=1').run();hold.resume();assert.equal((await pending).status,409);
    assert.equal((await x.request('GET','/'+id+'/media/stream0.m3u8')).status,401);
    assert.equal(await x.scope.shutdown(),true);assert.equal(x.h.refs(),0);
    const h=await fixture(t,2,async(file,i)=>{if(i!==1)return;const bytes=await fs.readFile(file);
        const offsets=Array.from({length:bytes.length/188},(_,n)=>n*188).filter(off=>(bytes.readUInt16BE(off+1)&8191)===256 && (bytes[off+3]&16));
        assert.ok(offsets.length>20);bytes[offsets[15]+3]^=1;await fs.writeFile(file,bytes);});
    h.session.channelId=100001;const signal=AbortSignal.timeout(8000),selected=await require('../../dist/model/service/playback/ContinuationPreviewStream').selectPreview(h.deps,44,signal);
    let release=0;await assert.rejects(require('../../dist/model/service/playback/ContinuationSeekEvidence').verifyPinnedSeekTrial(h.deps,selected,3,randomUUID(),115200,
        signal,()=>()=>{release++;},'0'.repeat(64)),/packet loss/);assert.equal(h.refs(),0);assert.equal(release,1);
});
test('R54: original-generation full digest rejects a same-inode same-length edit made before opening a candidate',opts,async t=>{
    const x=await previewHTTP(t,{seekEvidence:true,seconds:2,leaseMs:20000,tagged:async()=>{},prepare:({pool})=>pool.setMaxProcessNum(2)});if(!x)return;
    const trial=bindSeekTrial(x),id=(await(await x.request('POST','/start/44')).json()).id;await waitOldMedia(x,id);
    const path=x.h.files[1],before=await fs.stat(path),h=await fs.open(path,'r+');
    try{const b=Buffer.alloc(1);await h.read(b,0,1,160);b[0]^=1;await h.write(b,0,1,160);}finally{await h.close();}
    const after=await fs.stat(path);assert.equal(after.ino,before.ino);assert.equal(after.size,before.size);
    const r=await trial(id,3,115200);assert.equal(r.status,409);assert.match(await r.text(),/content differs from original playback/);
    assert.equal((await x.request('PUT','/'+id+'/keep')).status,204);assert.equal((await x.request('DELETE','/'+id)).status,204);assert.equal(x.h.refs(),0);
});
test('R54: service cannot declare a successful drain while detached trial still holds its FD; default build exposes no trial even through fixture bridge',opts,async t=>{
    const x=await previewHTTP(t,{seekEvidence:true,seconds:2,leaseMs:20000,tagged:async()=>{},prepare:({pool})=>pool.setMaxProcessNum(2)});if(!x)return;
    const trial=bindSeekTrial(x),id=(await(await x.request('POST','/start/44')).json()).id;await waitOldMedia(x,id);
    const hold=pauseTrialRead(t,x.h.files[1]),pending=trial(id,3,115200);await hold.entered();
    assert.equal(await x.scope.shutdown(50),false);assert.ok(x.h.refs()>0);hold.resume();
    assert.equal((await pending).status,409);assert.equal(await x.scope.shutdown(2000),true);assert.equal(x.h.refs(),0);
    const y=await previewHTTP(t,{seconds:2,leaseMs:12000,prepare:({pool})=>pool.setMaxProcessNum(2)});if(!y)return;
    const other=bindSeekTrial(y),old=(await(await y.request('POST','/start/44')).json()).id;await waitOldMedia(y,old);
    const r=await other(old,3,115200);assert.equal(r.status,409);assert.match(await r.text(),/SeekTrialUnavailable/);
    assert.equal((await y.request('POST','/'+old+'/seek')).status,404);assert.equal((await y.request('DELETE','/'+old)).status,204);
});
function handoff(x){
    // Fixture-only control bridge. The product router remains unchanged.
    x.app.post('/r55/prepare/:old/:n/:ticks',async(req,res)=>{const ctl=new AbortController();res.on('close',()=>ctl.abort());try{
        const proof=await x.scope.prepareSeek(req,req.params.old,Number(req.params.n),Number(req.params.ticks),ctl.signal);res.json(proof);
    }catch(e){res.status(409).send(e.message);}});
    x.app.post('/r55/commit/:old/:id',async(req,res)=>{try{res.json(await x.scope.commitSeek(req,req.params.old,req.params.id));}catch(e){res.status(409).send(e.message);}});
    return {prepare:(id,token=x.one,ticks=230400,n=3)=>fetch(x.base+'/r55/prepare/'+id+'/'+n+'/'+ticks,{method:'POST',headers:{cookie:'epgstation_session='+token}}),
        commit:(old,id,token=x.one)=>fetch(x.base+'/r55/commit/'+old+'/'+id,{method:'POST',headers:{cookie:'epgstation_session='+token}})};
}
test('R55: private HTTP candidate validates decoded first picture/audio and exact tail before owner-only idempotent generation handoff',opts,async t=>{
    const x=await previewHTTP(t,{seekEvidence:true,readback:true,seekFixture:'aligned',leaseMs:20000,prepare:({pool})=>pool.setMaxProcessNum(2)});if(!x)return;
    const h=handoff(x),id=(await(await x.request('POST','/start/44')).json()).id;await waitOldMedia(x,id);
    assert.equal((await h.prepare(id,x.two)).status,409);const r=await h.prepare(id);const body=await r.text();assert.equal(r.status,200,body);
    const {candidateId,metrics}=JSON.parse(body);assert.equal(metrics.frames,32);assert.equal(metrics.samples,61440);assert.deepEqual(metrics.peakLag,[0,0,0]);
    const url='/'+candidateId+'/media/stream0.m3u8';assert.equal((await x.request('GET',url)).status,404);
    assert.equal((await x.request('PUT','/'+id+'/keep')).status,204);assert.equal((await h.commit(id,candidateId,x.two)).status,409);
    assert.equal((await h.commit(id,candidateId)).status,200);assert.equal((await h.commit(id,candidateId)).status,200);
    assert.equal((await x.request('GET','/'+id+'/media/stream0.m3u8')).status,404);assert.equal((await x.request('DELETE','/'+id)).status,404);
    assert.equal((await x.request('PUT','/'+candidateId+'/keep')).status,204);assert.equal((await x.request('GET',url,x.two)).status,404);
    const list=await(await x.request('GET',url)).text();assert.match(list,/#EXT-X-ENDLIST/);
    const total=[...list.matchAll(/#EXTINF:([\d.]+)/g)].reduce((v,a)=>v+Number(a[1]),0);
    assert.ok(Math.abs(total-1.28)<0.00002);
    console.log(JSON.stringify({R55:'private-readback-handoff',metrics,totalPlaylistSec:total,oldMedia404:true}));
    assert.equal((await x.request('DELETE','/'+candidateId)).status,204);assert.equal(x.h.refs(),0);assert.equal(x.manager.getStreamInfos(true).length,0);
    const reopened=await x.request('POST','/start/44');assert.equal(reopened.status,201);assert.equal(await x.scope.shutdown(),true);
});
test('R55: unaligned AAC tail and damaged HTTP readback refuse handoff while the complete old stream remains usable',opts,async t=>{
    for(const mode of ['unaligned','corrupt']){
        let gets=0;const x=await previewHTTP(t,{seekEvidence:true,readback:true,seekFixture:mode==='unaligned'?'unaligned':'aligned',leaseMs:20000,prepare:({pool})=>pool.setMaxProcessNum(2),
          intercept:app=>{if(mode==='corrupt')app.use((req,res,next)=>{
            if(req.get('X-EPG-Seek-Readback')&&req.path.endsWith('.m4s')){gets++;res.status(200).send(Buffer.alloc(188));}else next();
          });}});if(!x)return;
        const h=handoff(x),id=(await(await x.request('POST','/start/44')).json()).id;await waitOldMedia(x,id);
        const res=await h.prepare(id),msg=await res.text();assert.equal(res.status,409,msg);assert.ok(msg.length>0);
        if(mode==='corrupt')assert.ok(gets>0);
        assert.equal((await x.request('PUT','/'+id+'/keep')).status,204);assert.equal((await x.request('GET','/'+id+'/media/stream0.m3u8')).status,200);
        assert.equal((await x.request('DELETE','/'+id)).status,204);assert.equal(x.h.refs(),0);assert.equal(await x.scope.shutdown(),true);
    }
});
test('R55: old STOP or a revoked login between prepare/commit cannot activate staged media; active lease cleanup retires correct alias',opts,async t=>{
    const x=await previewHTTP(t,{seekEvidence:true,readback:true,seekFixture:'aligned',leaseMs:3000,prepare:({pool})=>pool.setMaxProcessNum(2)});if(!x)return;
    const h=handoff(x),open=async()=>{const r=await x.request('POST','/start/44');assert.equal(r.status,201);const {id}=await r.json();await waitOldMedia(x,id);return id;};
    const a=await open(),first=await h.prepare(a);assert.equal(first.status,200);const c=(await first.json()).candidateId;
    assert.equal((await x.request('DELETE','/'+a)).status,204);const b=await open();assert.equal((await h.commit(a,c)).status,409);assert.equal((await x.request('PUT','/'+b+'/keep')).status,204);
    const second=await h.prepare(b);assert.equal(second.status,200);const d=(await second.json()).candidateId;assert.equal((await h.commit(b,d)).status,200);
    const until=Date.now()+5000;while(x.manager.getStreamInfos(true).length && Date.now()<until)await new Promise(r=>setTimeout(r,20));
    assert.equal((await x.request('GET','/'+d+'/media/stream0.m3u8')).status,404);
    const last=await open(),third=await h.prepare(last);assert.equal(third.status,200);const pending=(await third.json()).candidateId;
    x.db.prepare('UPDATE users SET tokenVersion=2 WHERE id=1').run();
    assert.equal((await h.commit(last,pending)).status,409);assert.notEqual((await x.request('GET','/'+pending+'/media/stream0.m3u8')).status,200);
    assert.equal(await x.scope.shutdown(),true);assert.equal(x.h.refs(),0);
});
test('R55: pre-stop manager failure permits an authorized retry, failed candidate cannot become active through guessed public routes',opts,async t=>{
    const x=await previewHTTP(t,{seconds:2,leaseMs:12000,prepare:({manager})=>{const stop=manager.stop.bind(manager);let first=true;
        manager.stop=async(...args)=>{if(first){first=false;throw Error('fixture manager not ready');}return stop(...args);};}});if(!x)return;
    const start=await x.request('POST','/start/44'),id=(await start.json()).id;const control=handoff(x);
    assert.equal((await control.prepare(id)).status,409);assert.equal((await control.commit(id,randomUUID())).status,409);
    assert.equal((await x.request('POST','/'+id+'/seek')).status,404);assert.equal((await x.request('DELETE','/'+id)).status,503);
    assert.equal((await x.request('PUT','/'+id+'/keep')).status,204);assert.equal((await x.request('DELETE','/'+id)).status,204);
    assert.equal(await x.scope.shutdown(),true);assert.equal(x.h.refs(),0);
});
if(process.env.EPG_TEST_R55_BROWSER==='1')test('R55 isolated seek controls cause first target tag to be displayed by real browser HLS',opts,async t=>{
    const pw=require('../e2e/node_modules/playwright');
    for(const name of ['chromium','webkit'])await t.test(name,async t=>{
        const x=await previewHTTP(t,{seekEvidence:true,readback:true,seekFixture:'aligned',leaseMs:20000,prepare:({pool})=>pool.setMaxProcessNum(2)});if(!x)return;
        handoff(x);const id=(await(await x.request('POST','/start/44')).json()).id;await waitOldMedia(x,id);
        x.app.get('/r55-player',(req,res)=>res.send('<button type="button" id="p">候補を準備</button><button type="button" id="c" disabled>確認済みの位置に切り替える</button><video preload="auto" muted playsinline></video>'));
        const browser=await pw[name].launch({headless:true,...(name==='chromium'?{args:['--autoplay-policy=no-user-gesture-required']}: {})});try{
            const ctx=await browser.newContext();await ctx.route('**/*',r=>new URL(r.request().url()).origin===x.base?r.continue():r.abort());
            await ctx.addCookies([{name:'epgstation_session',value:x.one,url:x.base,httpOnly:true,sameSite:'Lax'}]);const page=await ctx.newPage();
            await page.goto(x.base+'/r55-player');await page.addScriptTag({path:path.resolve(__dirname,'../../client/node_modules/hls.js/dist/hls.min.js')});
            await page.evaluate(({id,prefix,captureAudio})=>{
                window.report={};const v=document.querySelector('video'),a=document.querySelector('#p'),c=document.querySelector('#c');
                a.onclick=async()=>{const r=await fetch('/r55/prepare/'+id+'/3/230400',{method:'POST'});if(r.status!==200){window.report.err=await r.text();return;}
                    const b=await r.json();window.report.next=b.candidateId;c.disabled=false;};
                c.onclick=async()=>{
                    if(captureAudio){
                        const ac=new AudioContext({sampleRate:48000});window.captureCtx=ac;await ac.resume();
                        const src=ac.createMediaElementSource(v),proc=ac.createScriptProcessor(512,1,1),sink=ac.createGain();
                        window.captureNodes=[src,proc,sink];window.hlsPcm=[];sink.gain.value=0;v.muted=false;
                        proc.onaudioprocess=ev=>{if(window.hlsPcm.length<800)window.hlsPcm.push(new Float32Array(ev.inputBuffer.getChannelData(0)));};
                        src.connect(proc);proc.connect(sink);sink.connect(ac.destination);
                    }
                    const next=window.report.next,r=await fetch('/r55/commit/'+id+'/'+next,{method:'POST'});if(r.status!==200){window.report.err=await r.text();return;}
                    const url=prefix+'/'+next+'/media/stream0.m3u8',canvas=document.createElement('canvas');canvas.width=160;canvas.height=96;
                    const gfx=canvas.getContext('2d',{willReadFrequently:true});
                    function capture(){
                        if(window.report.picture!==undefined||v.readyState<2||!v.videoWidth)return;
                        gfx.drawImage(v,0,0,160,96);const rgb=gfx.getImageData(0,0,160,96).data;let n=0;
                        for(let bit=0;bit<8;bit++){const at=(48*160+bit*20+10)*4;if(rgb[at+3]!==255)return;if(rgb[at]>130)n|=(1<<bit);}
                        window.report.picture=n;window.report.presentationTime=v.currentTime;
                    }
                    v.addEventListener('loadeddata',capture);v.requestVideoFrameCallback(function inspect(){capture();if(window.report.picture===undefined)v.requestVideoFrameCallback(inspect);});
                    if(v.canPlayType('application/vnd.apple.mpegurl')){window.report.player='native';v.src=url;}
                    else{window.report.player='hls.js';const h=new window.Hls({lowLatencyMode:false,startPosition:0});window.engine=h;h.attachMedia(v);h.loadSource(url);}
                    v.play().catch(e=>{window.report.err=e.message;});
                };
            },{id,prefix:x.prefix,captureAudio:process.env.EPG_TEST_R55_CAPTURE_PCM==='1'});
            await page.getByRole('button',{name:'候補を準備'}).click();await page.waitForFunction(()=>window.report.next||window.report.err,{},{timeout:6500});
            assert.equal((await x.request('PUT','/'+id+'/keep')).status,204);await page.getByRole('button',{name:'確認済みの位置に切り替える'}).click();
            await page.waitForFunction(()=>window.report.picture!==undefined||window.report.err,{},{timeout:7000});const report=await page.evaluate(()=>window.report);
            assert.equal(report.picture,114,JSON.stringify(report));assert.equal(report.err,undefined);assert.equal((await x.request('DELETE','/'+id)).status,404);
            if(process.env.EPG_TEST_R55_BROWSER_PCM==='1'||process.env.EPG_TEST_R55_CAPTURE_PCM==='1'){
                const oracle=cp.spawnSync('ffmpeg',['-nostdin','-v','error','-c:a','mp2float','-i',x.h.files[1],'-map','0:p:1:a:0','-af','atrim=start_sample=122880','-c:a','pcm_f32le','-f','f32le','pipe:1'],{timeout:6000});
                assert.equal(oracle.status,0,String(oracle.stderr));x.app.get('/r55-synthetic-pcm',(_req,res)=>res.send(oracle.stdout));
                if(process.env.EPG_TEST_R55_CONTAINER_COMPARE==='1'){
                    const temp=await fs.mkdtemp(path.join(os.tmpdir(),'epg-r55-remux-'));t.after(()=>fs.rm(temp,{recursive:true,force:true}));
                    const mbase='/'+report.next+'/media/',list=await(await x.request('GET',mbase+'stream0.m3u8')).text(),parts=[];
                    for(const name of ['stream0-init.mp4',...list.trim().split('\n').filter(l=>!l.startsWith('#'))])parts.push(Buffer.from(await(await x.request('GET',mbase+name)).arrayBuffer()));
                    const src=path.join(temp,'fragmented.mp4'),flat=path.join(temp,'flat.mp4');await fs.writeFile(src,Buffer.concat(parts));
                    const remux=cp.spawnSync('ffmpeg',['-nostdin','-v','error','-i',src,'-map','0:v:0','-map','0:a:0','-c','copy','-movflags','+faststart',flat],{timeout:5000});
                    assert.equal(remux.status,0,String(remux.stderr));function aus(file){const q=cp.spawnSync('ffprobe',['-v','error','-select_streams','a:0','-show_packets','-show_data_hash','sha256','-show_entries','packet=data_hash','-of','json',file],{encoding:'utf8',timeout:5000});
                        assert.equal(q.status,0,q.stderr);return JSON.parse(q.stdout).packets.map(p=>p.data_hash);}
                    const original=aus(src),copy=aus(flat);assert.deepEqual(original,copy);const flatBytes=await fs.readFile(flat);
                    const wav=cp.spawnSync('ffmpeg',['-nostdin','-v','error','-f','f32le','-ar','48000','-ac','1','-i','pipe:0','-c:a','pcm_f32le','-f','wav','pipe:1'],{input:oracle.stdout,timeout:5000});
                    assert.equal(wav.status,0,String(wav.stderr));x.app.get('/r55-flat',(_req,res)=>res.send(flatBytes));x.app.get('/r55-wav',(_req,res)=>res.send(wav.stdout));
                    console.log(JSON.stringify({R55:'container control',engine:name,identicalAacAccessUnits:original.length}));
                }
                const measure=async(alternative)=>page.evaluate(async({prefix,id,alternative})=>{
                    const base=prefix+'/'+id+'/media/',list=await(await fetch(base+'stream0.m3u8')).text();
                    const names=['stream0-init.mp4',...list.trim().split('\n').filter(l=>!l.startsWith('#'))];
                    const all=[];let n=0;for(const name of names){const bytes=new Uint8Array(await (await fetch(base+name)).arrayBuffer());all.push(bytes);n+=bytes.length;}
                    const joined=new Uint8Array(n);let at=0;for(const b of all){joined.set(b,at);at+=b.length;}
                    const expected=new Float32Array(await(await fetch('/r55-synthetic-pcm')).arrayBuffer());
                    const oc=new OfflineAudioContext(1,expected.length,48000);const b=await oc.decodeAudioData(alternative?await(await fetch(alternative)).arrayBuffer():joined.buffer),actual=b.getChannelData(0);
                    const lags=[],scores=[];for(const pos of [4500,30000,55000]){
                        let best=-1,lag=null;for(let k=-3072;k<=3072;k++){let xy=0,xx=0,yy=0;for(let j=0;j<512;j++){
                            const x=expected[pos+j],y=actual[pos+j+k];xy+=x*y;xx+=x*x;yy+=y*y;}
                            const c=xy/Math.sqrt(xx*yy);if(c>best){best=c;lag=k;}}
                        lags.push(lag);scores.push(best);
                    }
                    return {expected:expected.length,actual:actual.length,rate:b.sampleRate,lags,scores};
                },{prefix:x.prefix,id:report.next,alternative});
                const measured=await measure(null);
                if(process.env.EPG_TEST_R55_CONTAINER_COMPARE==='1')for(const f of ['/r55-flat','/r55-wav']){
                    const control=await measure(f);console.log(JSON.stringify({R55:'same engine comparator',engine:name,format:f,...control}));
                    if(f==='/r55-wav'){assert.equal(control.actual,control.expected);assert.deepEqual(control.lags,[0,0,0]);}
                }
                console.log(JSON.stringify({R55:'browser offline decoder',engine:name,...measured}));
                if(process.env.EPG_TEST_R55_CAPTURE_PCM==='1'){
                    await page.waitForFunction(()=>document.querySelector('video').ended,null,{timeout:5500});await page.waitForTimeout(100);
                    const captured=await page.evaluate(async()=>{
                        const ac=window.captureCtx;await ac.suspend();const chunks=window.hlsPcm,actual=new Float32Array(chunks.length*512);
                        chunks.forEach((b,i)=>actual.set(b,i*512));const ref=new Float32Array(await(await fetch('/r55-synthetic-pcm')).arrayBuffer());
                        const first=actual.findIndex(x=>Math.abs(x)>.003);let last=-1;for(let i=actual.length-1;i>=0;i--)if(Math.abs(actual[i])>.003){last=i;break;}
                        if(first<0)return {first,last,total:actual.length,align:[],scores:[]};
                        const align=[],scores=[];for(const pos of [4500,30000,55000]){
                            let best=-1,lag=null;for(let off=-3072;off<=3072;off++){const idx=pos+first+off;if(idx<0||idx+512>actual.length)continue;
                                let xy=0,xx=0,yy=0;for(let j=0;j<512;j++){const x=ref[pos+j],y=actual[idx+j];xy+=x*y;xx+=x*x;yy+=y*y;}
                                const c=xy/Math.sqrt(xx*yy);if(c>best){best=c;lag=off;}}
                            align.push(lag);scores.push(best);
                        }
                        await ac.close();return {first,last,total:actual.length,align,scores};
                    });
                    console.log(JSON.stringify({R55:'actual HTMLMediaElement to WebAudio monitor',engine:name,...captured}));
                    assert.ok(captured.first>=0);assert.ok(captured.align.every(v=>v!==null&&Math.abs(v)<=2));assert.ok(captured.scores.every(v=>v>.88));
                }
                if(process.env.EPG_TEST_R55_BROWSER_PCM==='1'){
                assert.equal(measured.actual,measured.expected);assert.deepEqual(measured.lags,[0,0,0]);assert.ok(measured.scores.every(c=>c>0.88));}
            }
            assert.equal((await x.request('DELETE','/'+report.next)).status,204);assert.equal(await x.scope.shutdown(),true);assert.equal(x.h.refs(),0);
            console.log(JSON.stringify({R55:'browser first observed opaque frame',engine:name,player:report.player,firstTag:report.picture,at:report.presentationTime}));
        }finally{await browser.close();}
    });
});
