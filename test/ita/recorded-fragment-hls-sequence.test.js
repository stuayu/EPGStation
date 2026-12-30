'use strict';
require('reflect-metadata');
const assert=require('node:assert/strict'), test=require('node:test'), cp=require('node:child_process');
const {Readable}=require('node:stream');
const Store=require('../../dist/model/service/stream/util/HLSMemoryStoreModel').default;
const Sequence=require('../../dist/model/service/stream/llhls/RecordedFragmentHLSSequence').default;
const noop=()=>{}, log={info:noop,warn:noop,error:noop,debug:noop};
const logger={getLogger:()=>({system:log,stream:log})};
function fixture(t,color='red',size='160x96') {
    const probe=cp.spawnSync('ffmpeg',['-encoders'],{encoding:'utf8'});
    if(probe.error||!probe.stdout.includes('libx264')){t.skip('ffmpeg/libx264 absent');return null;}
    const result=cp.spawnSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color='+color+':s='+size+':r=25:d=2',
        '-f','lavfi','-i','sine=frequency=440:duration=2','-c:v','libx264','-pix_fmt','yuv420p',
        '-g','25','-bf','0','-sc_threshold','0','-c:a','aac','-movflags','+frag_keyframe+empty_moov+default_base_moof','-f','mp4','pipe:1'],
        {timeout:30000,maxBuffer:8*1024*1024});
    assert.equal(result.status,0,result.stderr.toString());return result.stdout;
}
const source=(data,stop=async()=>{},finished=Promise.resolve())=>()=>({output:Readable.from([data]),finished,stop});
test('strict continuation rejects truncated second fragment, stops it, never exposes unfinished sequence',async t=>{
    const data=fixture(t);if(!data)return;
    // Remove final bytes from a bounded mdat/moof box instead of merely removing a complete trailer.
    let offset=0, lastMdat;
    while(offset+8<=data.length){const size=data.readUInt32BE(offset),type=data.toString('ascii',offset+4,offset+8);if(size<8||offset+size>data.length)break;if(type==='mdat')lastMdat=[offset,size];offset+=size;}
    assert.ok(lastMdat);
    const truncated=data.subarray(0,lastMdat[0]+lastMdat[1]-10);
    const store=new Store(logger);let stopped=0;
    const result=await new Sequence(store).run(90,[source(data),source(truncated,async()=>{stopped++})]);
    assert.equal(result.outcome,'fallback',JSON.stringify(result));assert.equal(result.sourceCleanupConfirmed,true);
    assert.equal(stopped,1);assert.equal(store.has(90),false);assert.equal(store.getPlaylist(90),null);
});
test('changed media configuration and failed producer completion never publish partial recordings',async t=>{
    const first=fixture(t);if(!first)return;const changed=fixture(t,'blue','192x112');assert.ok(changed);
    const store=new Store(logger);
    const result=await new Sequence(store).run(91,[source(first),source(changed)]);
    assert.equal(result.outcome,'fallback');assert.match(result.reason,/incompatible fragment/);assert.equal(store.has(91),false);
    let stopped=0;
    const failed=await new Sequence(store).run(92,[source(first),()=>({
        output:Readable.from([first]),finished:Promise.reject(new Error('encoder failure')),stop:async()=>{stopped++}
    })]);
    assert.equal(failed.outcome,'fallback');assert.equal(stopped,1);assert.equal(store.has(92),false);
});
test('cancellation with unconfirmed stop retains external cleanup obligation; no store or fallback success',async t=>{
    const first=fixture(t);if(!first)return;const store=new Store(logger), control=new AbortController();
    const result=await new Sequence(store).run(93,[source(first),()=>{
        const stalled=new Readable({read(){}});
        setImmediate(()=>control.abort());
        return {output:stalled,finished:new Promise(()=>{}),stop:async()=>{throw Error('unconfirmed stop')}};
    }],control.signal);
    assert.equal(result.outcome,'fallback');assert.equal(result.sourceCleanupConfirmed,false);assert.equal(store.has(93),false);
});
test('byte and segment caps refuse excessive output; existing unrelated role stream survives preflight collision',async t=>{
    const first=fixture(t);if(!first)return;const store=new Store(logger);
    const limited=await new Sequence(store,1024).run(94,[source(first),source(first)]);
    assert.equal(limited.outcome,'fallback');assert.match(limited.reason,/bound/);assert.equal(store.has(94),false);
    const segmentLimit=await new Sequence(store,32*1024*1024,1).run(95,[source(first),source(first)]);
    assert.equal(segmentLimit.outcome,'fallback');assert.match(segmentLimit.reason,/bound/);assert.equal(store.has(95),false);
    store.create(96,'recorded','v');
    let opened=0;const collide=await new Sequence(store).run(96,[()=>{opened++;return source(first)()},source(first)]);
    assert.equal(collide.outcome,'fallback');assert.equal(opened,0);assert.equal(store.has(96,'v'),true);
    const allocated=await new Sequence(store).run(97,[source(first),()=>{store.create(97,'live');return source(first)()}]);
    assert.equal(allocated.outcome,'fallback');assert.equal(store.has(97),true);assert.equal(store.getPlaylist(97),null);
});

test('preflight deadline terminates a producer whose completion never settles and does not publish',async t=>{
    const data=fixture(t);if(!data)return;const store=new Store(logger);
    let stopped=0;const result=await new Sequence(store,32*1024*1024,160,30).run(98,[
        ()=>({output:Readable.from([data]),finished:new Promise(()=>{}),stop:async()=>{stopped++}}),source(data)
    ]);
    assert.equal(result.outcome,'fallback');assert.match(result.reason,/deadline/);assert.equal(stopped,1);
    assert.equal(result.sourceCleanupConfirmed,true);assert.equal(store.has(98),false);
});
test('deadline during a delayed factory reports cleanup unconfirmed and stops late producer',async t=>{
    const data=fixture(t);if(!data)return;const store=new Store(logger);
    let stopped=0;
    const result=await new Sequence(store,32*1024*1024,160,15).run(99,[
        ()=>new Promise(resolve=>setTimeout(()=>resolve({output:Readable.from([data]),finished:Promise.resolve(),stop:async()=>{stopped++}}),60)),
        source(data)
    ]);
    assert.equal(result.outcome,'fallback');assert.equal(result.sourceCleanupConfirmed,false);assert.equal(store.has(99),false);
    await new Promise(r=>setTimeout(r,100));assert.equal(stopped,1);
});
