'use strict';
require('reflect-metadata');
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{createHash}=require('node:crypto');
const {previewConfigured}=require('../../dist/model/service/playback/ContinuationPreviewConfig');
const {verifyContinuationOpen}=require('../../dist/model/service/ContinuationFileRead');
const {referenceBootIdentity}=require('../../dist/model/operator/storage/ReferenceBootIdentity');
const {recoverPublication,recoverRetainedOriginalToAlternative}=require('../../dist/model/operator/storage/StoragePublishRecovery');
const Worker=require('../../dist/model/operator/storage/StoragePublishRetryModel').default;
const {RecordingReferenceJournal}=require('../../dist/model/operator/storage/RecordingReferenceJournal');
const srcDir=path.resolve(__dirname,'../..'),yaml=require('js-yaml');
test('Windows config: documented examples parse to a TCP port and literal FFmpeg path, without changing auth',()=>{
 const doc=fs.readFileSync(path.join(srcDir,'doc/windows-setup.md'),'utf8'),sample=[...doc.matchAll(/\x60\x60\x60yaml[^\S\r\n]*\r?\n([\s\S]*?)\x60\x60\x60/g)].map(m=>m[1]).find(x=>/^\s*port:/m.test(x)),v=yaml.load(sample);
 assert.equal(v.port,8888);assert.equal(v.ffmpeg,String.raw`C:\ffmpeg\ffmpeg.exe`);assert.equal(v.auth,undefined);
 const config={port:8888,auth:{enabled:false}};assert.equal(previewConfigured(config),false);assert.deepEqual(config,{port:8888,auth:{enabled:false}});
});
test('Windows release fences before lookup or IO even when POSIX-only recovery flags were copied',async()=>{
 // Actual Windows uses the native value. Else exercise the platform predicate only; this is NOT NTFS proof.
 const orig=Object.getOwnPropertyDescriptor(process,'platform');
 const config={auth:{enabled:true},recording:{storageContinuationReadEnabled:true,storageContinuationPreviewEnabled:true,storageContinuationPreviewRouting:'single-service',storagePublishRetryEnabled:true}};
 const forbid=()=>{assert.fail('unexpected I/O or scheduler work');}, trap=new Proxy({}, {get:forbid});
 try{
   if(process.platform!=='win32')Object.defineProperty(process,'platform',{value:'win32'});
   const w=new Worker({getLogger:()=>({system:{}})},trap,trap,trap,trap,trap,trap);
   w.start();assert.equal(w.timer,null);assert.equal(w.isBusy(),false);await w.runOnce();w.stop();
   assert.equal(previewConfigured(config),false);
   assert.equal(referenceBootIdentity(),undefined);
   await assert.rejects(verifyContinuationOpen(1,1,{config:()=>config,sessions:trap,records:trap,acquire:forbid},()=>false,{}),/ContinuationReadDisabled/);
   await assert.rejects(recoverPublication(trap,trap,1,trap,forbid,1),/StorageRecoveryUnsupportedPlatform/);
   await assert.rejects(recoverRetainedOriginalToAlternative(trap,trap,trap,1,'a'.repeat(64),'elsewhere',forbid,1),/StorageRecoveryUnsupportedPlatform/);
 }finally{Object.defineProperty(process,'platform',orig);}
});
test('cold file restore to new private roots preserves config, media bytes and unresolved reference pair; wrong marker is rejected',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'epg-cold-fixture-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dirs=['before','backup','restored','mixed'].map(n=>{const d=path.join(root,n);fs.mkdirSync(d);return d;});
 const [live,backup,restored,mixed]=dirs,base='recording-reference-journal.db';
 const j=new RecordingReferenceJournal(path.join(live,base));try{j.grant('synthetic-owner','synthetic-token',17);}finally{j.close();}
 fs.writeFileSync(path.join(live,'config.yml'),'port: 8888\nauth:\n  enabled: false\n');fs.writeFileSync(path.join(live,'fixture.ts'),Buffer.alloc(188*4,0x47));
 const list=[base,base+'.identity','config.yml','fixture.ts'];
 const hashes=dir=>list.map(f=>createHash('sha256').update(fs.readFileSync(path.join(dir,f))).digest('hex'));
 const copy=(a,b,list)=>list.forEach(f=>fs.copyFileSync(path.join(a,f),path.join(b,f),fs.constants.COPYFILE_EXCL));
 const h=hashes(live);copy(live,backup,list);copy(backup,restored,list);assert.deepEqual(hashes(restored),h);
 const r=new RecordingReferenceJournal(path.join(restored,base));try{assert.deepEqual(r.load(),[17]);}finally{r.close();}
 assert.equal(yaml.load(fs.readFileSync(path.join(restored,'config.yml'),'utf8')).auth.enabled,false);
 copy(backup,mixed,[base]);fs.writeFileSync(path.join(mixed,base+'.identity'),'00000000-0000-0000-0000-000000000000\n');
 assert.throws(()=>new RecordingReferenceJournal(path.join(mixed,base)),/RecordingReferenceMarkerMismatch/);
 assert.deepEqual(hashes(live),h);assert.deepEqual(hashes(backup),h);
});

test('loopback restriction only accepts a real file boolean, templates never enable it',()=>{
 const Configuration=require('../../dist/model/Configuration').default;
 const {CONFIG_SCHEMA,YML_ONLY_REASON_CATEGORY}=require('../../dist/model/config/ConfigSchema');
 const entry=CONFIG_SCHEMA.find(e=>e.key==='listenLoopbackOnly');assert.equal(entry.editable,'ymlOnly');assert.equal(YML_ONLY_REASON_CATEGORY[entry.reason],'safety');
 assert.throws(()=>Configuration.prototype.formatConfig.call({}, {listenLoopbackOnly:'false'}),/listenLoopbackOnly must be a YAML boolean/);
 for(const f of ['config.yml.template','config-win.yml.template']) {
     const parsed=yaml.load(fs.readFileSync(path.join(srcDir,'config',f),'utf8'));
     assert.equal(parsed.listenLoopbackOnly,undefined);
 }
});
