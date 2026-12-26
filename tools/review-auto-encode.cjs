'use strict';
// Offline, never against a running installation: no URL, env-based connection,
// encode, notification, file deletion or source opening. Only the named clone.
require('reflect-metadata');
const fs=require('node:fs'),p=require('node:path'),{DataSource,IsNull}=require('typeorm'),{createHash}=require('node:crypto');
const digest=s=>createHash('sha256').update(s).digest('hex');
const refuse=()=>{throw Error('Refused: require an unchanged, never-assigned review and an explicit reviewed staging clone');};
async function preserve(db,id,pin,change){
 if(!Number.isSafeInteger(id)||id<=0)refuse();
 const run=async tx=>{
  const q=tx.getRepository('AutoEncodeOutbox'),r=tx.getRepository('Recorded'),where={recordedId:id,state:'review',ledger:IsNull(),acceptedIds:IsNull(),reviewRecord:IsNull()};
  const entry=await q.findOneBy(where),record=await r.findOneBy({id,isRecording:false});
  if(!entry||!record||digest(entry.payload)!==entry.digest)refuse();
  const b=JSON.parse(entry.payload);if(b.version!==1||b.recordedId!==id||b.reserveId!==record.reserveId)refuse();
  const check=digest(JSON.stringify([id,entry.delivery,entry.owner,entry.digest,record.reserveId,Number(record.startAt),record.recordingStatus,record.endReason,record.isProtected]));
  if(!pin && !change)return {recordedId:id,state:'review',eligible:'never-assigned, keep original and decline automatic encoding',pin:check};
  if(pin!==check||!/^[a-zA-Z0-9_.:-]{1,80}$/.test(change??''))refuse();
  const done=await q.update({...where,delivery:entry.delivery,digest:entry.digest},{state:'retired',reviewRecord:'keep:'+change});
  if(done.affected!==1)refuse();
  if(!record.isProtected){const guard=await r.update({id,reserveId:record.reserveId,isRecording:false,isProtected:false},{isProtected:true});if(guard.affected!==1)refuse();}
  return {recordedId:id,state:'retired',originalProtected:true,encoded:false,change};
 };
 return db.transaction(run);
}
async function main([mode,driver,location,schema,id,expected,ticket,consent,...rest]){
 if(mode==='--help'){console.log('--inspect or --keep-original with --sqlite-copy /ABS/epg_review.sqlite - REC_ID or --mysql-clone ABS_PRIVATE_SOCKET epg_review_NAME REC_ID. --keep-original also requires INSPECTION_SHA CHANGE_REFERENCE --verified-cold-clone. Never supply a live database.');return;}
 if(!['--inspect','--keep-original'].includes(mode)||rest.length||
  (mode==='--inspect'&&(expected||ticket||consent))||(mode==='--keep-original'&&(!expected||!ticket||consent!=='--verified-cold-clone')))refuse();
 let opts;
 if(driver==='--sqlite-copy'){
  if(!p.isAbsolute(location)||fs.realpathSync(location)!==location||p.basename(location)!=='epg_review.sqlite'||
    schema!=='-'||fs.lstatSync(location).nlink!==1||!fs.lstatSync(location).isFile()||
    ['-journal','-wal','-shm'].some(x=>fs.existsSync(location+x)))refuse();
  opts={type:'better-sqlite3',database:location,fileMustExist:true,timeout:40,readonly:mode==='--inspect'};
 }else if(driver==='--mysql-clone'){
  if(!p.isAbsolute(location)||!fs.lstatSync(location).isSocket()||!/^epg_review_[a-zA-Z0-9_]{1,40}$/.test(schema))refuse();
  opts={type:'mysql',connectorPackage:'mysql2',database:schema,username:'root',extra:{socketPath:location,connectionLimit:1}};
 }else refuse();
 const db=await new DataSource({...opts,entities:[p.resolve(__dirname,'../dist/db/entities/*.js')],migrationsRun:false,synchronize:false}).initialize();
 try{if(driver==='--mysql-clone'){const [v]=await db.query('SELECT @@skip_networking AS isolated,DATABASE() AS db');if(Number(v.isolated)!==1||v.db!==schema)refuse();}
  else if((await db.query('PRAGMA journal_mode'))[0].journal_mode!=='delete')refuse();
  console.log(JSON.stringify(await preserve(db,Number(id),expected,ticket)));}
 finally{await db.destroy();}
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=2;});
module.exports={preserve,main};
