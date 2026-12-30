'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {mergeRecordingContinuations,mergeSourceIdentity,concatFileLine}=require('../../dist/model/operator/recording/RecordingContinuationMerge');
const ffmpeg=process.env.TEST_FFMPEG || 'ffmpeg',ffprobe=process.env.TEST_FFPROBE || 'ffprobe';
let available=process.platform!=='win32';
try{execFileSync(ffmpeg,['-version'],{stdio:'ignore'});execFileSync(ffprobe,['-version'],{stdio:'ignore'});}catch{available=false;}
test('strict remux produces a separate decoded MKV and keeps both sources', {skip:!available}, async t=>{
    const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'epg-merge-')));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const dir={name:'backup',path:root,mountMarker:'.mounted'};await fs.writeFile(path.join(root,'.mounted'),'marker');
    const sources=[];
    for(const [i,color] of ['red','blue'].entries()){
        const file=path.join(root,i===0?"first 'part'.ts":'second.ts');
        execFileSync(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i','color=c='+color+':s=160x90:r=25:d=1.5',
            '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=1.5','-c:v','mpeg2video','-c:a','mp2',
            '-shortest','-f','mpegts','-n',file],{stdio:'pipe',timeout:30000});
        sources.push({dir,filePath:file,identity:mergeSourceIdentity(await fs.lstat(file))});
    }
    const before=await Promise.all(sources.map(s=>fs.readFile(s.filePath)));
    const config={ffmpeg,ffprobe,recorded:[dir],recording:{storageFallbackMarginMB:0,storageContinuationMergeTimeoutSec:60}};
    const result=await mergeRecordingContinuations(config,11,sources,dir);
    assert.ok(result.duration>2.5&&result.duration<4);assert.ok(result.size>0);
    assert.equal(path.basename(result.filePath),'merged.mkv');
    const manifest=JSON.parse(await fs.readFile(path.join(path.dirname(result.filePath),'finished.json'),'utf8'));
    assert.equal(manifest.coverage,'partial');assert.equal(manifest.avDecoded,true);
    for(let i=0;i<sources.length;i++)assert.deepEqual(await fs.readFile(sources[i].filePath),before[i]);
    await assert.rejects(mergeRecordingContinuations(config,11,[sources[0],sources[0]],dir),/DuplicateSource/);
    await fs.appendFile(sources[1].filePath,Buffer.alloc(188));
    await assert.rejects(mergeRecordingContinuations(config,11,sources,dir),/SourceChanged/);
    assert.deepEqual(await fs.readFile(sources[0].filePath),before[0]);
});
test('concat escaping refuses injected records and relative paths',()=>{
    assert.throws(()=>concatFileLine('/tmp/evil\nfile /tmp/bad'),/UnsafePath/);
    assert.throws(()=>concatFileLine('relative.ts'),/UnsafePath/);
    assert.equal(concatFileLine("/tmp/a'b.ts"),"file '/tmp/a'\\''b.ts'");
});

