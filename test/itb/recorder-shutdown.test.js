'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { MirakurunRecordingStub, sendAndHold } = require('../support/MirakurunRecordingStub');
const { RecorderHarness } = require('../support/RecorderHarness');
const RecordingManageModel = require('../../dist/model/operator/recording/RecordingManageModel').default;
const { createOperatorShutdownHandler } = require('../../dist/util/OperatorShutdown');

const waitFor = async predicate => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
        if (predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('timed out waiting for recorder state');
};

test('SIGTERM shutdown waits for sink finish, records process-shutdown, and emits no recording failure', async t => {
    const stub = new MirakurunRecordingStub([sendAndHold(20)]);
    const harness = new RecorderHarness(stub);
    await harness.start();
    t.after(() => harness.cleanup());

    const now = Date.now();
    harness.recorder.setTimer(
        {
            id: 99301,
            programId: null,
            channelId: 12345,
            channelType: 'GR',
            channel: 'test',
            startAt: now,
            endAt: now + 10_000,
            isTimeSpecified: true,
            isConflict: false,
            isFollowingSchedule: false,
            isEventRelay: false,
            allowEndLack: false,
            isSkip: false,
            isOverlap: false,
            name: null,
            halfWidthName: null,
        },
        true,
    );
    await waitFor(() => harness.events.start.length === 1);

    const sink = harness.recorder.recordingSink;
    const originalFinish = sink.finish.bind(sink);
    let finishCompleted = false;
    let closeReasonDuringFinish;
    sink.finish = async (...args) => {
        await new Promise(resolve => setTimeout(resolve, 60));
        closeReasonDuringFinish = harness.recordingAttempts[0].closeReason;
        await originalFinish(...args);
        finishCompleted = true;
    };

    const manager = Object.create(RecordingManageModel.prototype);
    manager.recordingIndex = { 99301: harness.recorder };
    const dispatchedSignals = [];
    const exits = [];
    const errors = [];
    const shutdownHandler = createOperatorShutdownHandler(
        async signal => {
            dispatchedSignals.push(signal);
            await manager.shutdown();
        },
        code => exits.push(code),
        error => errors.push(error),
    );
    await shutdownHandler('SIGTERM');

    assert.deepEqual(dispatchedSignals, ['SIGTERM']);
    assert.deepEqual(exits, [0]);
    assert.deepEqual(errors, []);
    assert.equal(finishCompleted, true);
    assert.equal(closeReasonDuringFinish, null);
    assert.equal(harness.recordingAttempts.length, 1);
    assert.equal(harness.recordingAttempts[0].closeReason, 'process-shutdown');
    assert.equal(harness.recordingAttempts[0].endedAt > 0, true);
    assert.equal(harness.recordingSessions[0].state, 'RECORDING');
    assert.equal(harness.events.failed.length, 0);
    const [fileName] = await fs.promises.readdir(harness.tempDir);
    const file = await fs.promises.readFile(`${harness.tempDir}/${fileName}`);
    assert.equal(file.length % 188, 0);
});

test('録画終了時のflush失敗をfailedとして通知し、録画原本を保持する',async t=>{
    const stub=new MirakurunRecordingStub([sendAndHold(20)]);
    const harness=new RecorderHarness(stub);
    await harness.start();t.after(()=>harness.cleanup());
    const now=Date.now();
    harness.recorder.setTimer({id:99302,programId:null,channelId:12345,channelType:'GR',channel:'test',
        startAt:now,endAt:now+10000,isTimeSpecified:true,isConflict:false,isFollowingSchedule:false,
        isEventRelay:false,allowEndLack:false,isSkip:false,isOverlap:false,name:null,halfWidthName:null},true);
    await waitFor(()=>harness.events.start.length===1);
    const file=harness.recorder.videoFileFullPath;
    const sink=harness.recorder.recordingSink;
    const finish=sink.finish.bind(sink);
    sink.finish=async()=>{await finish();throw Object.assign(Error('injected EIO'),{code:'EIO'});};
    harness.recordingStreamCreator.closeStream(harness.recorder.stream,'scheduled-end');
    await waitFor(()=>harness.recordingSessions[0].state==='FINISHED');
    assert.equal(harness.recordingSessions[0].resultStatus,'failed');
    assert.equal(harness.recordingSessions[0].endReason,'write-error');
    assert.equal(harness.recorded[0].recordingStatus,'failed');
    assert.equal(harness.events.finish.length,0);
    assert.equal(harness.events.failed.length,1);
    assert.ok((await fs.promises.stat(file)).size>0);
});

