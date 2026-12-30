'use strict';
// Staged runtime: synthetic TS only; actual remux children and existing HTTP media handler.
// Fetch HLS over loopback; spool only fetched response bytes for an independent offline decode oracle.
require('reflect-metadata');
const {spawn,execFile}=require('node:child_process'),{promisify}=require('node:util');
const {mkdtemp,rm,writeFile}=require('node:fs/promises'),{tmpdir}=require('node:os'),{join}=require('node:path');
const {setTimeout:sleep}=require('node:timers/promises'), http=require('node:http');
const assert=require('node:assert/strict'),test=require('node:test'),run=promisify(execFile);
const Store=require('../../dist/model/service/stream/util/HLSMemoryStoreModel').default;
const Service=require('../../dist/model/service/ServiceServer').default;
const Sequence=require('../../dist/model/service/stream/llhls/PacedRecordedFragmentSequence').default;
const Timeline=require('../../dist/model/service/stream/llhls/RecordedFragmentTimeline').default;
const log={debug(){},info(){},error(){},warn(){}};
test('two 90s TS sources, paced HTTP read, bounded window, exact independent FFmpeg decode', {timeout:90000}, async t=>{
    const dir=await mkdtemp(join(tmpdir(),'epg-r51-gate-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    const large=process.env.EPG_TEST_LARGE_PACED==='1', limit=large ? 6*1024*1024 : 512*1024;
    for(const color of ['red','blue']) await run('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color='+color+':s=96x64:r=25:d=90',
        '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=90','-c:v','libx264','-threads','1',
        '-pix_fmt','yuv420p',...(large?['-b:v','3500k','-maxrate','3500k','-minrate','3500k','-bufsize','3500k',
            '-x264-params','nal-hrd=cbr:force-cfr=1']:[]),'-bf','2','-g','25','-sc_threshold','0','-c:a','aac','-f','mpegts',join(dir,color+'.ts')]);
    const store=new Store({getLogger:()=>({stream:log,system:log})}),w=store.openPacedRecording(82,4,8,limit);
    const controller=new AbortController(),live=new Set();let opened=0;
    t.after(()=>{controller.abort();for(const child of live)child.kill();w.close();});
    const factories=['red','blue'].map(color=>()=>{opened++;
        const child=spawn('ffmpeg',['-nostdin','-v','error','-i',join(dir,color+'.ts'),'-map','0:v','-map','0:a','-c','copy',
            '-bsf:a','aac_adtstoasc','-movflags','+frag_keyframe+empty_moov+default_base_moof','-f','mp4','pipe:1']);
        let why='';child.stderr.on('data',b=>why=(why+b).slice(-256));live.add(child);
        const finished=new Promise((res,rej)=>{child.once('error',rej);child.once('close',code=>{live.delete(child);code===0?res():rej(Error('ffmpeg: '+code+' '+why));});});
        return {output:child.stdout,finished,stop:async()=>{child.kill();await finished.catch(()=>{});}};
    });
    const svc=Object.assign(Object.create(Service.prototype),{hlsMemoryStore:store,log:{system:log}});
    const server=http.createServer((req,res)=>{res.status=c=>{res.statusCode=c;return res;};res.send=data=>res.end(data);
        svc.serveInMemoryHLSFile({method:req.method,params:{filename:new URL(req.url,'http://127.0.0.1').pathname.slice(1)},query:{}},res,()=>res.writeHead(404).end())
            .catch(()=>res.destroy());});
    await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
    const start=performance.now(),url='http://127.0.0.1:'+server.address().port+'/';
    const fetching=async file=>{const res=await fetch(url+file);assert.equal(res.status,200,file);return Buffer.from(await res.arrayBuffer());};
    let done;const writing=new Sequence(w).run(factories,controller.signal).then(r=>done=r);
    const deadline=start+30000;
    while(w.stats().nextSeq<4 && !done && performance.now()<deadline) await sleep(5);
    assert.equal(done,undefined,JSON.stringify(done));assert.equal(w.stats().nextSeq,4);const firstAvailableMs=performance.now()-start;
    assert.equal(opened,1);const initial=await fetching('stream82.m3u8');assert.doesNotMatch(initial.toString(),/ENDLIST/);
    const head=await fetch(url+'stream82-3.m4s',{method:'HEAD'});assert.equal(head.status,200);
    assert.ok(Number(head.headers.get('content-length'))>0);assert.equal((await head.arrayBuffer()).byteLength,0);
    await sleep(150);assert.equal(w.stats().nextSeq,4);assert.equal(opened,1);
    let next=0,peakSegments=0,peakBytes=0,prevMap='',end=false;
    const manifest=['#EXTM3U','#EXT-X-VERSION:7','#EXT-X-TARGETDURATION:3','#EXT-X-MEDIA-SEQUENCE:0'];
    let firstInit,firstSeg,secondSeg;const observe=()=>{const stat=w.stats();peakSegments=Math.max(peakSegments,stat.segments);peakBytes=Math.max(peakBytes,stat.mediaBytes);};
    while(!end && performance.now()<deadline) {
        if(done && !done.ended) assert.fail(JSON.stringify(done));
        const playlist=(await fetching('stream82.m3u8')).toString().trim().split('\n');let map='',duration='';
        for(const line of playlist){
            if(line.startsWith('#EXT-X-MAP:'))map=line.split('"')[1];
            if(line.startsWith('#EXTINF:'))duration=line;
            if(!line.endsWith('.m4s'))continue;
            const seq=Number(/-(\d+)\.m4s/.exec(line)[1]);if(seq<next)continue;assert.equal(seq,next);assert.ok(duration&&map);
            if(map!==prevMap){if(prevMap)manifest.push('#EXT-X-DISCONTINUITY');manifest.push('#EXT-X-MAP:URI="'+map+'"');
                const init=await fetching(map);if(!firstInit)firstInit=init;await writeFile(join(dir,map),init);prevMap=map;}
            observe();const bytes=await fetching(line);if(next===0)firstSeg=bytes;if(next===1)secondSeg=bytes;
            await writeFile(join(dir,line),bytes);manifest.push(duration,line);next++;
        }
        end=playlist.includes('#EXT-X-ENDLIST');if(!end)await sleep(1);
    }
    const result=await writing;assert.equal(result.ended,true,JSON.stringify(result));assert.ok(end);assert.equal(next,result.segments);
    assert.ok(next>160);assert.equal(live.size,0);observe();assert.ok(peakSegments<=12);assert.ok(peakBytes<=limit);if(large)assert.ok(result.bytes>64*1024*1024);
    assert.equal((await fetch(url+'stream82-0.m4s')).status,404);
    manifest.push('#EXT-X-ENDLIST');await writeFile(join(dir,'seen.m3u8'),manifest.join('\n')+'\n');
    const v=await run('ffmpeg',['-nostdin','-v','error','-i',join(dir,'seen.m3u8'),'-map','0:v','-vf','scale=2:2','-fps_mode','passthrough',
        '-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{encoding:'buffer',maxBuffer:1024*1024});
    assert.equal(v.stdout.length,4500*12);
    for(let n=0;n<4500;n++){const red=v.stdout[n*12],blue=v.stdout[n*12+2];assert.ok(n<2250?red>180&&blue<50:blue>180&&red<50,'frame '+n);}
    const tl=new Timeline();tl.appendOne(firstInit,firstSeg,true);
    assert.throws(()=>tl.appendOne(firstInit,firstSeg,false),/timeline/); // replay/gap never retimed away or state advanced
    assert.ok(tl.appendOne(firstInit,secondSeg,false).duration>0);
    const lease=store.openPacedRecording(83,2,2,4*1024*1024);
    const tiny=()=>({output:require('node:stream').Readable.from([firstInit,firstSeg,secondSeg]),finished:Promise.resolve(),stop:async()=>{}});
    const tail=new Sequence(lease,500,50,250).run([tiny,tiny]);
    const tailDue=Date.now()+1000;while(lease.stats().nextSeq<2 && Date.now()<tailDue){await sleep(1);if(!store.has(83))assert.fail('missing tail window');}
    store.getSegment(83,0);store.getSegment(83,1);
    assert.equal((await tail).ended,true,'final two ready segments do not need a redundant GET before ENDLIST');
    assert.match(store.getPlaylist(83),/ENDLIST/);lease.close();
    console.log(JSON.stringify({mediaSeconds:180,frames:4500,segments:next,mediaBytes:result.bytes,peakSegments,peakBytes,
        firstAvailableMs:Math.round(firstAvailableMs),openedAtStartup:1,unconsumedWindowAfter150ms:4,childrenAtEnd:live.size}));
});