test('Operator publishes derived MKV only after complete segment validation (separate test filesystem)',
    {skip:!available||!process.env.TEST_CONTINUATION_SECOND_ROOT},async t=>{
    const a=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'epg-merge-primary-')));
    const b=await fs.realpath(await fs.mkdtemp(path.join(process.env.TEST_CONTINUATION_SECOND_ROOT,'epg-merge-backup-')));
    t.after(async()=>{await fs.rm(a,{recursive:true,force:true});await fs.rm(b,{recursive:true,force:true});});
    const primaryDir={name:'main',path:a,mountMarker:'.mounted'},backupDir={name:'backup',path:b,mountMarker:'.mounted'};
    for(const dir of [primaryDir,backupDir])await fs.writeFile(path.join(dir.path,'.mounted'),'marker');
    const original=path.join(a,'primary.ts'),scratch=path.join(a,'scratch.ts');
    for(const [i,file] of [original,scratch].entries())execFileSync(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i',
        'color=c='+['red','blue'][i]+':s=160x90:r=25:d=1.5','-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=1.5',
        '-c:v','mpeg2video','-c:a','mp2','-shortest','-f','mpegts','-n',file],{stdio:'pipe',timeout:30000});
    const primaryStat=await fs.lstat(original);
    assert.notEqual(primaryStat.dev,(await fs.stat(b)).dev);
    const body=await fs.readFile(scratch),before=await fs.readFile(original);
    const {acquireRecordingCapacity}=require('../../dist/model/operator/recording/RecordingCapacityLease');
    const {openRecordingContinuation,markContinuationFinished}=require('../../dist/model/operator/recording/RecordingContinuation');
    const lease=await acquireRecordingCapacity(b,body.length,0,3000);
    let plan,segment;
    try{
        segment=await openRecordingContinuation(backupDir,{recordedId:11,videoFileId:22,reserveId:33,sessionId:44,
            primaryPath:original,primaryDevice:primaryStat.dev,primaryInode:primaryStat.ino,primaryAcceptedBytes:before.length,
            failureCode:'ENOSPC'},lease,3000,async p=>{plan=p;});
        await segment.handle.writeFile(body);await segment.handle.sync();await segment.handle.close();
        await markContinuationFinished(segment,body.length);
    }finally{lease.release();}
    const row={recordedId:11,sessionId:44,segmentNo:2,planJson:JSON.stringify(plan),state:'closed',
        identityJson:JSON.stringify({device:segment.device,inode:segment.inode}),observedSize:body.length};
    const video={id:22,recordedId:11,parentDirectoryName:'main',filePath:'primary.ts',type:'ts',isExternalFile:false,size:before.length};
    const recorded={id:11,reserveId:33,isRecording:false,endReason:'storage-segmented',recordingStatus:'partial',videoFiles:[video]};
    const Model=require('../../dist/model/operator/recorded/RecordedManageModel').default;
    const model=Object.create(Model.prototype);
    const config={recorded:[primaryDir,backupDir],ffmpeg,ffprobe,recording:{storageContinuationMergeEnabled:true,
        storageContinuationMergeTimeoutSec:60,storageFallbackMarginMB:0}};
    let inserted=0;
    Object.assign(model,{configuration:{getConfig:()=>config},config,recordedDB:{findId:async()=>recorded,findRecordingContinuations:async()=>[row]},
        videoUtil:{getFullFilePathFromId:async()=>original,getParentDirPath:name=>config.recorded.find(d=>d.name===name)?.path??null},
        videoFileDB:{insertOnce:async v=>{inserted++;recorded.videoFiles.push({...v,id:88});return 88;}},
        recordedEvent:{emitAddVideoFile:()=>{}},log:{system:{info(){},warn(){},error(){}}}});
    const refs=require('../../dist/model/operator/storage/RecordingFileReferences').recordingFileReferences;
    const wait=async()=>{
        const deadline=Date.now()+10000;
        while(Date.now()<deadline){const status=await model.getContinuationMergeStatus(11,44);if(status.state!=='running')return status;
            await new Promise(r=>setTimeout(r,20));}
        throw Error('merge job timeout');
    };
    row.state='opened';
    assert.equal((await model.startContinuationMerge(11,44)).state,'running');
    assert.equal((await wait()).state,'failed');assert.equal(inserted,0);
    row.state='closed';
    assert.equal((await model.startContinuationMerge(11,44)).state,'running');
    assert.equal(refs.tryExclusive(11),null);
    const status=await wait();assert.equal(status.state,'completed');assert.equal(status.videoFileId,88);
    assert.equal(inserted,1);assert.equal(recorded.recordingStatus,'partial');assert.equal(recorded.videoFiles.length,2);
    const output=path.join(b,recorded.videoFiles[1].filePath);
    assert.ok((await fs.stat(output)).size>0);
    assert.deepEqual(await fs.readFile(original),before);assert.deepEqual(await fs.readFile(segment.filePath),body);
    assert.equal(await model.getContinuationMergeStatus(11,45),null);
});
