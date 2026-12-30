'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {canResumeSegmentedReservation:can,resumeEventIdentity}=require('../../dist/model/operator/recording/SegmentedResumePolicy');
test('program resume is separately opt-in; rejects changed identity, time, cancellation or program stream', {skip:process.platform==='win32'},()=>{
    const reserve={id:1,channelId:200001,programId:20000100123,startAt:100000,endAt:200000,isTimeSpecified:false};
    const recorded={id:2,channelId:reserve.channelId,programId:reserve.programId,isRecording:true};
    const session={reserveId:1,recordedId:2,channelId:reserve.channelId,programId:reserve.programId,scheduledStartAt:100000,scheduledEndAt:200000,isTimeSpecified:false};
    const config={recording:{storageContinuationEnabled:true,storageContinuationRestartEnabled:true}};
    assert.equal(can(reserve,recorded,session,config,150000),false);
    config.recording.storageContinuationProgramRestartEnabled=true;
    assert.equal(can(reserve,recorded,session,config,150000),true);
    assert.deepEqual(resumeEventIdentity(reserve),{eventId:123,startAt:100000});
    for(const changes of [{programId:20000100124},{channelId:200002},{endAt:200001},{startAt:99000},{isSkip:true},{isOverlap:true},{isTimeSpecified:true}])
        assert.equal(can({...reserve,...changes},recorded,session,config,150000),false);
    assert.equal(can(reserve,recorded,session,config,200000),false);
    assert.equal(can(reserve,recorded,session,{recording:{...config.recording,programStreamMode:'program'}},150000),false);
});
