'use strict';
require('reflect-metadata');
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {EventEmitter,once}=require('node:events');
const {spawn}=require('node:child_process');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {RecordingFileReferences,recordingFileReferences}=require('../../dist/model/operator/storage/RecordingFileReferences');
const IPCServer=require('../../dist/model/ipc/IPCServer').default;
const {ModelName}=require('../../dist/model/ipc/IPCMessageDefine');
const wait=async predicate=>{for(let i=0;i<300;i++){if(await predicate())return;await new Promise(r=>setTimeout(r,10));}assert.fail('condition timed out');};
test('retired granted scopes block mutation but permit reads and unrelated writes',()=>{
    const r=new RecordingFileReferences(),old={},fresh={},token=randomUUID();
    assert.equal(r.acquire(old,token,10),true);
    r.retireServiceOwner(old);
    assert.deepEqual(r.retiredStatus(),{all:false,recordedIds:[10]});
    assert.equal(r.isBusy(),true);assert.equal(r.tryExclusive(10),null);assert.equal(r.tryExclusive(),null);
    const release=r.tryExclusive(11);assert.ok(release);release();
    assert.equal(r.acquire(fresh,token,10),true);
    r.release(fresh,token);r.releaseOwner(old);
    assert.equal(r.tryExclusive(10),null);
    assert.deepEqual(r.retiredStatus(),{all:false,recordedIds:[10]});
    const other=randomUUID();assert.equal(r.acquire(fresh,other),true);
    r.retireServiceOwner(fresh);
    assert.deepEqual(r.retiredStatus(),{all:true,recordedIds:[]});
    const unrelated=r.tryExclusive(11);assert.ok(unrelated);unrelated();
});
test('ungranted async requests are not retired, do not resurrect, and duplicate acquire cannot bypass verification',async()=>{
    const r=new RecordingFileReferences(),old={},token=randomUUID();
    let complete,calls=0;
    const pending=r.acquireResolved(old,token,async()=>++calls===1?10:new Promise(r=>complete=r));
    await wait(()=>calls===2);
    assert.equal(r.tryExclusive(10),null);
    assert.equal(r.acquire(old,token,10),false);
    r.retireServiceOwner(old);
    complete(10);
    assert.equal(await pending,false);
    assert.deepEqual(r.retiredStatus(),{all:false,recordedIds:[]});
    assert.equal(r.isBusy(),false);
    const unlock=r.tryExclusive(10);assert.ok(unlock);unlock();
});
test('actual Service exit while a descendant survives preserves granted scope across replacement IPC',async t=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'epgs-retire-'));
    const marker=path.join(dir,'descendant');
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const token=randomUUID();
    const code=`
        const {spawn}=require('node:child_process');
        const fs=require('node:fs');
        process.send({id:1,model:'recordingFileReference',func:'acquire',args:{token:process.argv[1],videoFileId:5}});
        process.once('message',m=>{
            if(!m.result)process.exit(2);
            const code="const fs=require('node:fs');fs.writeFileSync(process.argv[1],'running');setTimeout(()=>fs.writeFileSync(process.argv[1],'finished'),1200)";
            const child=spawn(process.execPath,['-e',code,process.argv[2]],{stdio:'ignore'});
            child.once('spawn',()=>{
                const timer=setInterval(()=>{
                    if(fs.existsSync(process.argv[2])){clearInterval(timer);process.exit(7);}
                },10);
            });
        });
    `;
    const service=spawn(process.execPath,['-e',code,token,marker],{stdio:['ignore','ignore','ignore','ipc']});
    const container=require('../../dist/model/ModelContainer').default;
    container.bind('IVideoFileDB').toConstantValue({findId:async()=>({id:5,recordedId:123})});
    t.after(()=>container.unbind('IVideoFileDB'));
    const server=new IPCServer(...Array.from({length:17},()=>({})));
    server.register(service);
    const [status]=await once(service,'exit');assert.equal(status,7);
    assert.equal(await fs.readFile(marker,'utf8'),'running');
    assert.equal(recordingFileReferences.tryExclusive(123),null);
    const fresh=new EventEmitter();fresh.connected=true;fresh.sent=[];fresh.send=m=>fresh.sent.push(m);
    server.register(fresh);
    fresh.emit('message',{id:2,model:ModelName.recordingFileReference,func:'retiredStatus',args:{}});
    assert.deepEqual(fresh.sent.at(-1).result,{all:false,recordedIds:[123]});
    fresh.emit('message',{id:3,model:ModelName.recordingFileReference,func:'release',args:{token}});
    assert.equal(recordingFileReferences.tryExclusive(123),null);
    fresh.emit('message',{id:4,model:ModelName.recordingFileReference,func:'acquire',args:{token}});
    assert.equal(fresh.sent.at(-1).result,true);
    fresh.emit('message',{id:5,model:ModelName.recordingFileReference,func:'release',args:{token}});
    await wait(async()=>await fs.readFile(marker,'utf8')==='finished');
    assert.equal(recordingFileReferences.tryExclusive(123),null);
    fresh.emit('exit',0);
});
