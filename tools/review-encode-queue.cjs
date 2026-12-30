'use strict';
// Never start an encoder, register output, access recording paths, or edit the
// source. Inspect a cold, dedicated copy. --prepare writes only a NEW directory.
const fs=require('node:fs'),p=require('node:path'),crypto=require('node:crypto');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const legacy='encodeQueue.json',dbName=legacy+'.v2.sqlite',identity=dbName+'.identity';
const number=n=>Number.isSafeInteger(n)&&n>0&&n<Number.MAX_SAFE_INTEGER;
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
const refuse=()=>{throw Error('Unverified queue or incomplete cold copy; no successor approved');};
function inspect(dir,prepared=false){
 if(!p.isAbsolute(dir)||fs.realpathSync(dir)!==p.normalize(dir)||!fs.lstatSync(dir).isDirectory())refuse();
 const names=fs.readdirSync(dir).filter(n=>!prepared||!['review-evidence','REVIEWED.json'].includes(n)).sort();if(!names.length||names.some(n=>![legacy,dbName,identity].includes(n)))refuse();
 const hashes={};for(const n of names){const f=p.join(dir,n),st=fs.lstatSync(f);if(!st.isFile()||st.nlink!==1||st.size>64*1024*1024)refuse();hashes[n]=sha(fs.readFileSync(f));}
 let snapshot,kind,revision=null;
 if(!names.includes(dbName)&&!names.includes(identity)){
    const old=JSON.parse(fs.readFileSync(p.join(dir,legacy),'utf8'));
    if(old.format!==undefined)refuse();
    snapshot={...old,claims:{}};kind='legacy-ambiguous';
 }else{
    if(!names.includes(dbName)||!names.includes(identity))refuse();
    const db=new(require('better-sqlite3'))(p.join(dir,dbName),{readonly:true,fileMustExist:true,timeout:100});
    try{
       if(db.pragma('journal_mode',{simple:true})!=='delete'||db.pragma('quick_check(1)',{simple:true})!=='ok')refuse();
       const row=db.prepare('SELECT * FROM ledger WHERE singleton=1').get();
       if(!row||!uuid(row.id)||row.id!==fs.readFileSync(p.join(dir,identity),'utf8')||row.legacy!==(hashes[legacy]??'absent')||
           !Number.isSafeInteger(row.revision)||row.revision<0||sha(row.data)!==row.digest)refuse();
       snapshot=JSON.parse(row.data);if(snapshot.format!==2)refuse();
       const withReceipts=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='auto_encode_receipt_v1'").get();
       if((snapshot.receiptVersion!==undefined&&snapshot.receiptVersion!==1)||withReceipts!==(snapshot.receiptVersion===1))refuse();kind='verified-v2';revision=row.revision;
    }finally{db.close();}
 }
 if(!number(snapshot.idCnt)||!Array.isArray(snapshot.items)||!snapshot.claims||Array.isArray(snapshot.claims)||typeof snapshot.claims!=='object')refuse();
 const ids=new Set(),jobs=[],pending=[];let next=snapshot.idCnt;
 for(const v of snapshot.items){
    if(!v||!number(v.encodeId)||!number(v.recordedId)||!number(v.sourceVideoFileId)||!v.mode||typeof v.mode!=='string'||
       typeof v.parentDir!=='string'||typeof v.removeOriginal!=='boolean'||(v.directory!==undefined&&typeof v.directory!=='string')||ids.has(v.encodeId))refuse();
    ids.add(v.encodeId);next=Math.max(next,v.encodeId+1);
    const disposition=kind==='legacy-ambiguous'||Object.hasOwn(snapshot.claims,v.encodeId)?'archive-after-manual-review':'never-started';
    jobs.push({id:v.encodeId,recordedId:v.recordedId,sourceVideoFileId:v.sourceVideoFileId,disposition});
    if(disposition==='never-started')pending.push(v);
 }
 for(const [key,val] of Object.entries(snapshot.claims))if(!ids.has(Number(key))||String(Number(key))!==key||!uuid(val))refuse();
 if(!number(next))refuse();
 const report={kind,revision,next,jobs,hashes,...(snapshot.receiptVersion===1?{requiresAppDatabaseReconciliation:true}:{})};return {report,reviewDigest:sha(JSON.stringify(report)),pending};
}
function verify(dir,expectedSource,expectedRecord,expectedSuccessor){
 if(!/^[0-9a-f]{64}$/.test(expectedSource??'')||!/^[0-9a-f]{64}$/.test(expectedSuccessor??'')||!expectedRecord)refuse();
 const evidence=p.join(dir,'review-evidence'),file=p.join(dir,'REVIEWED.json');
 if(!fs.lstatSync(file).isFile()||fs.lstatSync(file).nlink!==1||fs.lstatSync(file).size>32*1024*1024)refuse();
 const receipt=JSON.parse(fs.readFileSync(file,'utf8')),old=inspect(evidence),next=inspect(dir,true);
 if(old.report.requiresAppDatabaseReconciliation||next.report.requiresAppDatabaseReconciliation)refuse();
 if(receipt.reviewDigest!==expectedSource||receipt.reviewRecord!==expectedRecord||receipt.successorDigest!==expectedSuccessor||
    receipt.policy!=='archive-reviewed-never-redispatch'||typeof receipt.reviewRecord!=='string'||
    !/^[a-zA-Z0-9_.:-]{1,80}$/.test(receipt.reviewRecord)||old.reviewDigest!==receipt.reviewDigest||
    next.reviewDigest!==receipt.successorDigest||next.report.kind!=='verified-v2'||next.report.next!==old.report.next||
    next.report.jobs.some(j=>j.disposition!=='never-started')||
    JSON.stringify(next.pending)!==JSON.stringify(old.pending)||JSON.stringify(old.report.jobs)!==JSON.stringify(receipt.jobs))refuse();
 return {verified:true,reviewDigest:expectedSource,reviewRecord:expectedRecord,successorDigest:expectedSuccessor,archived:old.report.jobs.length-old.pending.length,pending:old.pending.length};
}
async function main([mode,source,destination,expected,record,ack,...rest]){
 if(mode==='--help'&&!source){console.log('Read-only: --inspect ABSOLUTE_COLD_DIRECTORY. Prepare NEW SIBLING, not in-place: --prepare ABSOLUTE_COLD_DIRECTORY ABSOLUTE_NEW_DIRECTORY REVIEW_SHA256 CHANGE_REFERENCE --all-writers-stopped-and-outputs-reconciled. Read-only: --verify ABSOLUTE_PREPARED_DIRECTORY APPROVED_SOURCE_SHA256 CHANGE_REFERENCE PINNED_SUCCESSOR_SHA256');return;}
 if(mode==='--verify'&&source&&destination&&expected&&record&&!ack&&!rest.length){console.log(JSON.stringify(verify(source,destination,expected,record)));return;}
 if((mode!=='--inspect'&&mode!=='--prepare')||!source||rest.length)refuse();
 const value=inspect(source);
 if(mode==='--inspect'){if(destination||expected||record||ack)refuse();console.log(JSON.stringify({...value.report,reviewDigest:value.reviewDigest},null,2));return;}
 if(value.report.requiresAppDatabaseReconciliation)throw Error('Application database and automatic receipts must be reconciled together; standalone successor refused');
 if(expected!==value.reviewDigest||!record||!/^[a-zA-Z0-9_.:-]{1,80}$/.test(record)||ack!=='--all-writers-stopped-and-outputs-reconciled'||
    !destination||!p.isAbsolute(destination)||p.normalize(destination)!==destination||p.dirname(source)!==p.dirname(destination)||
    p.basename(destination).startsWith('.')||fs.existsSync(destination))refuse();
 // Archive every source byte. The administrator reviews actual recording/DB,
 // descendants and writer ownership out-of-band; a digest is NOT that proof.
 fs.mkdirSync(destination,{mode:0o700});
 const archive=p.join(destination,'review-evidence');fs.mkdirSync(archive,{mode:0o700});
 for(const [name,h] of Object.entries(value.report.hashes)){
   const copy=p.join(archive,name);fs.copyFileSync(p.join(source,name),copy,fs.constants.COPYFILE_EXCL);
   fs.chmodSync(copy,0o600);if(sha(fs.readFileSync(copy))!==h)refuse();
 }
 if(inspect(source).reviewDigest!==expected||inspect(archive).reviewDigest!==expected)refuse();
 require('reflect-metadata');const Store=require('../dist/model/service/encode/EncodeQueueStoreModel').default;
 const ledger=new Store({});ledger.filePath=p.join(destination,legacy);
 await ledger.load();const next={format:2,idCnt:value.report.next,items:value.pending,claims:{}};
 await ledger.save(next);if(JSON.stringify(await ledger.load())!==JSON.stringify(next))refuse();
 const receipt={policy:'archive-reviewed-never-redispatch',reviewDigest:expected,successorDigest:inspect(destination,true).reviewDigest,reviewRecord:record,jobs:value.report.jobs};
 fs.writeFileSync(p.join(destination,'REVIEWED.json'),JSON.stringify(receipt,null,2),{mode:0o600,flag:'wx',flush:true});
 console.log(JSON.stringify({prepared:true,...verify(destination,expected,record,receipt.successorDigest)}));
}
if(require.main===module)main(process.argv.slice(2)).catch(err=>{console.error(err.message);process.exitCode=2;});
module.exports={inspect,verify,main};
