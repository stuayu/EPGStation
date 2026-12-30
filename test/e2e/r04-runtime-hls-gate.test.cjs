'use strict';
// Run explicitly after npm run compile: node --test test/e2e/r04-runtime-hls-gate.test.cjs
// Actual local HLS.js + browser + ServiceServer route, synthetic fMP4 only; no production data.
require('reflect-metadata');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path'), http=require('node:http');
const cp=require('node:child_process'), assert=require('node:assert/strict'), test=require('node:test');
const {chromium,webkit}=require('playwright');
const Store=require('../../dist/model/service/stream/util/HLSMemoryStoreModel').default;
const ServiceServer=require('../../dist/model/service/ServiceServer').default;
const Sequence=require('../../dist/model/service/stream/llhls/RecordedFragmentHLSSequence').default;
const {pipeline}=require('node:stream/promises');
const Pace=require('../../dist/model/service/stream/llhls/PacedRecordedFragmentSequence').default;
const pacedBrowser=process.env.EPG_TEST_PACED_BROWSER==='1';
const root=path.resolve(__dirname,'../..');
const noop=()=>{};
const log={info:noop,warn:noop,error:noop,debug:noop};
const logger={getLogger:()=>({system:log,stream:log})};
const hls=fs.readFileSync(path.join(root,'client/node_modules/hls.js/dist/hls.min.js'));
const html='<video muted playsinline width="160" height="96"></video><canvas width="160" height="96"></canvas><script src="/hls.js"></script>';

