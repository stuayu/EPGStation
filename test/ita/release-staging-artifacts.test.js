'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),p=require('node:path'),crypto=require('node:crypto');
const {capacity,inventory,copyCold}=require('../../tools/qualify-windows-release.cjs');
const id=crypto.randomUUID(),fixed=['application/build.txt','config/config.yml','database/app.sql','recordings/f.ts','service/wrapper.yml','data/recording-reference-journal.db','data/recording-reference-journal.db.identity','data/encodeQueue.json.v2.sqlite','data/encodeQueue.json.v2.sqlite.identity','data/operator-lock.db'];
function source(t){const d=fs.realpathSync(fs.mkdtempSync(p.join(os.tmpdir(),'epgqa-r59-')));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 const src=p.join(d,'epgqa-source');fs.mkdirSync(src);for(const x of [d,src])fs.writeFileSync(p.join(x,'.epgstation-qa-id'),id);
 for(const k of fixed){const n=p.join(src,k);fs.mkdirSync(p.dirname(n),{recursive:true});fs.writeFileSync(n,'synthetic '+k);}
 return {src,d};}
test('capacity: peak multiplex × tuner-hours is extra retained original bytes; even positive headroom is only an estimate',()=>{
 const base={freeBytes:300e9,reserveFloorBytes:10e9,otherGrowthBytes:5e9,recoverySpaceBytes:10e9,peakMuxMbps:20,plannedTunerHours:28};
 const [a1,b,c]=capacity({volumes:[base,{...base,freeBytes:200e9},{...base,recoverySpaceBytes:null}]});
 a.equal(a1.retainedBytes,252e9);a.equal(a1.marginBytes,23e9);a.equal(a1.state,'ESTIMATE_ONLY');a.equal(b.state,'INSUFFICIENT');a.equal(c.state,'UNKNOWN');
});
test('separate out-of-band digest verifies a stopped byte snapshot twice, wrong ticket/digest/existing and nested destinations rejected',async t=>{
 const {src,d}=source(t),bak=p.join(d,'epgqa-backup'),restore=p.join(d,'epgqa-restore'),v=await inventory(src,id);
 await a.rejects(copyCold(src,bak,id,'0'.repeat(64)));await a.rejects(inventory(src,crypto.randomUUID()));
 await a.rejects(copyCold(src,p.join(src,'epgqa-nested'),id,v.digest));a.equal(fs.existsSync(bak),false);
 // The actual copy CLI keeps 8 GiB free; low-disk CI cannot exercise it.
 const space=fs.statfsSync(d,{bigint:true});if(space.bavail*space.bsize<8n*1024n**3n+65536n){t.skip('requires 8 GiB free for the synthetic cold-copy rehearsal');return;}
 a.equal((await copyCold(src,bak,id,v.digest)).files,fixed.length);await a.rejects(copyCold(src,bak,id,v.digest));
 a.equal((await copyCold(bak,restore,id,v.digest)).digest,v.digest);a.equal((await inventory(restore,id)).digest,v.digest);
 fs.appendFileSync(p.join(restore,'database/app.sql'),'changed');a.notEqual((await inventory(restore,id)).digest,v.digest);a.equal((await inventory(src,id)).digest,v.digest);
});
test('active/nonregular files and missing either or both journal identities fail closed',async t=>{
 const {src}=source(t),r=p.join(src,'recordings','f.ts'),tmp=p.join(src,'data','db-wal');
 fs.writeFileSync(tmp,'hot');await a.rejects(inventory(src,id),/active database/);fs.unlinkSync(tmp);
 const h=p.join(src,'recordings','second');fs.linkSync(r,h);await a.rejects(inventory(src,id),/shared cold file/);fs.unlinkSync(h);
 if(process.platform!=='win32'){fs.symlinkSync(r,h);await a.rejects(inventory(src,id),/links/);fs.unlinkSync(h);}
 fs.unlinkSync(p.join(src,fixed[5]));await a.rejects(inventory(src,id),/both journal/);fs.unlinkSync(p.join(src,fixed[6]));await a.rejects(inventory(src,id),/both journal/);
});
