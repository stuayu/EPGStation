'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const StorageApiModel = require('../../dist/model/api/storage/StorageApiModel').default;

test('保存先 API は未来の実行可能予約だけを容量見込みへ加える', async () => {
    const now = Date.now();
    const reservation = (id, patch = {}) => ({
        id,
        startAt: now + 60_000 + id,
        endAt: now + 120_000 + id,
        channelType: 'GR',
        isSkip: false,
        isConflict: false,
        plannedTunerIndex: 0,
        startMarginSec: 1,
        endMarginSec: 2,
        programId: 10,
        parentDirectoryName: null,
        ...patch,
    });
    const rows = [
        reservation(1, { plannedTunerIndex: null, name: 'legacy reservation' }),
        reservation(2, { isSkip: true }),
        reservation(3, { isConflict: true }),
        reservation(4, { plannedTunerIndex: null }),
        reservation(5, { startAt: now - 1 }),
    ];
    const config = {
        recorded: [{ name: 'primary', path: process.cwd() }],
        recording: { storageFallbackBitrateMbps: 8, storageFallbackMarginMB: 0 },
        timeSpecifiedStartMargin: 0,
        timeSpecifiedEndMargin: 0,
    };
    const model = new StorageApiModel(
        { getConfig: () => config },
        { findFutureForStorage: async now => rows.filter(row => row.startAt > now) },
        { findIds: async ids => {
            assert.deepEqual(ids, [10]);
            return [{ id: 10, duration: 1000 }];
        }, findId: async () => assert.fail('findId must not be called') },
    );
    const result = await model.getInfo();
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].reservedEstimatedSize, 8_000_000);
    assert.equal(result.items[0].firstShortfallReserveName, undefined);
});

test('マウント障害・容量取得不能を局所化し正常保存先の容量を返す',async t=>{
    const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'epg-storage-api-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const cfg={recorded:[{name:'NAS',path:root,mountMarker:'.missing'},{name:'bad',path:path.join(root,'missing')},{name:'local',path:root}],recordedTmp:root};
    const evidence={version:1,recordedId:11,videoFileId:22,verifiedAt:100,sha256:'a'.repeat(64),size:188,
        source:{name:'tmp',root,relativePath:'original.ts',marker:'.src',identity:{dev:'1',ino:'1',size:188,mtimeMs:1,ctimeMs:1}},
        destination:{name:'NAS',root,relativePath:'recovered-11-22.ts',marker:'.dst',identity:{dev:'2',ino:'2',size:188,mtimeMs:1,ctimeMs:1}}};
    const model=new StorageApiModel({getConfig:()=>cfg},{findFutureForStorage:async()=>[]},{},{countPendingStoragePublications:async()=>3,countStorageRecoveryReceipts:async()=>2,
        findStorageRecoveryReviewReceipt:async()=>({id:7,recordedId:11,videoFileId:22,reclaimState:'reclaiming',evidenceJson:JSON.stringify(evidence)})});
    const {items}=await model.getInfo();
    assert.deepEqual(items.map(x=>[x.name,x.status,x.unavailableReason]),[
        ['NAS','unavailable','mount'],['bad','unavailable','probe'],['local','available',undefined],['tmp','available',undefined]
    ]);
    assert.equal(items[0].reservedEstimatedSize,undefined);
    assert.ok(items[2].total>0);
    assert.equal(items[3].reservedEstimatedSize,undefined);
    assert.equal(items[3].publicationPendingCount,3);
    assert.equal(items[3].publicationReceiptCount,2);
    assert.deepEqual(items[3].publicationReclaimReceipt,{id:7,recordedId:11,videoFileId:22,sha256:'a'.repeat(64),state:'reclaiming',verifiedAt:100,size:188,inspection:{source:'unavailable',destination:'unavailable'}});
    assert.equal(items[2].publicationReceiptCount,undefined);
    assert.equal(items[2].publicationPendingCount,undefined);
});

test('storage API reports Operator retired references and does not misrepresent missing IPC as clear',async()=>{
    const config={recorded:[]};
    const make=ipc=>new StorageApiModel({getConfig:()=>config},{findFutureForStorage:async()=>[]},{},undefined,ipc);
    const status={all:false,recordedIds:[10,11]};
    assert.deepEqual((await make({getRetiredRecordingReferences:async()=>status}).getInfo()).retiredRecordingReferences,status);
    assert.equal((await make({getRetiredRecordingReferences:async()=>{throw Error('IPC disconnected');}}).getInfo()).retiredRecordingReferences,undefined);
});

test('republished receipt inspects new proof, never reports obsolete destination; invalid history fails closed', async t=>{
    const fs=require('node:fs/promises'), os=require('node:os'), path=require('node:path');
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'epg-republish-api-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const dirs=Object.fromEntries(['tmp','NAS','NAS2'].map(name=>[name,{name,path:path.join(root,name),mountMarker:'.mounted'}]));
    for(const dir of Object.values(dirs)){await fs.mkdir(dir.path);await fs.writeFile(path.join(dir.path,'.mounted'),'');}
    const data=Buffer.alloc(188,0x47);await fs.writeFile(path.join(dirs.tmp.path,'original.ts'),data);
    const {recoverPublication,recoverRetainedOriginalToAlternative}=require('../../dist/model/operator/storage/StoragePublishRecovery');
    let old, current;
    await recoverPublication(dirs.tmp,dirs.NAS,11,{id:22,filePath:'original.ts'},async(_p,_s,e)=>{old=e;},1000);
    const row={id:7,recordedId:11,videoFileId:22,verifiedAt:old.verifiedAt,evidenceJson:JSON.stringify(old),
        reclaimState:'retained',reclaimStartedAt:null,reclaimedAt:null,reviewedAt:null};
    await recoverRetainedOriginalToAlternative(dirs.tmp,dirs.NAS2,row,7,old.sha256,'NAS2',async(_p,_s,e)=>{current=e;},1000);
    await fs.unlink(path.join(dirs.NAS.path,old.destination.relativePath));
    row.reclaimState='republished';
    let history={id:9,receiptId:7,recordedId:11,videoFileId:22,verifiedAt:current.verifiedAt,originalEvidenceJson:row.evidenceJson,evidenceJson:JSON.stringify(current)};
    const config={recorded:[dirs.NAS,dirs.NAS2],recordedTmp:dirs.tmp.path,recording:{storageTmpMountMarker:'.mounted'}};
    const model=new StorageApiModel({getConfig:()=>config},{findFutureForStorage:async()=>[]},{},{
        countPendingStoragePublications:async()=>0,countStorageRecoveryReceipts:async()=>1,
        findStorageRecoveryReviewReceipt:async()=>row,findStorageRecoveryRepublishReceipt:async()=>history});
    const info=()=>model.getInfo().then(r=>r.items.find(i=>i.name==='tmp').publicationReclaimReceipt);
    const result=await info();assert.equal(result.state,'republished');assert.equal(result.republishReceiptId,9);
    assert.equal(result.verifiedAt,current.verifiedAt);assert.equal(result.inspection.destination,'matched');assert.equal(result.inspection.source,'matched');
    history={...history,originalEvidenceJson:'{}'};assert.equal(await info(),undefined);
});
