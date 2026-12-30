'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const path=require('node:path');
const {loadClientTs}=require('../support/clientTsLoader');
const Reason=loadClientTs(path.resolve(__dirname,'../../client/src/util/RecordingReasonUtil.ts')).default;
test('連続した無データ再試行は1つの受信欠落区間として計算する',()=>{
    const a={sessionId:1,attemptNo:1,requestedAt:0,firstDataAt:100,endedAt:1000,closeReason:'transport-lost'};
    const b={sessionId:1,attemptNo:2,requestedAt:1100,endedAt:2000,closeReason:'reconnect-no-data'};
    const c={sessionId:2,attemptNo:1,requestedAt:2100,firstDataAt:3000,endedAt:4000};
    const gaps=Reason.getTransportGaps([c,b,a]);
    assert.deepEqual(gaps,[{startAt:1000,endAt:3000,reason:'transport-lost'}]);
    assert.equal(Reason.getGapDurationSeconds(gaps),2);
});
test('初回受信前の失敗は受信断ではなく、復帰しない区間の長さは不明',()=>{
    const a={sessionId:1,attemptNo:1,requestedAt:0,endedAt:10};
    const b={sessionId:1,attemptNo:2,requestedAt:20,firstDataAt:30,endedAt:40,errorCode:'EIO'};
    const c={sessionId:1,attemptNo:3,requestedAt:50,endedAt:60};
    assert.deepEqual(Reason.getTransportGaps([a,b,c]),[{startAt:40,reason:'EIO'}]);
    assert.equal(Reason.getGapDurationSeconds(Reason.getTransportGaps([a,b,c])),0);
    assert.deepEqual(Reason.getTransportGaps([a,b]),[]);
});
test('重複・逆順の受信時刻で負の欠落区間を表示しない',()=>{
    assert.deepEqual(Reason.getTransportGaps([
        {sessionId:1,attemptNo:1,requestedAt:0,firstDataAt:10,endedAt:100},
        {sessionId:1,attemptNo:2,requestedAt:50,firstDataAt:90,endedAt:200},
    ]),[]);
});
