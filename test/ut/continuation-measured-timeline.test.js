'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {buildMeasuredTimeline:build,resolveMeasuredSeek:seek,measuredPlaybackPosition:position,matchesMeasuredSeek:matches}=require('../../dist/util/ContinuationMeasuredTimeline');
const q=(...items)=>items.map((eligible,i)=>({segmentNo:i+1,eligible}));
test('only contiguous measured prefix is included; unknown duration never becomes zero',()=>{
    const t=build(q(true,true,false,true),{1:6,2:4,4:8});
    assert.deepEqual(t,{ranges:[{segmentNo:1,startSec:0,endSec:6,durationSec:6},{segmentNo:2,startSec:6,endSec:10,durationSec:4}],totalSec:10,complete:false});
    assert.equal(build(q(true,true,true),{1:6,3:8}).totalSec,6);
    assert.equal(build(q(false,true,true),{2:4,3:8}).totalSec,12);
    assert.equal(build(q(false,true,true),{2:4,3:8}).complete,false);
    assert.equal(build(q(true,true),{1:6,2:4}).complete,true);
    assert.equal(build(q(true,true),{1:NaN,2:4}).totalSec,0);
    assert.equal(build(q(true,true),{1:Infinity,2:4}).totalSec,0);
    assert.equal(build(q(true,true),{1:0,2:4}).totalSec,0);
    assert.equal(build(q(true,true),{1:864000,2:4}).totalSec,0);
    assert.equal(build([{segmentNo:1,eligible:true},{segmentNo:3,eligible:true}],{1:6,3:8}).totalSec,0);
});
test('seek maps half-open media intervals without crossing unknown tail',()=>{
    const t=build(q(true,true,false,true),{1:6,2:4,4:8});
    assert.deepEqual(seek(t,0),{segmentNo:1,offsetSec:0,durationSec:6});
    assert.deepEqual(seek(t,6),{segmentNo:2,offsetSec:0,durationSec:4});
    assert.deepEqual(seek(t,8),{segmentNo:2,offsetSec:2,durationSec:4});
    for(const n of [-1,10,12,NaN,Infinity])assert.equal(seek(t,n),null);
    assert.equal(position(t,2,2),8);assert.equal(position(t,4,1),null);
    assert.equal(position(t,2,5),null);assert.equal(position(t,2,4.1),10);
    assert.equal(matches(4.1,4,2),true);
    assert.equal(matches(3,4,2),false);
    assert.equal(matches(4,4,4),false);
    assert.equal(matches(Infinity,4,1),false);
});

test('timeline origin remains fixed when the primary candidate is revoked',()=>{
    assert.equal(build(q(false,true,true),{1:6,2:4,3:8},1).totalSec,0);
    assert.equal(build(q(false,true,true),{2:4,3:8},2).totalSec,12);
    assert.equal(build(q(true,false,true),{1:6,2:4,3:8},1).totalSec,6);
});
test('buffer extent is not file duration; seek completion requires decoded, paused target',()=>{
    const {observedFragmentDuration:observed,reachedMeasuredSeek:reached}=require('../../dist/util/ContinuationMeasuredTimeline');
    assert.equal(observed(5,null,false),null);
    assert.equal(observed(5,60,false),null);
    assert.equal(observed(60,60.1,false),60);
    assert.equal(observed(60,null,true),60);
    assert.equal(observed(Infinity,60,true),null);
    assert.equal(reached(3,3.05,false,true,2),true);
    assert.equal(reached(3,3,true,true,4),false);
    assert.equal(reached(3,3,false,false,4),false);
    assert.equal(reached(3,3,false,true,1),false);
    assert.equal(reached(3,0,false,true,4),false);
});