test('録画開始時のENOSPCで別保存先へ切り替え、TSを正常に保存する',async t=>{
    const stub=new MirakurunRecordingStub([sendAndHold(20)]);
    const harness=new RecorderHarness(stub);
    await harness.start();t.after(()=>harness.cleanup());
    const path=require('node:path');
    const first=path.join(harness.tempDir,'first'),second=path.join(harness.tempDir,'second');
    await fs.promises.mkdir(first);await fs.promises.mkdir(second);
    const seen=[];
    harness.recorder.recordingUtil.getRecPath=async(_r,_tmp,_reserveFile,excluded)=>{
        seen.push([...excluded]);
        const dir=excluded.has(first)?second:first;
        return {parendDir:{name:dir,path:dir},subDir:'',fileName:'record.ts',fullPath:path.join(dir,'record.ts')};
    };
    const open=fs.promises.open.bind(fs.promises);
    t.mock.method(fs.promises,'open',async(p,...args)=>{
        if(p===path.join(first,'record.ts'))throw Object.assign(Error('disk full'),{code:'ENOSPC'});
        return open(p,...args);
    });
    const now=Date.now();
    harness.recorder.setTimer({id:99303,programId:null,channelId:12345,channelType:'GR',channel:'test',
        startAt:now,endAt:now+10000,isTimeSpecified:true,isConflict:false,isFollowingSchedule:false,
        isEventRelay:false,allowEndLack:false,isSkip:false,isOverlap:false,name:null,halfWidthName:null},true);
    await waitFor(()=>harness.events.start.length===1);
    harness.recordingStreamCreator.closeStream(harness.recorder.stream,'scheduled-end');
    await waitFor(()=>harness.recordingSessions[0].state==='FINISHED');
    assert.deepEqual(seen,[[],[first]]);
    assert.equal(harness.recordingSessions[0].resultStatus,'completed');
    assert.equal(harness.videoFiles[0].parentDirectoryName,second);
    assert.equal(harness.events.start.length,1);
    assert.equal(harness.events.failed.length,0);
    assert.ok((await fs.promises.stat(path.join(second,'record.ts'))).size>0);
    await assert.rejects(fs.promises.stat(path.join(first,'record.ts')),{code:'ENOENT'});
});

test('予約した空ファイルは保存先の切替で片付け、次の保存先だけに録画する',async t=>{
    const stub=new MirakurunRecordingStub([sendAndHold(20)]);
    const harness=new RecorderHarness(stub);
    await harness.start();t.after(()=>harness.cleanup());
    const path=require('node:path');
    const first=path.join(harness.tempDir,'first'),second=path.join(harness.tempDir,'second');
    await fs.promises.mkdir(first);await fs.promises.mkdir(second);
    harness.recorder.recordingUtil.getRecPath=async(_r,_tmp,reserveFile,excluded)=>{
        assert.equal(reserveFile,true);
        const dir=excluded.has(first)?second:first;
        const fullPath=path.join(dir,'record.ts');
        await fs.promises.writeFile(fullPath,'',{flag:'wx'});
        return {parendDir:{name:dir,path:dir},subDir:'',fileName:'record.ts',fullPath};
    };
    const open=fs.promises.open.bind(fs.promises);
    t.mock.method(fs.promises,'open',async(p,flags,...args)=>{
        if(p===path.join(first,'record.ts')&&flags==='a')throw Object.assign(Error('disk full'),{code:'ENOSPC'});
        return open(p,flags,...args);
    });
    const now=Date.now();
    harness.recorder.setTimer({id:99310,programId:null,channelId:12345,channelType:'GR',channel:'test',
        startAt:now,endAt:now+10000,isTimeSpecified:true,isConflict:false,isFollowingSchedule:false,
        isEventRelay:false,allowEndLack:false,isSkip:false,isOverlap:false,name:null,halfWidthName:null},true);
    await waitFor(()=>harness.events.start.length===1);
    await assert.rejects(fs.promises.stat(path.join(first,'record.ts')),{code:'ENOENT'});
    harness.recordingStreamCreator.closeStream(harness.recorder.stream,'scheduled-end');
    await waitFor(()=>harness.recordingSessions[0].state==='FINISHED');
    assert.ok((await fs.promises.stat(path.join(second,'record.ts'))).size>0);
});

