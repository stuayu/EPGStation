'use strict';
// Run explicitly after npm run compile: node --test test/e2e/r04-continuous-hls-gate.test.cjs
// Actual local HLS.js + browser + ServiceServer route, synthetic fMP4 only; no production data.
require('reflect-metadata');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path'), http=require('node:http');
const cp=require('node:child_process'), assert=require('node:assert/strict'), test=require('node:test');
const {chromium,webkit}=require('playwright');
const Store=require('../../dist/model/service/stream/util/HLSMemoryStoreModel').default;
const ServiceServer=require('../../dist/model/service/ServiceServer').default;
const root=path.resolve(__dirname,'../..');
const noop=()=>{};
const log={info:noop,warn:noop,error:noop,debug:noop};
const logger={getLogger:()=>({system:log,stream:log})};
const hls=fs.readFileSync(path.join(root,'client/node_modules/hls.js/dist/hls.min.js'));
const html='<video muted playsinline width="160" height="96"></video><canvas width="160" height="96"></canvas><script src="/hls.js"></script>';

test('R04 browser gate: both independent fMP4 generations through real in-memory HTTP route', {timeout:90000}, async t => {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'epg-r04-browser-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const store=new Store(logger);
    store.create(81,'recorded');
    for(const [generation,color] of ['red','blue'].entries()){
        const sub=path.join(dir,color);fs.mkdirSync(sub);
        const run=cp.spawnSync('ffmpeg',['-nostdin','-v','error',
            '-f','lavfi','-i','color='+color+':s=160x96:r=25:d=2','-f','lavfi','-i','sine=frequency=440:duration=2',
            '-c:v','libx264','-pix_fmt','yuv420p','-g','25','-bf','0','-sc_threshold','0','-c:a','aac','-shortest',
            '-f','hls','-hls_segment_type','fmp4','-hls_time','1','-hls_list_size','0','-hls_playlist_type','vod',
            '-hls_fmp4_init_filename','init.mp4','-hls_segment_filename',path.join(sub,'seg%d.m4s'),path.join(sub,'index.m3u8')],
            {encoding:'utf8',timeout:30000});
        assert.equal(run.status,0,run.stderr||String(run.error));
        const init=fs.readFileSync(path.join(sub,'init.mp4'));
        if(generation===0)store.setInit(81,init);
        else assert.equal(store.beginRecordedDiscontinuity(81,init),generation);
        for(let i=0;i<2;i++)store.addSegment(81,fs.readFileSync(path.join(sub,'seg'+i+'.m4s')),1,undefined,generation);
    }
    store.markEnded(81,undefined,1);
    const svc=Object.create(ServiceServer.prototype); svc.hlsMemoryStore=store;svc.log={system:log};
    const requests=[];
    const server=http.createServer((req,res)=>{
        const url=new URL(req.url,'http://127.0.0.1');
        if(url.pathname==='/'){res.setHeader('content-type','text/html');return res.end(html);}
        if(url.pathname==='/hls.js'){res.setHeader('content-type','application/javascript');return res.end(hls);}
        requests.push(url.pathname);
        res.status=code=>{res.statusCode=code;return res;};res.send=data=>res.end(data);
        svc.serveInMemoryHLSFile({params:{filename:url.pathname.slice(1)},query:Object.fromEntries(url.searchParams)},res,
            ()=>res.writeHead(404).end()).catch(()=>{if(!res.headersSent)res.writeHead(500);res.end();});
    });
    await new Promise(r=>server.listen(0,'127.0.0.1',r));
    t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
    for(const [name,engine] of [['chromium',chromium],['webkit',webkit]]){
        await t.test(name, async ()=>{
            requests.length=0;
            const browser=await engine.launch({headless:true,...(name==='chromium'?{args:['--autoplay-policy=no-user-gesture-required','--mute-audio']}: {})});
            try{
                const page=await browser.newPage();
                await page.goto('http://127.0.0.1:'+server.address().port);
                const result=await page.evaluate(async()=>{
                    const v=document.querySelector('video'),ctx=document.querySelector('canvas').getContext('2d');
                    const errors=[],frames=[],h=new Hls({lowLatencyMode:false});
                    h.on(Hls.Events.ERROR,(_e,data)=>errors.push({fatal:data.fatal,details:data.details}));
                    try{
                        h.attachMedia(v);h.loadSource('/stream81.m3u8');
                        await new Promise((r,j)=>{h.once(Hls.Events.MANIFEST_PARSED,r);setTimeout(()=>j(new Error('manifest timeout')),5000);});
                        const frame=(_now,meta)=>{
                            ctx.drawImage(v,0,0);const rgb=[...ctx.getImageData(5,5,1,1).data].slice(0,3);
                            frames.push([meta.mediaTime,...rgb]);if(!v.ended)v.requestVideoFrameCallback(frame);
                        };
                        v.requestVideoFrameCallback(frame);
                        await v.play();
                        await Promise.race([new Promise(r=>v.addEventListener('ended',r,{once:true})),new Promise(r=>setTimeout(r,12000))]);
                        return {ended:v.ended,duration:v.duration,time:v.currentTime,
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
            }finally{await browser.close();}
        });
    }
});
