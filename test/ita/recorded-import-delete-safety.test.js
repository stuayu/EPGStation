'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const RecordedManageModel = require('../../dist/model/operator/recorded/RecordedManageModel').default;

const mkTmpFile = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgs18-delete-'));
    const file = path.join(dir, 'sample.ts');
    fs.writeFileSync(file, 'x');

    return file;
};

const noopLogger = { system: { info: () => {}, warn: () => {}, error: () => {} } };
const logger = { getLogger: () => noopLogger };

function buildModel({ recorded, videoUtil, recordedDB, recordedEvent, config }) {
    return new RecordedManageModel(
        logger,
        { getConfig: () => config ?? { recorded: [], thumbnail: '/thumb', dropLog: '/drop' } },
        recordedDB ?? { findStorageRecoveryReceipts: async () => [], findStorageRecoveryRepublishReceipts: async () => [], findId: async () => recorded, deleteOnce: async () => {}, deleteRecordedWithRelatedData: async () => {} },
        { findId: async () => null },
        { deleteRecordedId: async () => {}, findId: async () => null, findAll: async () => [], deleteOnce: async () => {} },
        { deleteRecordedId: async () => {} },
        { findAll: async () => [], deleteOnce: async () => {} },
        { delete: async () => {} },
        { deleteByRecordedId: async () => {}, deleteByVideoFileId: async () => {} },
        { hasReserve: () => false, cancel: async () => {} },
        recordedEvent ?? { emitDeleteRecorded: () => {}, emitDeleteVideoFile: () => {} },
        videoUtil,
        { formatFilePathString: async s => s },
    );
}

test('delete() (recorded 削除) skips unlinking video files flagged isExternalFile', async () => {
    const file = mkTmpFile();
    const recorded = {
        id: 1,
        isProtected: false,
        isRecording: false,
        reserveId: null,
        thumbnails: [],
        videoFiles: [{ id: 100, isExternalFile: true }],
        dropLogFile: null,
    };
    const videoUtil = { getFullFilePathFromId: async () => file };

    const model = buildModel({ recorded, videoUtil });
    await model.delete(1, true);

    assert.equal(fs.existsSync(file), true, 'register モードで取り込んだ実ファイルは削除されてはいけない');
});

test('delete() still removes real video files that are not external', async () => {
    const file = mkTmpFile();
    const recorded = {
        id: 2,
        isProtected: false,
        isRecording: false,
        reserveId: null,
        thumbnails: [],
        videoFiles: [{ id: 101, isExternalFile: false }],
        dropLogFile: null,
    };
    const videoUtil = { getFullFilePathFromId: async () => file };

    const model = buildModel({ recorded, videoUtil });
    await model.delete(2, true);

    assert.equal(fs.existsSync(file), false, '通常の録画ファイルは従来通り削除されること');
});

test('delete() restores staged files and does not emit an event when DB deletion fails', async () => {
    const file = mkTmpFile();
    let emitted = false;
    const recorded = {
        id: 3,
        isProtected: false,
        isRecording: false,
        reserveId: null,
        thumbnails: [],
        videoFiles: [{ id: 102, isExternalFile: false }],
        dropLogFile: null,
    };
    const model = buildModel({
        recorded,
        videoUtil: { getFullFilePathFromId: async () => file },
        recordedDB: {
            findId: async () => recorded,
            deleteRecordedWithRelatedData: async () => {
                throw new Error('database is locked');
            },
        },
        recordedEvent: { emitDeleteRecorded: () => { emitted = true; } },
    });

    await assert.rejects(model.delete(3, true), /database is locked/);
    assert.equal(fs.existsSync(file), true, 'DB失敗時は退避した録画ファイルを元へ戻すこと');
    assert.equal(emitted, false, 'DB失敗時は削除イベントを発行しないこと');
});

test('delete() emits the delete event even when staged file cleanup fails', async () => {
    const file = mkTmpFile();
    let emitted = false;
    const recorded = {
        id: 4,
        isProtected: false,
        isRecording: false,
        reserveId: null,
        thumbnails: [],
        videoFiles: [{ id: 103, isExternalFile: false }],
        dropLogFile: null,
    };
    const model = buildModel({
        recorded,
        videoUtil: { getFullFilePathFromId: async () => file },
        recordedDB: {
            findId: async () => recorded,
            deleteRecordedWithRelatedData: async () => {},
        },
        recordedEvent: { emitDeleteRecorded: () => { emitted = true; } },
    });
    // 退避後の unlink だけを失敗させる
    const FileUtil = require('../../dist/util/FileUtil').default;
    const originalUnlink = FileUtil.unlink;
    FileUtil.unlink = async () => {
        throw new Error('EPERM');
    };

    try {
        await assert.rejects(model.delete(4, true), /RecordedDeleteCleanupRequired/);
    } finally {
        FileUtil.unlink = originalUnlink;
    }
    assert.equal(emitted, true, 'DB削除が済んでいれば後始末に失敗しても削除イベントを発行すること');
});