test('R04 runtime gate: generated TS -> actual ffmpeg -> Fmp4Packager -> HTTP -> browser', {timeout:90000}, async t => {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'epg-r04-browser-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const store=new Store(logger);
    for(const color of ['red','blue']){
        const run=cp.spawnSync('ffmpeg',['-nostdin','-v','error',
            '-f','lavfi','-i','color='+color+':s=160x96:r=25:d=2','-f','lavfi','-i','sine=frequency=440:duration=2',
            '-c:v','mpeg2video','-g','25','-bf','0','-c:a','mp2','-shortest','-f','mpegts',path.join(dir,color+'.ts')],
            {encoding:'utf8',timeout:30000});
        assert.equal(run.status,0,run.stderr||String(run.error));
    }
    const lifecycle=[];
    const factory=color=>()=>{
        const child=cp.spawn('ffmpeg',['-nostdin','-v','error','-f','mpegts','-i','pipe:0',
            '-c:v','libx264','-pix_fmt','yuv420p','-g','25','-bf','0','-sc_threshold','0','-c:a','aac',
            '-movflags','+frag_keyframe+empty_moov+default_base_moof','-f','mp4','pipe:1'],{stdio:['pipe','pipe','pipe']});
        const input=fs.createReadStream(path.join(dir,color+'.ts'));
        lifecycle.push(color+':open');
        let errors='';child.stderr.on('data',c=>errors+=c);
        const closed=new Promise((resolve,reject)=>{
            child.once('error',reject);
            child.once('close',code=>{lifecycle.push(color+':close');code===0?resolve():reject(new Error('encoder failed '+errors));});
        });
        const fed=pipeline(input,child.stdin);
        const finished=Promise.all([closed,fed]).then(()=>undefined);
        return {output:child.stdout,finished,stop:async()=>{input.destroy();child.kill();await Promise.allSettled([closed,fed]);}};
    };
    const transcodeStart=performance.now();
    const result=await new Sequence(store).run(81,['red','blue'].map(factory));
    console.log('sequence',JSON.stringify({...result, prepareMs:Math.round(performance.now()-transcodeStart)}),lifecycle);
    assert.equal(result.outcome,'committed',JSON.stringify(result));assert.equal(result.fragments,2);
    assert.equal(result.segments,4);assert.deepEqual(lifecycle,['red:open','red:close','blue:open','blue:close']);
    assert.ok(store.getPlaylist(81).includes('#EXT-X-ENDLIST'));
    const svc=Object.create(ServiceServer.prototype); svc.hlsMemoryStore=store;svc.log={system:log};
    const requests=[];
    const server=http.createServer((req,res)=>{
        const url=new URL(req.url,'http://127.0.0.1');
        if(url.pathname==='/'){res.setHeader('content-type','text/html');return res.end(html);}
        if(url.pathname==='/hls.js'){res.setHeader('content-type','application/javascript');return res.end(hls);}
        requests.push(url.pathname);
        res.status=code=>{res.statusCode=code;return res;};res.send=data=>res.end(data);
        svc.serveInMemoryHLSFile({method:req.method,params:{filename:url.pathname.slice(1)},query:Object.fromEntries(url.searchParams)},res,
            ()=>res.writeHead(404).end()).catch(()=>{if(!res.headersSent)res.writeHead(500);res.end();});
    });
    await new Promise(r=>server.listen(0,'127.0.0.1',r));
    t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
    await t.test('FFmpeg direct HLS over the same HTTP endpoint', async () => {
        const {stdout} = await require('node:util').promisify(cp.execFile)('ffmpeg', [
            '-nostdin','-v','error','-i','http://127.0.0.1:'+server.address().port+'/stream81.m3u8',
            '-map','0:v','-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','pipe:1'
        ], {encoding:'buffer',timeout:20000,maxBuffer:8*1024*1024});
        const stride=160*96*3;
        assert.equal(stdout.length,100*stride);
        for(let n=0;n<100;n++){
            const red=stdout[n*stride], blue=stdout[n*stride+2];
            assert.ok(n<50 ? red>180 && blue<50 : blue>180 && red<50,'unexpected frame '+n);
        }
    });
    for(const [name,engine] of [['chromium',chromium],['webkit',webkit]]){
        await t.test(name, async ()=>{
            let paced=null, lease=null; const ctrl=new AbortController();
            if(pacedBrowser) {
                // A fresh generation per browser. No second encoder starts before this viewer actually requests media.
                store.delete(81);lease=store.openPacedRecording(81,2,120,4*1024*1024,2);
                const baseline=lifecycle.length;
                paced=new Pace(lease).run(['red','blue'].map(factory),ctrl.signal);
                const due=Date.now()+5000;
                while(lease.stats().nextSeq<2 && Date.now()<due)await new Promise(r=>setTimeout(r,5));
                assert.equal(lease.stats().nextSeq,2);assert.doesNotMatch(store.getPlaylist(81),/ENDLIST/);
                assert.ok(!lifecycle.slice(baseline).includes('blue:open'));
            }
            requests.length=0;
            const browser=await engine.launch({headless:true,...(name==='chromium'?{args:['--autoplay-policy=no-user-gesture-required','--mute-audio']}: {})});
            try{
                const page=await browser.newPage();
                await page.goto('http://127.0.0.1:'+server.address().port);
                const result=await page.evaluate(async()=>{
                    const v=document.querySelector('video'),ctx=document.querySelector('canvas').getContext('2d');
                    const start=performance.now();
                    let firstPresentMs=null, firstMediaGetMs=null, waitStart=null, rebufferMs=0;
                    const resumed=()=>{if(waitStart!==null){rebufferMs+=performance.now()-waitStart;waitStart=null;}};
                    v.addEventListener('waiting',()=>{if(firstPresentMs!==null && waitStart===null)waitStart=performance.now();});
                    v.addEventListener('playing',resumed);
                    v.addEventListener('ended',resumed);
                    const errors=[],frames=[],h=new Hls({lowLatencyMode:false});
                    h.on(Hls.Events.FRAG_LOADING,(_e,{frag})=>{if(firstMediaGetMs===null && typeof frag.sn==='number')firstMediaGetMs=Math.round(performance.now()-start);});
                    h.on(Hls.Events.ERROR,(_e,data)=>errors.push({fatal:data.fatal,details:data.details}));
                    try{
                        h.attachMedia(v);h.loadSource('/stream81.m3u8');
                        await new Promise((r,j)=>{h.once(Hls.Events.MANIFEST_PARSED,r);setTimeout(()=>j(new Error('manifest timeout')),5000);});
                        const frame=(_now,meta)=>{
                            if(firstPresentMs===null)firstPresentMs=Math.round(performance.now()-start);
                            ctx.drawImage(v,0,0);const rgb=[...ctx.getImageData(5,5,1,1).data].slice(0,3);
                            frames.push([meta.mediaTime,...rgb]);if(!v.ended)v.requestVideoFrameCallback(frame);
                        };
                        v.requestVideoFrameCallback(frame);
                        await v.play();
                        await Promise.race([new Promise(r=>v.addEventListener('ended',r,{once:true})),new Promise(r=>setTimeout(r,12000))]);
                        return {firstMediaGetMs,firstPresentMs,rebufferMs:Math.round(rebufferMs),ended:v.ended,duration:v.duration,time:v.currentTime,
                            red:frames.filter(f=>f[1]>180&&f[3]<50).length,blue:frames.filter(f=>f[3]>180&&f[1]<50).length,
                            first:frames[0],last:frames.at(-1),errors};
                    }finally{h.destroy();}
                });
                console.log(name,JSON.stringify(result));
                assert.equal(result.ended,true);
                assert.ok(result.duration>3.9&&result.duration<4.2&&Math.abs(result.time-result.duration)<0.1);
                // Frame callbacks sample display and may miss a few frames under load; check both color periods.
                assert.ok(result.red>=45&&result.blue>=45,JSON.stringify(result));
                assert.ok(result.first[0]<0.2&&result.last[0]>3.8);
                assert.ok(!result.errors.some(x=>x.fatal),JSON.stringify(result.errors));
                for(const file of ['stream81-init.mp4','stream81-init-g1.mp4','stream81-0.m4s','stream81-1.m4s','stream81-2.m4s','stream81-3.m4s'])
                    assert.ok(requests.includes('/'+file),'missing request '+file);
                if(paced){const outcome=await paced;assert.equal(outcome.ended,true,JSON.stringify(outcome));}
            }finally{ctrl.abort();if(paced)await paced;lease?.close();await browser.close();}
        });
    }
});
