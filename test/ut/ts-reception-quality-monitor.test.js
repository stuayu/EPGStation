'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Monitor = require('../../dist/model/operator/recording/TsReceptionQualityMonitor').default;
const {resolveRecordingReconnectConfig}=require('../../dist/model/operator/recording/RecordingStreamEndPolicy');
const {resolveRecordingStatus}=require('../../dist/util/RecordingResult');
const packet=(pid=100,tei=false,scrambling=false,control=1)=>{
    const b=Buffer.alloc(188,0xff);
    b[0]=0x47;b[1]=((pid>>8)&31)|(tei?128:0);b[2]=pid&255;b[3]=(control<<4)|(scrambling?128:0);
    return b;
};
test('two populated windows are required, null PID and adaptation-only do not affect counts',()=>{
    const m=new Monitor(50,4);
    const bad=Buffer.concat([packet(100,true),packet(100,false,true),packet(),packet()]);
    assert.equal(m.observe(bad),false);
    assert.equal(m.observe(Buffer.concat([packet(8191,true,true),packet(100,true,true,2)])),false);
    assert.equal(m.observe(bad),true);
    assert.equal(m.observe(Buffer.concat([packet(),packet(),packet(),packet()])),false);
    assert.equal(m.observe(bad),false);
    assert.equal(m.observe(bad),true);
});
test('quality reconnect is opt-in and quality interruption is partial',()=>{
    assert.equal(resolveRecordingReconnectConfig({}).qualityErrorPercent,0);
    assert.equal(resolveRecordingReconnectConfig({streamQualityErrorPercent:101}).qualityErrorPercent,0);
    assert.equal(resolveRecordingReconnectConfig({streamQualityErrorPercent:25}).qualityErrorPercent,25);
    assert.equal(resolveRecordingStatus({closeReasons:['quality-degraded','scheduled-end']}),'partial');
});
