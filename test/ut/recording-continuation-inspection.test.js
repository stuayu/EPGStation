'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {inspectRecordingContinuation}=require('../../dist/model/operator/recording/RecordingContinuationInspection');
async function fixture(t){
    const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'epg-cont-inspect-')));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const st=await fs.stat(root);
    const plan={version:1,recordedId:11,videoFileId:22,reserveId:33,sessionId:44,destinationName:'backup',root,rootDevice:st.dev,rootInode:st.ino,
        marker:'.mounted',folder:'.epgstation-continuation-11-12345678-1234-4123-8123-123456789abc',createdAt:100};
    const cfg={recorded:[{name:'backup',path:root,mountMarker:'.mounted'}]};
    await fs.writeFile(path.join(root,'.mounted'),'marker');
    const folder=path.join(root,plan.folder),file=path.join(folder,'segment-0002.ts');
    const row={recordedId:11,segmentNo:2,sessionId:44,state:'planned',planJson:JSON.stringify(plan),identityJson:null,observedSize:null};
    const create=async()=>{
        await fs.mkdir(folder);
        await fs.writeFile(file,Buffer.alloc(376,0x47));
        const stat=await fs.stat(file);
        row.identityJson=JSON.stringify({device:stat.dev,inode:stat.ino});
        await fs.writeFile(path.join(folder,'manifest.json'),JSON.stringify({version:1,recordedId:11,videoFileId:22,reserveId:33,sessionId:44,
            destinationName:'backup',destinationDevice:String(stat.dev),segment:'segment-0002.ts'}));
        await fs.writeFile(path.join(folder,'finished.json'),JSON.stringify({version:1,observedFileSize:376,bytesAccepted:376}));
    };
    return {root,folder,file,plan,cfg,row,create,inspect:()=>inspectRecordingContinuation(row,cfg)};
}
const supported={skip:process.platform==='win32'};
test('planned/opened/closed, missing, changed and unavailable are distinguished',supported,async t=>{
    const h=await fixture(t);
    assert.equal(await h.inspect(),'missing');
    await h.create();
    assert.equal(await h.inspect(),'unconfirmed');
    h.row.state='opened';
    assert.equal(await h.inspect(),'unconfirmed');
    h.row.state='closed';h.row.observedSize=376;
    assert.equal(await h.inspect(),'present');
    await fs.writeFile(path.join(h.folder,'finished.json'),'{}');
    assert.equal(await h.inspect(),'changed');
    await fs.writeFile(path.join(h.folder,'finished.json'),JSON.stringify({version:1,observedFileSize:376,bytesAccepted:376}));
    await fs.truncate(h.file,188);
    assert.equal(await h.inspect(),'changed');
    await fs.unlink(h.file);
    assert.equal(await h.inspect(),'missing');
    await fs.unlink(path.join(h.root,'.mounted'));
    assert.equal(await h.inspect(),'unavailable');
});
test('symlinks and replacement inode never pass inspection',supported,async t=>{
    const h=await fixture(t);await h.create();
    h.row.state='closed';h.row.observedSize=376;
    await fs.rename(h.file,h.file+'.old');await fs.writeFile(h.file,Buffer.alloc(376,0x47));
    assert.equal(await h.inspect(),'changed');
    await fs.unlink(h.file);await fs.symlink(h.file+'.old',h.file);
    assert.equal(await h.inspect(),'changed');
    h.row.planJson=JSON.stringify({...h.plan,rootInode:h.plan.rootInode+1});
    assert.equal(await h.inspect(),'unavailable');
});
test('unresponsive OS probe does not accumulate another probe after timeout',supported,async t=>{
    const h=await fixture(t);const original=fs.realpath.bind(fs);
    let release,calls=0;
    t.mock.method(fs,'realpath',async p=>{calls++;await new Promise(r=>release=r);return original(p);});
    assert.equal(await inspectRecordingContinuation(h.row,h.cfg,100),'unavailable');
    assert.equal(await inspectRecordingContinuation(h.row,h.cfg,100),'unavailable');
    assert.equal(calls,1);
    t.mock.restoreAll();release();
    await new Promise(r=>setTimeout(r,30));
    assert.equal(await h.inspect(),'missing');
});

test('overlapping inspection of one exact index shares work and never reuses a completed result',supported,async t=>{
    const h=await fixture(t);await h.create();h.row.state='closed';h.row.observedSize=376;
    const real=fs.realpath.bind(fs);let first=true,release,calls=0;
    t.mock.method(fs,'realpath',async p=>{
        calls++;
        if(first){first=false;await new Promise(r=>release=r);}
        return real(p);
    });
    const a=h.inspect(),b=h.inspect();
    assert.equal(calls,1);release();
    assert.deepEqual(await Promise.all([a,b]),['present','present']);
    await fs.truncate(h.file,188);
    assert.equal(await h.inspect(),'changed');
});
