'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const test=require('node:test');
const {MirakurunRecordingStub,sendContinuous}=require('../support/MirakurunRecordingStub');
const {RecorderHarness}=require('../support/RecorderHarness');
const {recordingCapacityLeases}=require('../../dist/model/operator/recording/RecordingCapacityLease');

async function waitFor(predicate,ms=8000,describe=()=>''){
    const deadline=Date.now()+ms;
    while(Date.now()<deadline){
        if(await predicate())return;
        await new Promise(r=>setTimeout(r,10));
    }
    throw Error('continuation wait timeout '+describe());
}
async function fixture(t,opts={},program=false){
    const now=Math.floor(Date.now()/1000)*1000-1000;
    const eid=123;
    const {presentEvent,pat,pmt}=require('../support/ts-identity-fixture');
    const prefix=program?Buffer.concat([presentEvent(0,3,12345,eid,now),pat(12345,3),pmt(12345)]):undefined;
    const stub=new MirakurunRecordingStub([sendContinuous(20,{conn:1,prefix}),sendContinuous(20,{conn:2,prefix})]);
    const h=new RecorderHarness(stub,{recording:{storageContinuationEnabled:true,storageContinuationDirectory:'backup',
        storageFallbackMarginMB:0,reconnectInitialDelayMs:100,reconnectJitterPercent:0,...opts}});
    await h.start();t.after(()=>h.cleanup());
    const root=path.join(h.tempDir,'backup');
    await fs.mkdir(root);await fs.writeFile(path.join(root,'.mounted'),'marker');
    h.recorder.config.recorded=[{name:'backup',path:root,mountMarker:'.mounted'}];
    h.recorder.setTimer({id:99311,programId:program?1234500000+eid:null,channelId:12345,channelType:'GR',channel:'test',
        startAt:now,endAt:now+15000,isTimeSpecified:!program,isConflict:false,isFollowingSchedule:false,
        isEventRelay:false,allowEndLack:false,isSkip:false,isOverlap:false,name:program?'Test event':null,halfWidthName:program?'Test event':null},true);
    await waitFor(()=>h.events.start.length===1);
    const primary=h.recorder.videoFileFullPath;
    await waitFor(async()=> (await fs.stat(primary)).size>0);
    return {h,stub,root,primary};
}
const supported={skip:process.platform==='win32'};
test('書込み障害後のTSを別ファイルに保全し、元TSとDBを保持する（別devを模擬）',supported,async t=>{
    const {h,stub,root,primary}=await fixture(t);
    const rec=h.recorder;
    const realDev=(await fs.stat(root)).dev;
    // 別物理filesystemを用意できない環境なので初回device記録値のみを模擬する。
    rec.primaryStorageDevice=realDev+1;
    rec.recFile.destroy(Object.assign(Error('injected disk full'),{code:'ENOSPC'}));
    await waitFor(()=>rec.continuationFile!==null,8000,()=>JSON.stringify({
        intent:rec.storageSegmentIntent, isFinishing:rec.isFinishing, recordedId:rec.recordedId,
        hasSession:!!rec.upstreamSession,
        state:h.recordingSessions[0]?.state,endReason:h.recorded[0]?.endReason,
        attempts:h.recordingAttempts.map(a=>({reason:a.endReason,bytes:a.bytesReceived})),
        millisecondsToEnd:rec.reserve.endAt-Date.now(),
    }));
    const segment=rec.continuationFile;
    const oldSize=(await fs.stat(primary)).size;
    await waitFor(async()=> (await fs.stat(segment.filePath)).size>=188);
    const manifest=JSON.parse(await fs.readFile(path.join(segment.directory,'manifest.json'),'utf8'));
    assert.equal(manifest.primaryPath,primary);
    assert.equal(manifest.failureCode,'ENOSPC');
    assert.equal(manifest.coverage,'partial');
    assert.equal(h.recorded[0].endReason,'storage-segmented');
    assert.equal(h.recorded[0].isRecording,true);
    assert.equal(h.continuationIndexes[0].state,'opened');
    h.recordingStreamCreator.closeStream(rec.stream,'scheduled-end');
    await waitFor(()=>h.recordingSessions[0].state==='FINISHED');
    assert.equal(h.recorded[0].recordingStatus,'partial');
    assert.equal(h.recorded[0].endReason,'storage-segmented');
    assert.equal(h.recordingSessions[0].endReason,'storage-segmented');
    assert.equal(h.videoFiles.length,1);
    assert.equal(h.events.failed.length,0);
    assert.equal(h.events.finish.length,1);
    assert.equal(h.recordingAttempts[1].fileOffsetStart,null);
    assert.equal(h.recordingAttempts[1].fileOffsetEnd,null);
    assert.equal((await fs.stat(primary)).size,oldSize);
    const bytes=await fs.readFile(segment.filePath);
    assert.ok(bytes.length>0);assert.equal(bytes.length%188,0);
    assert.equal(bytes[0],0x47);
    const finished=JSON.parse(await fs.readFile(path.join(segment.directory,'finished.json'),'utf8'));
    assert.equal(finished.observedFileSize,bytes.length);
    assert.equal(h.continuationIndexes[0].state,'closed');
    assert.equal(h.continuationIndexes[0].size,bytes.length);
    assert.equal(recordingCapacityLeases.reservedBytes('device:'+realDev),0);
    assert.equal(stub.requests.filter(r=>r.url.includes('/stream')).length,2);
});
test('同一filesystemの候補は拒否し、元TSを保持して失敗にする',supported,async t=>{
    const {h,root,primary}=await fixture(t);
    assert.equal(h.recorder.primaryStorageDevice,(await fs.stat(root)).dev);
    h.recorder.recFile.destroy(Object.assign(Error('injected EIO'),{code:'EIO'}));
    await waitFor(()=>h.recordingSessions[0].state==='FINISHED');
    assert.equal(h.recorded[0].recordingStatus,'failed');
    assert.equal(h.recorded[0].endReason,'write-error');
    assert.equal(h.recorder.continuationFile,null);
    assert.deepEqual(await fs.readdir(root),['.mounted']);
    assert.ok((await fs.stat(primary)).size>0);
});
test('継続先でも書込み障害が起きたら三度目の録画は開始しない',supported,async t=>{
    const {h,stub,root,primary}=await fixture(t);
    h.recorder.primaryStorageDevice=(await fs.stat(root)).dev+1;
    const fault=Object.assign(Error('fixture same EIO across different sinks'),{code:'EIO'});
    h.recorder.recFile.destroy(fault);
    await waitFor(()=>h.recorder.continuationFile!==null&&h.recorder.stream!==null&&h.recordingAttempts.length===2);
    const file=h.recorder.continuationFile.filePath;
    await waitFor(async()=> (await fs.stat(file)).size>0);
    h.recorder.recFile.destroy(fault); // Same Error object but a DIFFERENT writer: still terminal.
    await waitFor(()=>h.recordingSessions[0].state==='FINISHED');
    assert.equal(h.recorded[0].recordingStatus,'failed');
    assert.equal(h.recorded[0].endReason,'storage-segmented');
    assert.ok((await fs.stat(primary)).size>0);
    assert.ok((await fs.stat(file)).size>0);
    assert.equal(stub.requests.filter(r=>r.url.includes('/stream')).length,2);
});