test('delete() still removes DB rows when a video file path cannot be resolved', async () => {
    let emitted = false;
    let dbDeleted = false;
    const recorded = {
        id: 5,
        isProtected: false,
        isRecording: false,
        reserveId: null,
        thumbnails: [],
        videoFiles: [{ id: 104, isExternalFile: false }],
        dropLogFile: null,
    };
    const model = buildModel({
        recorded,
        videoUtil: { getFullFilePathFromId: async () => null },
        recordedDB: {
            findId: async () => recorded,
            deleteRecordedWithRelatedData: async () => {
                dbDeleted = true;
            },
        },
        recordedEvent: { emitDeleteRecorded: () => { emitted = true; } },
    });

    await model.delete(5, true);
    assert.equal(dbDeleted, true, 'パス解決に失敗しても DB 側の削除は続行すること');
    assert.equal(emitted, true, '削除イベントを発行すること');
});

test('videoFileCleanup() removes staged files left behind by an interrupted delete', async () => {
    const thumbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgs18-staged-'));
    const staged = path.join(thumbDir, '.1-poster.jpg.deleting-1-0');
    const kept = path.join(thumbDir, '1-poster.jpg');
    fs.writeFileSync(staged, 'x');
    fs.writeFileSync(kept, 'x');

    const model = buildModel({
        recorded: null,
        videoUtil: {},
        config: { recorded: [], thumbnail: thumbDir, dropLog: thumbDir },
    });
    // 動画ファイルの走査は行わず、退避ファイルの掃除だけを見る
    model.scanOrphanVideoFiles = async () => ({ orphanFiles: [], orphanDirectories: [], missingDBVideoFiles: [] });

    await model.videoFileCleanup();

    assert.equal(fs.existsSync(staged), false, '中断された削除の退避ファイルを掃除すること');
    assert.equal(fs.existsSync(kept), true, '通常のファイルは残すこと');
});

test('deleteVideoFile() skips unlinking a video file flagged isExternalFile', async () => {
    const file = mkTmpFile();
    const video = { id: 200, recordedId: 1, isExternalFile: true };
    const model = buildModel({
        recorded: { id: 1, isProtected: false, isRecording: false, videoFiles: [] },
        videoUtil: { getFullFilePathFromId: async () => file },
    });
    model['videoFileDB'] = {
        findId: async () => video,
        deleteOnce: async () => {},
    };

    await model.deleteVideoFile(200, true);

    assert.equal(fs.existsSync(file), true, 'register モードで取り込んだ実ファイルは削除されてはいけない');
});

