'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {buildContinuationPlaybackQueue:build,decideFragmentAdvance:advance}=require('../../dist/util/ContinuationPlaybackQueue');
const closed=n=>({segmentNo:n,state:'closed',observedSize:376});
test('queue retains gaps, unconfirmed or unavailable entries and distinguishes primary candidate',()=>{
    assert.deepEqual(build([closed(4),closed(2)],true),[
        {segmentNo:1,eligible:true},{segmentNo:2,eligible:true},{segmentNo:3,eligible:false},{segmentNo:4,eligible:true}]);
    for(const item of [{...closed(2),state:'opened'},{...closed(2),inspection:'missing'},{...closed(2),inspection:'unavailable'},{...closed(2),observedSize:187}]){
        assert.equal(build([item],false)[1].eligible,false);
    }
    for(const items of [[],[closed(2),closed(2)],[closed(1)],[closed(9)],[{state:'closed'}]]) assert.deepEqual(build(items,true),[]);
});
test('automatic advance requires real end and never crosses unknown ordinal or failed playback',()=>{
    const q=build([closed(2),{...closed(3),state:'opened'},closed(4)],true);
    assert.deepEqual(advance(q,1,true,true,false),{kind:'next',segmentNo:2});
    assert.deepEqual(advance(q,2,true,true,false),{kind:'blocked'});
    assert.deepEqual(advance(q,4,true,true,false),{kind:'finished'});
    for(const args of [[false,true,false],[true,false,false],[true,true,true]]) assert.deepEqual(advance(q,1,...args),{kind:'stopped'});
    assert.deepEqual(advance(q,3,true,true,false),{kind:'stopped'});
});
