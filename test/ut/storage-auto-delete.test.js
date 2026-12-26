'use strict';
require('reflect-metadata');
const assert=require('node:assert/strict');
const test=require('node:test');
const Model=require('../../dist/model/operator/storage/StorageManageModel').default;
const {isStorageDeletionCandidate}=require('../../dist/model/operator/storage/StorageDeletionPolicy');
const logger={getLogger:()=>({system:{info(){},warn(){},error(){}}})};
const candidate={id:7,isRecording:false,isProtected:false,recordingStatus:'completed',videoFiles:[{parentDirectoryName:'A',size:188,isExternalFile:false}]};
function harness(enabled=true){
    const config={recording:{storageAutoDeleteEnabled:enabled}};
    const calls={removed:[]};
    const activity={updatedAt:Date.now(),encodeRunningCount:0,encodeWaitingCount:0,liveStreamCount:0,recordedStreamCount:0,encodeRecordedIds:[]};
    let free=50*1024*1024;
    const model=new Model(logger,{getConfig:()=>config},{
        deleteForStorage:async(id,guard)=>{assert.equal(await guard(),true);calls.removed.push(id);free=101*1024*1024;},
    },{findOld:async skip=>skip.includes(candidate.id)?null:candidate},{dispatch:async()=>{}},
        {getPowerActivity:()=>activity},{findByStates:async()=>[]});
    const dirs=[{name:'A',path:'/test-only',limitThreshold:100,action:'remove'}];
    model.getFreeSize=async()=>free;
    return {model,dirs,calls,activity,config};
}
test('削除は保存先のremove指定が必要で、storageAutoDeleteEnabled: falseで止まる',async()=>{
    const a=harness(false);await a.model.check(a.dirs);assert.deepEqual(a.calls.removed,[]);
    const b=harness();b.dirs[0].action='none';await b.model.check(b.dirs);assert.deepEqual(b.calls.removed,[]);
    const c=harness(undefined);await c.model.check(c.dirs);assert.deepEqual(c.calls.removed,[7]);
});
test('対象以外の活動では止めず、対象自身のエンコード中は削除しない',async()=>{
    const busy=harness();busy.activity.recordedStreamCount=1;busy.activity.encodeWaitingCount=1;busy.activity.updatedAt=0;
    await busy.model.check(busy.dirs);assert.deepEqual(busy.calls.removed,[7]);
    const target=harness();target.activity.encodeRecordedIds=[7];
    await target.model.check(target.dirs);assert.deepEqual(target.calls.removed,[]);
});
test('候補は保護、録画中、保全中の録画だけを除く (main と同じ)',()=>{
    assert.equal(isStorageDeletionCandidate(candidate),true);
    for(const c of [
        {...candidate,recordingStatus:'partial'},{...candidate,recordingStatus:'failed'},{...candidate,videoFiles:[]},
        {...candidate,videoFiles:[...candidate.videoFiles,{parentDirectoryName:'B',size:188}]},
    ]) assert.equal(isStorageDeletionCandidate(c),true);
    for(const c of [
        null,{...candidate,isProtected:true},{...candidate,isRecording:true},
        {...candidate,endReason:'storage-segmented'},{...candidate,endReason:'storage-publish-failed'},
    ]) assert.equal(isStorageDeletionCandidate(c),false);
});