test('一時録画先からNASへ移動失敗しても原本を保留し、移動中は録画フラグを維持する',async t=>{
    const stub=new MirakurunRecordingStub([sendAndHold(20)]);
    const harness=new RecorderHarness(stub);
    await harness.start();t.after(()=>harness.cleanup());
    const path=require('node:path');
    const tmp=path.join(harness.tempDir,'record.ts');
    harness.recorder.config.recordedTmp=harness.tempDir;
    harness.recorder.recordingUtil.getRecPath=async()=>({parendDir:{name:'tmp',path:harness.tempDir},subDir:'',fileName:'record.ts',fullPath:tmp});
    harness.recorder.recordingUtil.movingFromTmp=async()=>{
        assert.equal(harness.recorded[0].isRecording,true);
        assert.equal(harness.recorder.getPowerState(),'recording');
        assert.ok((await fs.promises.stat(tmp)).size>0);
        throw Object.assign(Error('NAS offline'),{code:'EIO'});
    };
    const now=Date.now();
    harness.recorder.setTimer({id:99304,programId:null,channelId:12345,channelType:'GR',channel:'test',
        startAt:now,endAt:now+10000,isTimeSpecified:true,isConflict:false,isFollowingSchedule:false,
        isEventRelay:false,allowEndLack:false,isSkip:false,isOverlap:false,name:null,halfWidthName:null},true);
    await waitFor(()=>harness.events.start.length===1);
    harness.recordingStreamCreator.closeStream(harness.recorder.stream,'scheduled-end');
    await waitFor(()=>harness.recordingSessions[0].state==='FINISHED');
    assert.equal(harness.recorded[0].isRecording,false);
    assert.equal(harness.recorded[0].recordingStatus,'completed');
    assert.equal(harness.recorded[0].endReason,'storage-publish-failed');
    assert.equal(harness.recordingSessions[0].endReason,'storage-publish-failed');
    assert.equal(harness.events.finish.length,1);
    assert.equal(harness.events.failed.length,0);
    assert.equal(harness.videoFiles[0].parentDirectoryName,'tmp');
    assert.ok((await fs.promises.stat(tmp)).size>0);
});

