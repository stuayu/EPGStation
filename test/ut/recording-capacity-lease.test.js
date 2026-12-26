'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {CapacityLeaseRegistry,recordingCapacityLeases,acquireRecordingCapacity,assertCapacityLeaseFile}=require('../../dist/model/operator/recording/RecordingCapacityLease');
const DiskSpace=require('../../dist/util/DiskSpaceUtil').default;
test('容量は録画データ合計と最大余裕の和で判定し、別ディスクとは独立する',()=>{
    const registry=new CapacityLeaseRegistry();
    const g=registry.generation();
    const a=registry.acquire('dev1',100,30,20,g);
    assert.ok(a);
    assert.equal(registry.acquire('dev1',100,51,10,g),null);
    const b=registry.acquire('dev1',100,50,10,g);assert.ok(b);
    assert.equal(registry.reservedBytes('dev1'),80);
    const c=registry.acquire('dev2',100,80,20,g);assert.ok(c);
    assert.equal(registry.reservedBytes('dev2'),80);
});
test('解放は冪等で、古い測定結果を拒否する',()=>{
    const registry=new CapacityLeaseRegistry();const g=registry.generation();
    const a=registry.acquire('dev',100,70,10,g);assert.ok(a);
    a.release();a.release();assert.equal(registry.reservedBytes('dev'),0);
    assert.equal(registry.generation(),g+1);
    assert.equal(registry.acquire('dev',100,70,10,g),null);
    assert.ok(registry.acquire('dev',100,70,10,registry.generation()));
});
test('延長で予約量を増やし、短縮・解放後のgrowでは変更しない',()=>{
    const registry=new CapacityLeaseRegistry();const a=registry.acquire('dev',100,30,10,0);
    a.grow(70);a.grow(40);assert.equal(registry.reservedBytes('dev'),70);
    assert.equal(registry.acquire('dev',100,21,10,0),null);
    a.release();a.grow(999);assert.equal(registry.reservedBytes('dev'),0);
});
test('不正な空き容量・見積もり・余裕を拒否する',()=>{
    const r=new CapacityLeaseRegistry();
    for(const n of [NaN,Infinity,-1,0.5,Number.MAX_SAFE_INTEGER+1]){
        assert.equal(r.acquire('dev',n,20,5,0),null);
        assert.equal(r.acquire('dev',100,n,5,0),null);
        assert.equal(r.acquire('dev',100,20,n,0),null);
    }
});
test('同一filesystemの別パスからの同時要求で二重予約しない',async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'epg-lease-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const a=path.join(root,'a'),b=path.join(root,'b');await fs.mkdir(a);await fs.mkdir(b);
    const key=await DiskSpace.getFilesystemKey(a);
    assert.equal(key,await DiskSpace.getFilesystemKey(b));
    t.mock.method(DiskSpace,'get',async()=>({available:100,total:100,used:0}));
    const outcomes=await Promise.allSettled([acquireRecordingCapacity(a,60,10,1000),acquireRecordingCapacity(b,60,10,1000)]);
    const accepted=outcomes.filter(x=>x.status==='fulfilled');
    assert.equal(accepted.length,1);
    const lease=accepted[0].value;t.after(()=>lease.release());
    assert.equal(recordingCapacityLeases.reservedBytes(key),60);
    assert.equal(outcomes.find(x=>x.status==='rejected').reason.code,'STORAGE_CAPACITY_UNAVAILABLE');
    const handle=await fs.open(path.join(a,'test.ts'),'wx');
    try {await assertCapacityLeaseFile(lease,handle);}finally{await handle.close();}
    lease.release();assert.equal(recordingCapacityLeases.reservedBytes(key),0);
});
test('同一パスの無応答probeを重複させず、遅延結果では予約しない',async t=>{
    t.mock.method(DiskSpace,'getFilesystemKey',async()=> 'device:test-hung');
    let settle,calls=0;
    t.mock.method(DiskSpace,'get',()=>{calls++;return new Promise(r=>settle=r);});
    const p='/test-capacity-lease-hung';
    await assert.rejects(acquireRecordingCapacity(p,30,10,5),{code:'STORAGE_CAPACITY_UNAVAILABLE'});
    await assert.rejects(acquireRecordingCapacity(p,30,10,5),{code:'STORAGE_CAPACITY_UNAVAILABLE'});
    assert.equal(calls,1);
    settle({available:100,total:100,used:0});await new Promise(r=>setImmediate(r));
    assert.equal(recordingCapacityLeases.reservedBytes('device:test-hung'),0);
});
test('測定中に別録画が終了したら古い空き容量値を採用しない',async t=>{
    t.mock.method(DiskSpace,'getFilesystemKey',async()=> 'device:test-stale');
    let settle;
    const a=recordingCapacityLeases.acquire('device:test-stale',100,30,10,recordingCapacityLeases.generation());
    t.after(()=>a.release());
    t.mock.method(DiskSpace,'get',()=>new Promise(r=>settle=r));
    const pending=acquireRecordingCapacity('/test-stale',50,10,1000);
    await new Promise(r=>setImmediate(r));a.release();
    settle({available:100,total:100,used:0});
    await assert.rejects(pending,{code:'STORAGE_CAPACITY_UNAVAILABLE'});
    assert.equal(recordingCapacityLeases.reservedBytes('device:test-stale'),0);
});

test('同じパスに別filesystemをマウントした後は旧probeの容量を利用しない',async t=>{
    let key='device:old',finish;
    t.mock.method(DiskSpace,'getFilesystemKey',async()=>key);
    t.mock.method(DiskSpace,'get',()=>new Promise(r=>finish=r));
    const old=acquireRecordingCapacity('/test-remount',40,10,1000);
    await new Promise(r=>setImmediate(r));
    key='device:new';
    const next=acquireRecordingCapacity('/test-remount',40,10,1000);
    await new Promise(r=>setImmediate(r));
    finish({available:100,total:100,used:0});
    for(const result of await Promise.allSettled([old,next])){
        assert.equal(result.status,'rejected');assert.equal(result.reason.code,'STORAGE_CAPACITY_UNAVAILABLE');
    }
    assert.equal(recordingCapacityLeases.reservedBytes(key),0);
});