test('DB commit前に中断した退避原本・録画行をcleanupが失わない', async t => {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'epgs-delete-crash-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const original=path.join(dir,'sample.ts'), staged=path.join(dir,'.sample.ts.deleting-1-0');
    fs.writeFileSync(staged,'recoverable');
    const marker=path.join(dir,'mount-marker');fs.writeFileSync(marker,'mounted');
    const video={id:10,recordedId:1,parentDirectoryName:'A',filePath:'sample.ts',isExternalFile:false};
    const recorded={id:1,isProtected:false,isRecording:false,videoFiles:[video],thumbnails:[]};
    const model=buildModel({recorded,videoUtil:{getFullFilePathFromVideoFile:()=>original},
        config:{recorded:[{name:'A',path:dir,mountMarker:'mount-marker'}],thumbnail:dir,dropLog:dir}});
    model.videoFileDB={findAll:async()=>[video],deleteOnce:async()=>assert.fail('must retain DB row')};
    const result=await model.scanOrphanVideoFiles();
    assert.deepEqual(result.missingDBVideoFiles,[]);
    assert.deepEqual(result.orphanFiles,[]);
    await model.videoFileCleanup();
    assert.equal(fs.readFileSync(staged,'utf8'),'recoverable');
    assert.equal(fs.existsSync(marker),true);
});
test('DB状態不明なら退避ファイルを掃除しない',async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'epgs-delete-db-unknown-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const staged=path.join(dir,'.sample.ts.deleting-1-0');fs.writeFileSync(staged,'keep');
    const model=buildModel({recordedDB:{findId:async()=>{throw Error('DB unavailable');}},videoUtil:{},
        config:{recorded:[],thumbnail:dir,dropLog:dir}});
    model.scanOrphanVideoFiles=async()=>({orphanFiles:[],orphanDirectories:[],missingDBVideoFiles:[]});
    await model.videoFileCleanup();assert.equal(fs.readFileSync(staged,'utf8'),'keep');
});
test('単一動画のDB削除失敗でTSを元に戻す',async t=>{
    const file=mkTmpFile();t.after(()=>fs.rmSync(path.dirname(file),{recursive:true,force:true}));
    const video={id:10,recordedId:1,isExternalFile:false};
    const model=buildModel({recorded:{id:1,isProtected:false,isRecording:false,videoFiles:[video]},videoUtil:{getFullFilePathFromId:async()=>file}});
    model.videoFileDB={findId:async()=>video,findAll:async()=>[video],deleteOnce:async()=>{throw Error('DB locked');}};
    await assert.rejects(model.deleteVideoFile(10),/DB locked/);
    assert.equal(fs.readFileSync(file,'utf8'),'x');
});
test('削除途中の別削除とcleanupを拒否する',async t=>{
    const file=mkTmpFile();t.after(()=>fs.rmSync(path.dirname(file),{recursive:true,force:true}));
    let unblock;const blocked=new Promise(r=>{unblock=r;});
    const model=buildModel({recordedDB:{findId:()=>blocked,deleteRecordedWithRelatedData:async()=>{}},videoUtil:{getFullFilePathFromId:async()=>file}});
    const pending=model.delete(1);
    await assert.rejects(model.delete(2),/RecordedFileMutationBusy/);
    await assert.rejects(model.videoFileCleanup(),/RecordingFileReferenceBusy/);
    unblock({id:1,isProtected:false,isRecording:false,videoFiles:[{id:10,isExternalFile:false}]});await pending;
});

test('エンコード原本削除は同じ録画の代替出力を排他内で再検証する',async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'epgs-encode-delete-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const sourcePath=path.join(dir,'original.ts'),outputPath=path.join(dir,'output.mp4');
    fs.writeFileSync(sourcePath,Buffer.alloc(8192,1));fs.writeFileSync(outputPath,Buffer.alloc(4096,2));
    const source={id:10,recordedId:1,type:'ts',isExternalFile:false,size:8192,duration:60,videoCodec:'mpeg2video',audioCodec:'aac'};
    const output={id:11,recordedId:1,type:'encoded',isExternalFile:false,size:4096,duration:59,videoCodec:'h264',audioCodec:'aac'};
    const files=new Map([[10,source],[11,output]]);
    const model=buildModel({recordedDB:{findId:async()=>({id:1,isRecording:false,isProtected:false,videoFiles:[...files.values()]}),
        deleteRecordedWithRelatedData:async()=>assert.fail('must not delete entire recording')},
        videoUtil:{getFullFilePathFromId:async id=>id===10?sourcePath:outputPath,getFullFilePathFromVideoFile:v=>v.id===10?sourcePath:outputPath}});
    model.videoFileDB={findId:async id=>files.get(id)??null,findAll:async()=>[...files.values()],deleteOnce:async id=>files.delete(id)};
    files.delete(11);
    await assert.rejects(model.deleteEncodedOriginal(10,11),/EncodedOriginalRemovalNotSafe/);
    assert.equal(fs.existsSync(sourcePath),true);
    files.set(11,{...output,recordedId:2});
    await assert.rejects(model.deleteEncodedOriginal(10,11),/EncodedOriginalRemovalNotSafe/);
    files.set(11,output);
    fs.truncateSync(outputPath,10);
    await assert.rejects(model.deleteEncodedOriginal(10,11),/EncodedOriginalRemovalNotSafe/);
    fs.writeFileSync(outputPath,Buffer.alloc(4096,2));
    const {recordingFileReferences:r}=require('../../dist/model/operator/storage/RecordingFileReferences');
    const {randomUUID}=require('node:crypto'),owner={},token=randomUUID();
    assert.equal(r.acquire(owner,token,1),true);
    try{
        await assert.rejects(model.deleteEncodedOriginal(10,11),/RecordingFileReferenceBusy/);
        assert.equal(fs.existsSync(sourcePath),true);
    }finally{r.releaseOwner(owner);}
    await model.deleteEncodedOriginal(10,11);
    assert.equal(fs.existsSync(sourcePath),false);
    assert.equal(fs.statSync(outputPath).size,4096);
    assert.deepEqual([...files.keys()],[11]);
});

