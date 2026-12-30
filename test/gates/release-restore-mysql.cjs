'use strict';
// No host/port, existing database, drop, option file or external file inputs.
// All test schemas are created in an exclusively owned, newly initialized datadir.
require('reflect-metadata');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{createHash,randomUUID}=require('node:crypto');
const {spawnSync,spawn}=require('node:child_process'),assert=require('node:assert/strict');
const {DataSource}=require('typeorm'),mysql=require('mysql2/promise');
const {sandbox}=require('./mysql-sandbox.cjs');
const sha=x=>createHash('sha256').update(x).digest('hex'), sleep=ms=>new Promise(r=>setTimeout(r,ms));
const WIN=process.platform==='win32', exe=n=>n+(WIN?'.exe':'');
const root=path.resolve(__dirname,'../..'),dir=path.join(root,'dist','db','migrations','mysql');
const tip=1794900020000; // actual common release base 2e1def87 (69 migrations), not an arbitrary "production DB"
const files=fs.readdirSync(dir).filter(x=>/^\d+-.*\.js$/.test(x)).sort(), m=f=>Object.values(require(path.join(dir,f)))[0];
async function gates(o,binDir){
 const maria=o.family==='mariadb',ep=o.socketPath, cli=['--no-defaults',...(maria?[]:['--no-login-paths']),'--protocol='+(WIN?'PIPE':'SOCKET'),'--socket='+(o.pipeName??ep),'--user=root','--default-character-set=utf8mb4'];
 // Optional verified distro compatibility libraries in the dedicated QA archive only; never inherit a user's loader path.
 const compat=path.resolve(binDir,'..','lib','qa-compat');
 const safeEnv={PATH:binDir,...(maria&&fs.existsSync(compat)?{LD_LIBRARY_PATH:compat}:{}),...Object.fromEntries(['SystemRoot','WINDIR','TMP','TEMP','TMPDIR'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]))};
 const c=await mysql.createConnection({socketPath:ep,user:'root',database:o.database,charset:'utf8mb4'});
 const src=o.database,older='qa_r56_legacy',newer='qa_r56_candidate';
 assert.equal(src,'qa_epg');const bootFiles=files.filter(f=>Number(f.slice(0,13))<=tip);
 assert.equal(bootFiles.length,69);assert.equal(files.length,83,'candidate migration set changed; review staging baseline');
 const q=async(s,p)=>(await c.query(s,p))[0];
 const apply=async(db,list)=>{
   const ds=await new DataSource({type:'mysql',database:db,username:'root',connectorPackage:'mysql2',extra:{socketPath:ep,connectionLimit:2},
     entities:[path.join(root,'dist','db','entities','**','*.js')],migrations:list.map(m),synchronize:false}).initialize();
   try{return (await ds.runMigrations({transaction:'none'})).length;}finally{await ds.destroy();}
 };
 // Snapshot all table definitions, rows, AUTO_INCREMENT and trigger declarations; only finite synthetic data.
 const snap=async(db)=>{
   assert.ok([src,older,newer].includes(db));await q('USE '+db);
   const names=(await q('SHOW FULL TABLES')).map(row=>Object.values(row)[0]).sort();const tables={};
   for(const t of names){assert.match(t,/^[a-zA-Z_0-9]+$/);const qt='\x60'+t+'\x60';
     const [ddl]=await q('SHOW CREATE TABLE '+qt), rows=await q('SELECT * FROM '+qt);
     tables[t]={ddl:sha(ddl['Create Table']),rows:sha(rows.map(r=>JSON.stringify(r)).sort().join('\n')),count:rows.length};}
   const triggers=await q('SELECT TRIGGER_NAME,ACTION_TIMING,ACTION_ORDER,EVENT_MANIPULATION,EVENT_OBJECT_TABLE,ACTION_STATEMENT,DEFINER,SQL_MODE FROM information_schema.triggers WHERE trigger_schema=? ORDER BY TRIGGER_NAME',[db]);
   return {tables,triggers};
 };
 function command(name,args,input){const r=spawnSync(path.join(binDir,exe(maria?(name==='mysqldump'?'mariadb-dump':'mariadb'):name)),[...cli,...args],{encoding:null,input,env:safeEnv,timeout:45000,maxBuffer:12*1024*1024});
   assert.equal(r.status,0,r.error?.message||r.stderr?.toString().slice(-700));return r.stdout;}
 const dump=()=>command('mysqldump',['--single-transaction','--triggers','--routines','--events',...(maria?[]:['--set-gtid-purged=OFF']),'--no-tablespaces','--hex-blob','--skip-dump-date','--skip-add-drop-table',src]);
 // Private in-memory backup bytes from a constant source; never replay over an existing schema.
 async function restore(db,data,expectedDigest){assert.ok([older,newer].includes(db));assert.equal(sha(data),expectedDigest);
   await q('CREATE DATABASE '+db+' CHARACTER SET utf8mb4');command('mysql',[db],data);}
 try{
   assert.equal(await apply(src,bootFiles),69);
   await q("INSERT INTO recorded(id,channelId,startAt,endAt,duration,name,halfWidthName,isRecording) VALUES (11,42,1000,3000,2000,'録画・合成','fixture',0)");
   await q("INSERT INTO video_file(id,recordedId,parentDirectoryName,filePath,type,name,size) VALUES (12,11,'fixture','架空.ts','ts','TS',188)");
   await q("INSERT INTO reserve(id,updateTime,channelId,channel,channelType,startAt,endAt,name,conflictPolicy) VALUES(13,1000,42,'fixture','GR',6000,7000,'合成予約','STRICT')");
   await q("INSERT INTO app_setting(`key`,value,updatedAt) VALUES ('r56-fixture','{\"marker\":\"isolated\"}',1000)");
   const pre=await snap(src),b0=dump(),h0=sha(b0);
   await assert.rejects(restore(older,Buffer.concat([b0,Buffer.from('!')]),h0));
   assert.equal(await apply(src,files),14);assert.equal(await apply(src,files),0);
   await q('USE '+src);
   for(const t of ['recorded','video_file','app_setting']){const now=await snap(src);assert.deepEqual(now.tables[t],pre.tables[t],t);}
   const [reserve]=await q('SELECT name,relayAncestorProgramIds FROM reserve WHERE id=13');assert.equal(reserve.name,'合成予約');assert.equal(reserve.relayAncestorProgramIds,null);
   await q("INSERT INTO download_share (id,tokenHash,videoFileId,recordedId,createdBy,fileFingerprint,createdAt,expiresAt,limitsJson,stateJson) VALUES ('opaque-fixture','opaque-fixture',12,11,7,'fixture',1000,2000,'{}','{}')");
   await q("INSERT INTO notification_queue(targetName,eventType,payload,status,attempts,nextAttemptAt,createdAt,updatedAt) VALUES ('dummy','share','{}','pending-share-v1',0,1000,1000,1000)");
   const dsOptions={type:'mysql',database:src,username:'root',connectorPackage:'mysql2',extra:{socketPath:ep,connectionLimit:2},
     entities:[path.join(root,'dist','db','entities','**','*.js')],synchronize:false};
   const receiverDir=fs.mkdtempSync(path.join(os.tmpdir(),'epg-r58-mysql-'));let d1,d2;
   try{
      d1=await new DataSource(dsOptions).initialize();d2=await new DataSource(dsOptions).initialize();
      console.log('auto encode outbox contract',JSON.stringify(await require('../support/auto-encode-outbox-probe.cjs').contract(d1,d2,receiverDir,4401)));
   }finally{if(d2?.isInitialized)await d2.destroy();if(d1?.isInitialized)await d1.destroy();fs.rmSync(receiverDir,{recursive:true,force:true});}
   const after=await snap(src),b1=dump(),h1=sha(b1);
   await restore(older,b0,h0);assert.deepEqual(await snap(older),pre);
   await restore(newer,b1,h1);assert.deepEqual(await snap(newer),after);
   assert.equal(await apply(older,bootFiles),0);assert.equal(await apply(newer,files),0);
   // Re-open both restored databases, confirming their actual legacy/current migration histories.
   await q('USE '+newer);await q("UPDATE download_share SET revokedAt=1600,revokedReason='manual' WHERE id='opaque-fixture'");
   assert.equal(Number((await q("SELECT count(*) n FROM download_share_audit WHERE event='revoked'"))[0].n),1);
   assert.equal(Number((await q("SELECT count(*) n FROM notification_queue WHERE status='pending-share-v1'"))[0].n),1);
   assert.deepEqual((await q('SELECT state FROM auto_encode_outbox ORDER BY recordedId')).map(r=>r.state),['retired','review','review','retired']);
   await assert.rejects(q('DELETE FROM video_file WHERE id=14402'),/AutoEncodeSourceHeld/);
   await assert.rejects(q('DELETE FROM recorded WHERE id=4402'),/AutoEncodeSourceHeld/);
   const clone=await new DataSource({...dsOptions,database:newer}).initialize();
   try{const {preserve}=require('../../tools/review-auto-encode.cjs');const view=await preserve(clone,4403);
     await assert.rejects(preserve(clone,4402));await preserve(clone,4403,view.pin,'RESTORE-TEST');
     assert.equal((await clone.getRepository('Recorded').findOneBy({id:4403})).isProtected,true);
     assert.equal((await clone.getRepository('AutoEncodeOutbox').findOneBy({recordedId:4403})).reviewRecord,'keep:RESTORE-TEST');}
   finally{await clone.destroy();}
   assert.deepEqual(await snap(src),after,'verification never modified the upgraded source');
   console.log(JSON.stringify({engine:o.version,platform:process.platform,initialMigrations:69,upgrade:14,pending:0,oldTables:Object.keys(pre.tables).length,newTables:Object.keys(after.tables).length,newTriggers:after.triggers.length,legacyBackupBytes:b0.length,candidateBackupBytes:b1.length,
     restored:'schema, all synthetic rows, indexes, trigger definitions and restored trigger behavior',rollback:'isolated older database restored; no backwards DDL'}));
 }finally{await c.end();}
}
async function windowsSandbox(base,run){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'epg-r56-db-')),data=path.join(tmp,'data'),files=path.join(tmp,'files');
 const pipe='epg_r56_'+randomUUID().replaceAll('-',''),ep='\\\\.\\pipe\\'+pipe;
 const s=path.join(base,'bin',exe('mysqld')),args=['--no-defaults','--basedir='+base,'--datadir='+data,'--skip-networking','--named-pipe=ON','--shared-memory=OFF','--socket='+pipe,'--mysqlx=0','--skip-log-bin','--secure-file-priv='+files,'--innodb-buffer-pool-size=32M','--innodb-redo-log-capacity=32M','--log-error='+path.join(tmp,'server.log')];
 let child,remaining=false,done,cn,verifiedOwner=false;
 try{
   fs.mkdirSync(data);fs.mkdirSync(files);
   const init=spawnSync(s,[...args,'--initialize-insecure'],{timeout:120000,stdio:'ignore'});assert.equal(init.status,0,'private datadir initialization failed');
   child=spawn(s,args,{stdio:'ignore'});remaining=true;
   done=new Promise(resolve=>{child.once('error',()=>{if(!child.pid){remaining=false;resolve();}});child.once('exit',()=>{remaining=false;resolve();});});
   for(let i=0;i<200&&remaining;i++){try{cn=await mysql.createConnection({socketPath:ep,user:'root',connectTimeout:1000});break;}catch{await sleep(100);}}
   assert.ok(cn,'private pipe not connected');
   const [[v]]=await cn.query('SELECT @@datadir d,@@skip_networking n,@@named_pipe p,@@shared_memory m,@@socket sock,VERSION() v');
   assert.equal(fs.realpathSync.native(v.d).toLowerCase(),fs.realpathSync.native(data).toLowerCase());assert.equal(Number(v.n),1);assert.equal(Number(v.p),1);assert.equal(Number(v.m),0);assert.equal(v.sock,pipe);assert.match(v.v,/^8\.4\./);
   verifiedOwner=true;await cn.query('CREATE DATABASE qa_epg');await run({database:'qa_epg',version:v.v,socketPath:ep,pipeName:pipe});
 }finally{
   if(cn){try{if(verifiedOwner)await cn.query('SHUTDOWN');}catch{}try{await cn.end();}catch{}}
   if(remaining){for(let i=0;i<50&&remaining;i++)await sleep(100);if(remaining)child.kill();}
   if(done)await Promise.race([done,sleep(5000)]);
   if(!remaining)fs.rmSync(tmp,{recursive:true,force:true});else throw Error('Test daemon exit unconfirmed; keeping its private datadir');
 }
}
async function main(args){
 if(args.length===1&&args[0]==='--plan'){console.log('No execution. Disposable unconfigured checkout, test-only local disk, MySQL Community 8.4 archive, single-user VM; supply absolute extracted basedir, never an address/DSN. Tests legacy → upgrade → two fresh-schema restores.');return;}
 assert.equal(args.length,1,'Expected extracted MySQL basedir only');const base=args[0];assert.ok(path.isAbsolute(base));
 assert.ok(!['config.yml','config.yaml','config.json'].some(n=>fs.existsSync(path.join(root,'config',n))),'Refusing a configured checkout');
 for(const n of ['mysqld','mysql','mysqldump'])assert.ok(fs.statSync(path.join(base,'bin',exe(n))).isFile());
 if(WIN)await windowsSandbox(base,o=>gates(o,path.join(base,'bin')));
 else await sandbox(path.join(base,'bin','mysqld'),base,o=>gates(o,path.join(base,'bin')));
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={gates};
