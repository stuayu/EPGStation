'use strict';
require("reflect-metadata");
const test=require('node:test'),assert=require('node:assert/strict');
const {selectObservedFrame}=require('../../dist/model/service/playback/ContinuationSeekEvidence');
test('exact successor tick belongs to the new observed frame despite rounding overlap; holes and EOF are not extrapolated',()=>{
    const r=[{pts:100,duration:12},{pts:110,duration:9},{pts:121,duration:10}];
    assert.deepEqual([99,100,109,110,111,118,119,120,121,130,131].map(t=>selectObservedFrame(r,t)),[-1,0,0,1,1,1,-1,-1,2,2,-1]);
    assert.equal(selectObservedFrame([],0),-1);assert.equal(selectObservedFrame(r,NaN),-1);
});