test('DB plan failure creates no continuation directory and preserves primary TS',supported,async t=>{
    const {h,root,primary}=await fixture(t);
    h.recorder.primaryStorageDevice=(await fs.stat(root)).dev+1;
    h.recorder.recordedDB.planRecordingContinuation=async()=>{throw Error('DB offline');};
    h.recorder.recFile.destroy(Object.assign(Error('injected ENOSPC'),{code:'ENOSPC'}));
    await waitFor(()=>h.recordingSessions[0].state==='FINISHED');
    assert.equal(h.recorded[0].recordingStatus,'failed');
    assert.deepEqual(await fs.readdir(root),['.mounted']);
    assert.ok((await fs.stat(primary)).size>0);
});

for(const mode of ['service','program','wrong-program']) test('startup continuation preserves earlier TS ('+mode+')',supported,async t=>{
    const program=mode!=='service';
    const {h,root,primary}=await fixture(t,{storageContinuationRestartEnabled:true,storageContinuationProgramRestartEnabled:program},program);
    const first=h.recorder;
    first.primaryStorageDevice=(await fs.stat(root)).dev+1;
    first.recFile.destroy(Object.assign(Error('primary EIO'),{code:'EIO'}));
    await waitFor(()=>first.continuationFile!==null&&h.recordingAttempts.length===2);
    const old=first.continuationFile.filePath;
    await waitFor(async()=> (await fs.stat(old)).size>0);
    await first.shutdown();
    await first.recordingSink.waitForClose();
    const savedPrimary=await fs.readFile(primary),savedOld=await fs.readFile(old);
    const previous=h.continuationIndexes[0];
    assert.equal(previous.state,'opened');
    const reserve={...first.reserve};
    const session=h.recordingSessions[0];
    const recorded=h.recorded[0];
    const video=h.videoFiles[0];
    recorded.videoFiles=[video];
    const {pat,pmt,sdt,presentEvent}=require('../support/ts-identity-fixture');
    const proof=program?[presentEvent(0,3,12345,mode==='wrong-program'?124:123,reserve.startAt)]:[];
    const nextStub=new MirakurunRecordingStub([sendContinuous(10,{prefix:Buffer.concat([...proof,pat(12345,3),pmt(12345),sdt(0,3)])})]);
    const next=new RecorderHarness(nextStub,{recording:{storageContinuationEnabled:true,storageContinuationRestartEnabled:true,storageContinuationProgramRestartEnabled:program,storageContinuationDirectory:'backup',storageFallbackMarginMB:0}});
    await next.start();t.after(()=>next.cleanup());
    next.recorder.config.recorded=[{name:video.parentDirectoryName,path:h.tempDir},{name:'backup',path:root,mountMarker:'.mounted'}];
    next.recorder.recordedDB=h.recordedDB;
    next.recorder.recordingSessionDB=h.recordingSessionDB;
    next.recorder.sessionTracker.db=h.recordingSessionDB;
    next.recorder.videoFileDB=h.recorder.videoFileDB;
    next.recorder.recordingUtil=h.recorder.recordingUtil;
    next.recorder.reserveDB={findId:async()=>reserve,updateFollowingSchedule:async()=>{}};
    const Manager=require('../../dist/model/operator/recording/RecordingManageModel').default;
    const manager=Object.create(Manager.prototype);
    Object.assign(manager,{log:first.log,config:next.recorder.config,provider:async()=>next.recorder,
        recordedDB:{...h.recordedDB,findAll:async()=>[[recorded],1]},recordingSessionDB:h.recordingSessionDB,
        reserveDB:{findId:async()=>reserve,findLists:async()=>[reserve]},recordingUtil:h.recordingUtil,
        recordingEvent:h.recordingEvent,recordingIndex:{}});
    await manager.cleanup();await manager.setupStartupTimers();
    assert.equal(manager.recordingIndex[reserve.id],next.recorder);
    await waitFor(()=>next.recorder.continuationFile!==null);
    const segment=next.recorder.continuationFile;
    assert.equal(segment.plan.segmentNo,3);
    assert.equal(path.basename(segment.filePath),'segment-0003.ts');
    if(mode==='wrong-program'){
        await new Promise(r=>setTimeout(r,80));
        assert.equal((await fs.stat(segment.filePath)).size,0);
        next.recordingStreamCreator.closeStream(next.recorder.stream,'scheduled-end');
        await waitFor(()=>session.state==='FINISHED');
        assert.equal(h.continuationIndexes[1].state,'opened');
        assert.equal((await fs.stat(segment.filePath)).size,0);
        assert.deepEqual(await fs.readFile(primary),savedPrimary);
        assert.deepEqual(await fs.readFile(old),savedOld);
        return;
    }
    await waitFor(async()=> (await fs.stat(segment.filePath)).size>=2*188);
    next.recordingStreamCreator.closeStream(next.recorder.stream,'scheduled-end');
    await waitFor(()=>session.state==='FINISHED');
    assert.equal(h.continuationIndexes[0].state,'opened');
    assert.equal(h.continuationIndexes[1].state,'closed');
    assert.equal(recorded.endReason,'storage-segmented');
    assert.deepEqual(await fs.readFile(primary),savedPrimary);
    assert.deepEqual(await fs.readFile(old),savedOld);
    assert.equal(h.videoFiles.length,1);
});

