'use strict';
// Real FFmpeg processes and loopback HTTP, no recordings, tuners or user config. This checks only bounded preflight.
require('reflect-metadata');
const {spawn, execFile} = require('node:child_process');
const {promisify} = require('node:util');
const http = require('node:http'), assert = require('node:assert/strict'), test = require('node:test');
const Store = require('../../dist/model/service/stream/util/HLSMemoryStoreModel').default;
const Service = require('../../dist/model/service/ServiceServer').default;
const Sequence = require('../../dist/model/service/stream/llhls/RecordedFragmentHLSSequence').default;
const log = {info(){},debug(){},warn(){},error(){}};
for (const b of [0,2]) test('8 independent 12s generations, video B-frames=' + b, {timeout:120000}, async t => {
    const store = new Store({getLogger:()=>({stream:log,system:log})});
    const live = new Set();
    const factories = Array.from({length:8},(_,n)=>()=>{
        const p=spawn('ffmpeg',['-nostdin','-loglevel','error','-f','lavfi','-i',
            'color='+(n%2?'blue':'red')+':s=96x64:r=25:d=12','-f','lavfi','-i','sine=frequency=440:duration=12',
            '-c:a','aac','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-g','25','-bf',String(b),
            '-sc_threshold','0','-movflags','+frag_keyframe+empty_moov+default_base_moof','-f','mp4','pipe:1'],
            {stdio:['ignore','pipe','pipe']});
        live.add(p);
        let stderr='';p.stderr.on('data',v=>{stderr=(stderr+v).slice(-512);});
        const finished=new Promise((resolve,reject)=>{
            p.once('error',reject);
            p.once('close',code=>{live.delete(p); if(code===0)resolve();else reject(Error('child '+code+' '+stderr));});
        });
        return {output:p.stdout,finished,stop:async()=>{p.kill();await finished.catch(()=>{});}};
    });
    t.after(()=>{for(const p of live)p.kill();});
    const prepared=await new Sequence(store).run(82,factories);assert.equal(live.size,0);
    assert.equal(prepared.outcome,'committed',JSON.stringify(prepared));
    assert.equal(prepared.sourceCleanupConfirmed,true);assert.equal(prepared.fragments,8);
    const svc=Object.assign(Object.create(Service.prototype),{hlsMemoryStore:store,log:{system:log}});
    const s=http.createServer((req,res)=>{
        res.status=code=>{res.statusCode=code;return res;};res.send=data=>res.end(data);
        svc.serveInMemoryHLSFile({params:{filename:new URL(req.url,'http://127.0.0.1').pathname.slice(1)},query:{}},res,
            ()=>res.writeHead(404).end()).catch(()=>res.destroy());
    });
    await new Promise(r=>s.listen(0,'127.0.0.1',r));
    t.after(()=>{s.closeAllConnections();return new Promise(r=>s.close(r));});
    const {stdout}=await promisify(execFile)('ffmpeg',['-nostdin','-loglevel','error','-i','http://127.0.0.1:'+s.address().port+'/stream82.m3u8',
        '-map','0:v','-vf','scale=2:2','-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],
        {encoding:'buffer',timeout:40000,maxBuffer:1024*1024});
    assert.equal(stdout.length, 8*300*12);
    for(let n=0;n<2400;n++){const red=stdout[n*12],blue=stdout[n*12+2];
        assert.ok(Math.floor(n/300)%2 ? blue>180 && red<50 : red>180 && blue<50,'wrong color at frame '+n);}
    console.log(JSON.stringify({bFrames:b,fragments:8,frames:2400,segments:prepared.segments,bytes:prepared.bytes,remainingChildren:live.size}));
});