test('同じ絶対パスを別録画が参照する場合はDB行も実ファイルも削除しない',async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'epgs-path-alias-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const file=path.join(dir,'sample.ts');fs.writeFileSync(file,'keep');
    const a={id:10,recordedId:1,parentDirectoryName:'A',filePath:'sample.ts',isExternalFile:false};
    const b={id:11,recordedId:2,parentDirectoryName:'B',filePath:'sample.ts',isExternalFile:true};
    const recorded={id:1,isRecording:false,isProtected:false,videoFiles:[a],thumbnails:[]};
    let deletes=0;
    const model=buildModel({recordedDB:{findId:async()=>recorded,deleteRecordedWithRelatedData:async()=>deletes++},
        videoUtil:{getFullFilePathFromId:async()=>file,getFullFilePathFromVideoFile:v=>v.id===10?file:dir+'/./sample.ts'}});
    model.videoFileDB={findAll:async()=>[a,b],findId:async()=>a,deleteOnce:async()=>deletes++};
    await assert.rejects(model.delete(1),/RecordingFileSharedPath/);
    await assert.rejects(model.deleteVideoFile(10),/RecordingFileSharedPath/);
    assert.equal(deletes,0);assert.equal(fs.readFileSync(file,'utf8'),'keep');
    model.videoFileDB.findAll=async()=>{throw Error('DB unavailable');};
    await assert.rejects(model.delete(1),/DB unavailable/);
    assert.equal(deletes,0);assert.equal(fs.readFileSync(file,'utf8'),'keep');
});

test('通常cleanupはtmp重複領域、永続証跡、未確定復旧コピー、復旧先消失時のDB行を保持する',async t=>{
    const {recoverPublication}=require('../../dist/model/operator/storage/StoragePublishRecovery');
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'epgs-recovery-cleanup-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const tmp=path.join(dir,'tmp'),nas=path.join(dir,'nas');
    fs.mkdirSync(tmp);fs.mkdirSync(nas);fs.writeFileSync(path.join(nas,'.mounted'),'');
    const original=path.join(tmp,'original.ts');fs.writeFileSync(original,'original');
    const source={name:'tmp',path:tmp},destination={name:'NAS',path:nas,mountMarker:'.mounted'};
    const video={id:22,recordedId:11,parentDirectoryName:'tmp',type:'ts',filePath:'original.ts',isExternalFile:false};
    let evidence;
    await recoverPublication(source,destination,11,video,async(_p,_s,e)=>evidence=e,1000);
    const recovered=path.join(nas,'recovered-11-22.ts');
    fs.unlinkSync(recovered);
    fs.writeFileSync(path.join(nas,'recovered-99-100.ts'),'uncommitted');
    fs.writeFileSync(path.join(tmp,'legacy.ts'),'legacy original');
    const orphan=path.join(dir,'unregistered.ts');fs.writeFileSync(orphan,'orphan');
    const receipt={recordedId:11,videoFileId:22,evidenceJson:JSON.stringify(evidence)};
    const model=buildModel({recordedDB:{findStorageRecoveryReceipts:async()=>[receipt],findStorageRecoveryRepublishReceipts:async()=>[]},
        videoUtil:{getFullFilePathFromVideoFile:()=>recovered},
        config:{recorded:[{name:'root',path:dir},destination],recordedTmp:tmp,thumbnail:dir,dropLog:dir}});
    model.videoFileDB={findAll:async()=>[{...video,parentDirectoryName:'NAS',filePath:'recovered-11-22.ts'}]};
    const scan=await model.scanOrphanVideoFiles();
    assert.deepEqual(scan.missingDBVideoFiles,[]);
    assert.deepEqual(scan.orphanFiles,[orphan]);
    // 設定変更で元tmpが外れても、独立証跡が原本を保護する。
    model.configuration.getConfig=()=>({recorded:[{name:'root',path:dir},destination],thumbnail:dir,dropLog:dir});
    const changed=await model.scanOrphanVideoFiles();
    assert.ok(!changed.orphanFiles.includes(original));
    model.recordedDB.findStorageRecoveryReceipts=async()=>[{...receipt,evidenceJson:'broken'}];
    await assert.rejects(model.scanOrphanVideoFiles());
    assert.equal(fs.readFileSync(original,'utf8'),'original');
});