test('容量リースは録画中・番組延長中に維持し、ファイルcloseで解放する',async t=>{
    const {recordingCapacityLeases}=require('../../dist/model/operator/recording/RecordingCapacityLease');
    const stub=new MirakurunRecordingStub([sendAndHold(20)]);
    const harness=new RecorderHarness(stub,{recording:{storageCapacityLeaseEnabled:true,storageFallbackBitrateMbps:8,storageFallbackMarginMB:0}});
    await harness.start();t.after(()=>harness.cleanup());
    const now=Date.now(),reserve={id:99305,programId:null,channelId:12345,channelType:'GR',channel:'test',
        startAt:now,endAt:now+10000,isTimeSpecified:true,isConflict:false,isFollowingSchedule:false,
        isEventRelay:false,allowEndLack:false,isSkip:false,isOverlap:false,name:null,halfWidthName:null};
    harness.recorder.setTimer(reserve,true);
    await waitFor(()=>harness.events.start.length===1);
    const lease=harness.recorder.capacityLease;assert.ok(lease);
    const before=recordingCapacityLeases.reservedBytes(lease.key);assert.equal(before,10000000);
    await harness.recorder.update({...reserve,endAt:now+20000},true);
    assert.equal(recordingCapacityLeases.reservedBytes(lease.key),20000000);
    harness.recordingStreamCreator.closeStream(harness.recorder.stream,'scheduled-end');
    await waitFor(()=>harness.recordingSessions[0].state==='FINISHED'&&harness.recorder.capacityLease===null);
    assert.equal(recordingCapacityLeases.reservedBytes(lease.key),0);
});
test('録画open失敗の容量リースを解放してから代替保存先で開始する',async t=>{
    const {recordingCapacityLeases}=require('../../dist/model/operator/recording/RecordingCapacityLease');
    const DiskSpace=require('../../dist/util/DiskSpaceUtil').default;
    const stub=new MirakurunRecordingStub([sendAndHold(20)]);
    const harness=new RecorderHarness(stub,{recording:{storageCapacityLeaseEnabled:true,storageFallbackBitrateMbps:8,storageFallbackMarginMB:0}});
    await harness.start();t.after(()=>harness.cleanup());
    const path=require('node:path'),a=path.join(harness.tempDir,'A'),b=path.join(harness.tempDir,'B');
    await fs.promises.mkdir(a);await fs.promises.mkdir(b);
    const key=await DiskSpace.getFilesystemKey(a);
    t.mock.method(DiskSpace,'get',async()=>({available:15000000,total:15000000,used:0}));
    harness.recorder.recordingUtil.getRecPath=async(_r,_tmp,_reserveFile,excluded)=>{
        const dir=excluded.has(a)?b:a;
        return {parendDir:{name:dir,path:dir},subDir:'',fileName:'record.ts',fullPath:path.join(dir,'record.ts')};
    };
    const open=fs.promises.open.bind(fs.promises);
    t.mock.method(fs.promises,'open',async(p,...args)=>{
        if(p===path.join(a,'record.ts'))throw Object.assign(Error('disk full'),{code:'ENOSPC'});
        return open(p,...args);
    });
    const now=Date.now();
    harness.recorder.setTimer({id:99306,programId:null,channelId:12345,channelType:'GR',channel:'test',
        startAt:now,endAt:now+10000,isTimeSpecified:true,isConflict:false,isFollowingSchedule:false,
        isEventRelay:false,allowEndLack:false,isSkip:false,isOverlap:false,name:null,halfWidthName:null},true);
    await waitFor(()=>harness.events.start.length===1);
    assert.equal(recordingCapacityLeases.reservedBytes(key),10000000);
    assert.equal(harness.videoFiles[0].parentDirectoryName,b);
    harness.recordingStreamCreator.closeStream(harness.recorder.stream,'scheduled-end');
    await waitFor(()=>harness.recordingSessions[0].state==='FINISHED'&&harness.recorder.capacityLease===null);
    assert.equal(recordingCapacityLeases.reservedBytes(key),0);
});

test('同一ディスクの同時録画は容量を重複確保せず、キャンセル後に解放する',async t=>{
    const {recordingCapacityLeases}=require('../../dist/model/operator/recording/RecordingCapacityLease');
    const DiskSpace=require('../../dist/util/DiskSpaceUtil').default;
    const options={recording:{storageCapacityLeaseEnabled:true,storageFallbackBitrateMbps:8,storageFallbackMarginMB:0,errorFastRetryCount:0,errorRetryCount:0,storageFallbackEnabled:false}};
    const a=new RecorderHarness(new MirakurunRecordingStub([sendAndHold(20)]),options);
    const b=new RecorderHarness(new MirakurunRecordingStub([sendAndHold(20)]),options);
    await a.start();t.after(()=>a.cleanup());await b.start();t.after(()=>b.cleanup());
    const key=await DiskSpace.getFilesystemKey(a.tempDir);
    assert.equal(key,await DiskSpace.getFilesystemKey(b.tempDir));
    t.mock.method(DiskSpace,'get',async()=>({available:15000000,total:15000000,used:0}));
    const notices=[];
    b.recorder.recordingEvent.emitPrepRecordingFailed=(...args)=>notices.push(args);
    const now=Date.now(),reserve={id:99307,programId:null,channelId:12345,channelType:'GR',channel:'test',
        startAt:now,endAt:now+10000,isTimeSpecified:true,isConflict:false,isFollowingSchedule:false,
        isEventRelay:false,allowEndLack:false,isSkip:false,isOverlap:false,name:null,halfWidthName:null};
    a.recorder.setTimer(reserve,true);
    await waitFor(()=>a.events.start.length===1);
    b.recorder.setTimer({...reserve,id:99308},true);
    await waitFor(()=>notices.length===1);
    assert.equal(b.events.start.length,0);
    assert.equal(b.recordingSessions[0].resultStatus,'failed');
    assert.equal(b.recordingAttempts[0].errorCode,'STORAGE_CAPACITY_UNAVAILABLE');
    assert.equal(recordingCapacityLeases.reservedBytes(key),10000000);
    await a.recorder.cancel(false);
    await waitFor(()=>a.recorder.capacityLease===null);
    assert.equal(recordingCapacityLeases.reservedBytes(key),0);
});
