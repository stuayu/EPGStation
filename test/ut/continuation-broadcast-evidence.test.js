'use strict';
const assert=require('node:assert/strict'),test=require('node:test'), {SVGProvider}=require('aribb24.js');
const {W,START,synth,sec,pmt}=require('../fixtures/r53-broadcast-ts.cjs');
const {collectBroadcastEvidence:collect}=require('../../dist/model/service/playback/ContinuationBroadcastEvidence');
const {projectCaptionEvidence:project,compareBroadcastInstants:compare, MeasuredPresentationRun:Run}=require('../../dist/model/service/playback/ContinuationCaptionProjection');
const read=(b,s,g)=>collect(b,s,g,11);
const frame=(id,pts90k)=>({id,pts90k});
const outputs=()=>[frame('a',0),frame('b',45000),frame('c',90000),frame('d',180000),frame('e',225000),frame('f',270000)];
function run(){return new Run(11,1,'a'.repeat(64),outputs());}
function marks(e,origin=90000,start=0,r=run()){
    const first=start?3:0;return {serviceId:e.serviceId,generation:e.generation,sourceSha256:e.sha256,run:r,firstFrame:first,
        source:[frame(first?'d':'a',origin),frame(first?'e':'b',(origin+45000)%W),frame(first?'f':'c',(origin+90000)%W)]};}