test('republish history preserves new candidate and aborts cleanup if history is missing or orphaned',async t=>{
    const {recoverPublication,recoverRetainedOriginalToAlternative}=require('../../dist/model/operator/storage/StoragePublishRecovery');
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'epg-republish-cleanup-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const dirs=Object.fromEntries(['tmp','NAS','NAS2'].map(name=>[name,{name,path:path.join(dir,name),mountMarker:'.mounted'}]));
    for(const d of Object.values(dirs)){fs.mkdirSync(d.path);fs.writeFileSync(path.join(d.path,'.mounted'),'');}
    fs.writeFileSync(path.join(dirs.tmp.path,'original.ts'),'original');
    let old,current;
    await recoverPublication(dirs.tmp,dirs.NAS,11,{id:22,filePath:'original.ts'},async(_p,_s,e)=>{old=e;},1000);
    const receipt={id:7,recordedId:11,videoFileId:22,verifiedAt:old.verifiedAt,evidenceJson:JSON.stringify(old),reclaimState:'retained',
        reclaimStartedAt:null,reclaimedAt:null,reviewedAt:null};
    await recoverRetainedOriginalToAlternative(dirs.tmp,dirs.NAS2,receipt,7,old.sha256,'NAS2',async(_p,_s,e)=>{current=e;},1000);
    receipt.reclaimState='republished';
    const history={id:8,receiptId:7,recordedId:11,videoFileId:22,verifiedAt:current.verifiedAt,
        originalEvidenceJson:receipt.evidenceJson,evidenceJson:JSON.stringify(current)};
    let histories=[history], receipts=[receipt];
    const model=buildModel({recordedDB:{findStorageRecoveryReceipts:async()=>receipts,findStorageRecoveryRepublishReceipts:async()=>histories},
        videoUtil:{getFullFilePathFromVideoFile:()=>null},
        config:{recorded:[dirs.NAS,dirs.NAS2],recordedTmp:dirs.tmp.path,recording:{storageTmpMountMarker:'.mounted'},thumbnail:dir,dropLog:dir}});
    model.videoFileDB={findAll:async()=>[]};
    const candidate=path.join(dirs.NAS2.path,current.destination.relativePath);
    assert.ok(!(await model.scanOrphanVideoFiles()).orphanFiles.includes(candidate));
    histories=[];await assert.rejects(model.scanOrphanVideoFiles(),/InvalidStorageRepublishHistorySet/);
    histories=[history];receipts=[];await assert.rejects(model.scanOrphanVideoFiles(),/InvalidStorageRepublishHistorySet/);
    assert.equal(fs.readFileSync(candidate,'utf8'),'original');
});

test('自動エンコードの依頼が残っていても、出力確認後の原本削除と利用者の削除は通り、自動整理は通さない', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epgs-encode-hold-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const source = path.join(dir, 'source.ts'), out = path.join(dir, 'out.mp4');
    fs.writeFileSync(source, Buffer.alloc(4096, 1));
    fs.writeFileSync(out, Buffer.alloc(4096, 2));
    const meta = { recordedId: 1, size: 4096, duration: 1800, videoCodec: 'h264', audioCodec: 'aac', isExternalFile: false };
    const files = new Map([
        [10, { ...meta, id: 10, parentDirectoryName: 'A', filePath: 'source.ts', type: 'ts' }],
        [11, { ...meta, id: 11, parentDirectoryName: 'A', filePath: 'out.mp4', type: 'encoded' }],
    ]);
    const recorded = () => ({ id: 1, isRecording: false, isProtected: false, videoFiles: [...files.values()], thumbnails: [] });
    let held = true;
    const calls = [];
    const model = buildModel({
        recordedDB: {
            findId: async () => recorded(),
            autoEncodeHold: async () => held,
            releaseAutoEncodeSource: async (...args) => { calls.push(['release', ...args]); held = false; },
            discardAutoEncode: async (...args) => { calls.push(['discard', ...args]); held = false; },
            findStorageRecoveryReceipts: async () => [],
            findStorageRecoveryRepublishReceipts: async () => [],
            deleteRecordedWithRelatedData: async () => {},
        },
        videoUtil: {
            getFullFilePathFromId: async id => (id === 10 ? source : out),
            getFullFilePathFromVideoFile: v => (v.id === 10 ? source : out),
        },
    });
    model.videoFileDB = { findId: async id => files.get(id) ?? null, findAll: async () => [...files.values()], deleteOnce: async id => files.delete(id) };

    await assert.rejects(model.deleteForStorage(1, 'A', async () => true), /AutoEncodeSourceHeld/);
    assert.deepEqual(calls, []);
    await model.deleteEncodedOriginal(10, 11);
    assert.equal(fs.existsSync(source), false);
    assert.deepEqual(calls.shift(), ['release', 1, 10]);
    held = true;
    await model.delete(1);
    assert.deepEqual(calls, [['discard', 1]]);
    assert.equal(fs.existsSync(out), false);
});