test('storage failure observed during the interval before writer error event retains the cause and recovers once',supported,async t=>{
    const {h,root,primary}=await fixture(t),r=h.recorder;
    r.primaryStorageDevice=(await fs.stat(root)).dev+1;
    const error=Object.assign(new Error('fixture writer failed'),{code:'ENOSPC'});
    const recoveryErrors=[], original=r.openStorageContinuation.bind(r);
    r.openStorageContinuation=async(err,session)=>{recoveryErrors.push(err);return original(err,session);};
    r.recFile.destroy(error);
    // Node marks the writer destroyed/errored immediately, but dispatches 'error' later.
    // Deliver synthetic TS at exactly that point (instead of relying on OS event scheduling).
    r.stream.emit('data',require('../support/MirakurunRecordingStub').tsPackets(4));
    await waitFor(()=>r.continuationFile!==null || h.recordingSessions[0]?.state==='FINISHED');
    assert.deepEqual(recoveryErrors.map(e=>[e.code,e.message]),[['ENOSPC','fixture writer failed']]);
    assert.ok(r.continuationFile,'original file failure must not cancel its own recovery');
    await waitFor(()=>h.recordingAttempts.length===2 && r.stream!==null);
    h.recordingStreamCreator.closeStream(r.stream,'scheduled-end');
    await waitFor(()=>h.recordingSessions[0].state==='FINISHED');
    assert.equal(h.recorded[0].endReason,'storage-segmented');assert.equal(h.continuationIndexes.length,1);
    assert.ok((await fs.stat(primary)).size>0);assert.equal(h.events.failed.length,0);
});