test('selected PMT only, bit-exact ARIB captions (also multipacket), both clocks, wrap and decoder-readable Japanese',()=>{
    for(const long of [false,true]){
        const s=synth({origin:W-20000,long}),e=read(s.bytes,1,0);
        const other=read(s.bytes,2,0);assert.equal(other.videoPid,300);assert.equal(other.captionPid,0x115);
        assert.equal(other.cues[0].pts33,29500);assert.notDeepEqual(other.cues[0].bytes,s.raw);assert.notEqual(other.clockCoverage,'bounded');
        assert.equal(e.cues.length,1);assert.equal(e.captionPid,0x114);assert.equal(e.videoPid,256);assert.equal(e.generation,0);
        assert.ok(e.coveredFromByte>0);assert.deepEqual(e.cues[0].bytes,s.raw);assert.equal(e.cues[0].pts33,25000);
        const el=()=>({setAttribute(){},appendChild(){}});
        const original=globalThis.document;try {globalThis.document={createElementNS:el,createTextNode:t=>t};
            assert.equal(new SVGProvider(e.cues[0].bytes,0.5).render({svg:el()}).textContent,'前'.repeat(long?100:1));
        }finally{if(original===undefined)delete globalThis.document;else globalThis.document=original;}
        assert.equal(e.clockCoverage,'bounded');assert.equal(e.clockSamples.length,2);
        const c=project(e,marks(e,W-20000))[0];assert.equal(c.media90k,45000);assert.ok(c.broadcast.earliestMs<=START+500 && START+500<c.broadcast.latestMs);
        assert.ok(c.broadcast.latestMs-c.broadcast.earliestMs>=900); // clock is not frame-precise
    }
});
test('wall-clock gap/overlap are independent of a continuous media timeline; missing/conflicting time is not manufactured',()=>{
    const shared=run();const get=(base,gen,media,extra={},r=shared)=>{const e=read(synth({base,...extra}).bytes,1,gen);return [e,project(e,marks(e,90000,media,r))[0]];};
    const [,old]=get(START,1,0);
    for(const [jump,want] of [[10000,'gap'],[-10000,'overlap'],[2000,'indeterminate']]){
        const [,fresh]=get(START+jump,2,180000);const d=compare(old,fresh);assert.equal(d.state,want);assert.ok(d.deltaMs.earliestMs<=jump-2000 && jump-2000<=d.deltaMs.latestMs);
    }
    const [,foreign]=get(START+10000,2,180000,{},run());assert.equal(compare(old,foreign).state,'unknown');
    const [,skipped]=get(START+10000,3,180000);assert.equal(compare(old,skipped).state,'unknown');
    for(const [extra,state] of [[{clock:'none'},'absent-or-insufficient'],[{clock:'one'},'absent-or-insufficient'],[{jumpMs:8000},'clock-jump']]){
        const [e,c]=get(START,1,0,extra);assert.equal(e.clockCoverage,state);assert.equal(c.media90k,45000);assert.equal(c.broadcast,null);assert.equal(compare(old,c).state,'unknown');
    }
});
test('corrupt PSI/PES, lost packets, truncated ranges and unavailable services fail closed',()=>{
    const s=synth({long:true});
    assert.throws(()=>read(s.bytes,3,0),/service missing/);
    assert.throws(()=>read(s.bytes.subarray(1),1,0),/alignment/);
    assert.throws(()=>read(Buffer.alloc(9*1024*1024),1,0),/range size/);
    assert.throws(()=>read(synth({ccBad:true}).bytes,1,0),/packet loss/);
    const alter=(pid,off)=>{const b=Buffer.from(s.bytes);for(let i=0;i<b.length;i+=188)if((b.readUInt16BE(i+1)&8191)===pid){b[i+off]^=1;break;}return b;};
    assert.throws(()=>read(alter(4096,17),1,0),/program table/);
    assert.throws(()=>read(alter(0x114,35),1,0),/corrupt B24/);
    const bits=Buffer.from(s.bytes);bits[bits.length-2*188+9]^=1;assert.throws(()=>read(bits,1,0),/invalid TDT/);
    const idx=Array.from({length:s.bytes.length/188},(_,i)=>i*188).find(o=>(s.bytes.readUInt16BE(o+1)&8191)===0x114);
    assert.throws(()=>read(s.bytes.subarray(0,idx+188),1,0),/incomplete caption/);
    assert.throws(()=>read(Buffer.concat([s.bytes,sec(4096,1,pmt(2))]),1,0),/unexpected service/);
});
test('missing/reordered/ambiguous or wrong-generation visual frame evidence never assigns a fabricated media instant',()=>{
    const e=read(synth().bytes,1,0),f=marks(e);
    for(const c of [{sourceSha256:'x'},{generation:4},{serviceId:2},{firstFrame:5},{source:[f.source[1],f.source[0],f.source[2]]},
      {run:new Run(12,1,'a'.repeat(64),outputs())},
      {run:new Run(11,1,'b'.repeat(64),outputs().map((x,i)=>({...x,pts90k:x.pts90k+(i?3600:0)})))}])assert.throws(()=>project(e,{...f,...c}));
    assert.throws(()=>new Run(11,1,'a'.repeat(64),[frame('a',0),frame('a',100)]));
    const missing=project(e,{...f,source:f.source.map(x=>({...x,pts90k:x.pts90k+50000}))})[0];assert.equal(missing.media90k,null);
});

test('transport or component change and discontinuity on a separate selected video PID invalidate scope; management/DRCS retained as packets only',()=>{
    const {pat,pkt}=require('../fixtures/r53-broadcast-ts.cjs'),s=synth();
    assert.throws(()=>read(Buffer.concat([s.bytes,sec(0,1,pat(2))]),1,0),/transport ID changed/);
    assert.throws(()=>read(Buffer.concat([s.bytes,sec(4096,1,pmt(1,0x1b))]),1,0),/program map changed/);
    const v=pkt(256,0,Buffer.alloc(0));v[3]=0x20;v[4]=183;v[5]=0x80;
    assert.throws(()=>read(Buffer.concat([synth({pcrPid:500}).bytes,v]),1,0),/discontinuity/);
    for(const extra of [{group:0},{group:2},{unitType:0x30}]){
        const fixture=synth(extra),e=read(fixture.bytes,1,0);assert.deepEqual(e.cues[0].bytes,fixture.raw);
        assert.equal(e.cues[0].kind,'packet-only');assert.equal(project(e,marks(e))[0].media90k,null);
    }
});
