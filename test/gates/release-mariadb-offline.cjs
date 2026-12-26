'use strict';
// Isolated diagnostic, not a fake passing live driver test. It executes the fresh-history DDL on real MariaDB without opening any socket.
const a=require('node:assert/strict'),fs=require('node:fs'),p=require('node:path'),os=require('node:os'),cp=require('node:child_process'),{createHash}=require('node:crypto');
const hash=b=>createHash('sha256').update(b).digest('hex');
async function main(args){
 if(args.length===1&&args[0]==='--plan'){console.log('Linux x86_64, signed MariaDB 11.5.2; fresh temporary data only. Offline DDL, generated/indexed data, triggers and cold-copy reopen. No network/TypeORM handshake, concurrent connections, or logical dump proof.');return;}
 const base=args[0],root=p.resolve(__dirname,'../..');a.ok(args.length===1&&process.platform==='linux'&&process.arch==='x64'&&process.getuid()!==0&&p.isAbsolute(base)&&fs.realpathSync(base)===base);
 a.ok(!['config.yml','config.yaml','config.json'].some(k=>fs.existsSync(p.join(root,'config',k))));const rd=p.join(root,'dist/db/migrations/mysql');
 const {DataSource}=require('typeorm'),{format}=require('mysql2'),ds=new DataSource({type:'mysql',database:'qa_r60',synchronize:false});const qr=ds.driver.createQueryRunner('master');
 const files=fs.readdirSync(rd).filter(n=>/^\d+-.*\.js$/.test(n)).sort();a.equal(files.length,83);a.equal(files[68].slice(0,13),'1794900020000');
 const batches=[],paceReads=new Set();let batch;
 const take=(sql,values)=>{a.equal(typeof sql,'string');a.ok(!/^\s*(?:USE|DROP DATABASE|SELECT.*INTO OUTFILE|LOAD DATA|INSTALL\s+(?:PLUGIN|SONAME))/i.test(sql));batch.push(values?.length?format(sql,values):sql);return [];};
 const q={query:take,createTable:(t,ifMissing=false,fk=true)=>{a.equal(ifMissing,false);a.ok(!t.columns.some(x=>x.asExpression));return take(qr.createTableSql(t,fk).query);},createIndex:(t,i)=>take(qr.createIndexSql(t,i).query),
  getTable:async t=>{a.ok(['download_share_control','download_share'].includes(t));paceReads.add(t);return {findColumnByName:n=>{a.equal(n,'nextPaceMs');return undefined;}};},
  manager:{createQueryBuilder:()=>{let name,v;const b={insert:()=>b,into:t=>{name=t;return b;},values:r=>{v=r;return b;},execute:()=>{a.equal(name,'download_share_control');a.deepEqual(v,{id:1,stopped:false});return take('INSERT INTO download_share_control(id,stopped) VALUES (1,0)');}};return b;}}};
 for(const f of files){const C=Object.values(require(p.join(rd,f)))[0];batch=[];await new C().up(q);batches.push(batch);}
 a.equal(paceReads.size,2);
 const dir=fs.mkdtempSync(p.join(os.tmpdir(),'epg-r60-offline-'));fs.chmodSync(dir,0o700);a.ok(!/['"\\\r\n]/.test(dir));const file=p.join(dir,'files'),d0=p.join(dir,'primary'),old=p.join(dir,'oldclone'),newer=p.join(dir,'newclone');
 const exe=p.join(base,'bin/mariadbd'),env={HOME:dir,TMPDIR:dir,LC_ALL:'C',PATH:p.join(base,'bin')+':/usr/bin:/bin'};
 function boot(data,sql,expectFailure){const text=sql.map(s=>{a.ok(!/\n\s*(?:-- |#)/.test(s));return s.trim().replace(/\r?\n[ \t]*/g,' ').replace(/;$/,'')+';';}).join('\n')+'\n';
  const r=cp.spawnSync(exe,['--no-defaults','--bootstrap','--skip-networking','--skip-log-bin','--feedback=OFF','--basedir='+base,'--datadir='+data,'--secure-file-priv='+file,'--local-infile=0','--innodb-buffer-pool-size=32M'],{env,cwd:dir,input:text,encoding:'utf8',timeout:55000,maxBuffer:1024*1024});
  if(expectFailure){a.notEqual(r.status,0);a.match(r.stderr,expectFailure);}else if(r.status!==0)throw Error('bootstrap failed: '+(r.error?.code??r.status)+' '+r.stderr.slice(-1900));}
 function proof(data,label,expression,expected){const f=p.join(file,label+'.txt');a.ok(!fs.existsSync(f));boot(data,['USE qa_r60',`SELECT ${expression} INTO OUTFILE '${f}'`]);const v=fs.readFileSync(f,'utf8').trim();a.equal(v,expected,label);return v;}
 const snap=from=>{const rows=[];function walk(d){for(const n of fs.readdirSync(d).sort()){const f=p.join(d,n),st=fs.lstatSync(f);if(st.isDirectory())walk(f);else{a.ok(st.isFile()&&!st.isSymbolicLink());rows.push([p.relative(from,f),st.size,hash(fs.readFileSync(f))]);}}}walk(from);return hash(JSON.stringify(rows));};
 const cold=(s,t)=>{a.ok(!fs.existsSync(t));const h=snap(s);fs.cpSync(s,t,{recursive:true,errorOnExist:true,force:false});a.equal(snap(t),h);a.equal(snap(s),h);};
 try{fs.mkdirSync(file);fs.mkdirSync(d0);
 const ver=cp.spawnSync(exe,['--no-defaults','--version'],{env,encoding:'utf8',timeout:3000});a.equal(ver.status,0);a.match(ver.stdout,/11\.5\.2-MariaDB/);
 const init=cp.spawnSync(p.join(base,'scripts/mariadb-install-db'),['--no-defaults','--basedir='+base,'--datadir='+d0,'--auth-root-authentication-method=normal','--skip-networking','--skip-test-db'],{env,cwd:dir,timeout:60000,encoding:'utf8'});a.equal(init.status,0,'fresh initialization');
 const tables='(SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE())',triggers='(SELECT COUNT(*) FROM information_schema.triggers WHERE trigger_schema=DATABASE())';
 boot(d0,['CREATE DATABASE qa_r60 CHARACTER SET utf8mb4','USE qa_r60',...batches.slice(0,69).flat(),"INSERT INTO recorded(id,channelId,startAt,endAt,duration,name,halfWidthName,isRecording) VALUES (11,42,1000,3000,2000,'fixture','fixture',0)","INSERT INTO video_file(id,recordedId,parentDirectoryName,filePath,type,name,size) VALUES(12,11,'qa','qa.ts','ts','TS',188)"]);
 // No fabricated TypeORM migration history is written. Counts exclude the migrations table managed by the online runner.
 proof(d0,'old',`CONCAT(${tables},':',${triggers},':',(SELECT size FROM video_file WHERE id=12))`,'55:0:188');cold(d0,old);
 boot(d0,['USE qa_r60',...batches.slice(69).flat()]);proof(d0,'ddl',`CONCAT(${tables},':',${triggers})`,'63:5');
 boot(d0,['USE qa_r60',"INSERT INTO download_share(id,tokenHash,videoFileId,recordedId,createdBy,fileFingerprint,createdAt,expiresAt,limitsJson,stateJson) VALUES ('fixture','fixture',12,11,7,'fixture',1,2,'{}','{}')"]);
 proof(d0,'missingActive','activeSlotCount FROM download_share WHERE id=\'fixture\'','65');
 boot(d0,['USE qa_r60',"UPDATE download_share SET stateJson='{\u0022active\u0022:[]}' WHERE id='fixture'"]);proof(d0,'emptyActive','activeSlotCount FROM download_share WHERE id=\'fixture\'','0');
 boot(d0,['USE qa_r60',"UPDATE download_share SET stateJson='not-json' WHERE id='fixture'"]);proof(d0,'invalidActive','activeSlotCount FROM download_share WHERE id=\'fixture\'','65');
 boot(d0,['USE qa_r60',"UPDATE download_share SET revokedAt=4,revokedReason='manual' WHERE id='fixture'","INSERT INTO auto_encode_outbox(recordedId,delivery,state,digest,payload) VALUES (11,'offline','review',REPEAT('a',64),'fixture')"]);
 boot(d0,['USE qa_r60','DELETE FROM video_file WHERE id=12'],/AutoEncodeSourceHeld/);
 proof(d0,'held',`CONCAT((SELECT COUNT(*) FROM video_file WHERE id=12),':',(SELECT COUNT(*) FROM download_share_audit WHERE event='revoked'))`,'1:1');cold(d0,newer);
 proof(old,'oldReopen',`CONCAT(${tables},':',${triggers},':',(SELECT size FROM video_file WHERE id=12))`,'55:0:188');
 boot(newer,['USE qa_r60','DELETE FROM recorded WHERE id=11'],/AutoEncodeSourceHeld/);
 boot(newer,['USE qa_r60',"UPDATE auto_encode_outbox SET state='retired' WHERE recordedId=11",'DELETE FROM video_file WHERE id=12']);proof(newer,'retired','COUNT(*) FROM video_file WHERE id=12','0');
 console.log(JSON.stringify({engine:'11.5.2-MariaDB',sourceMigrationBodies:83,legacy:69,delta:14,tablesWithoutTypeormHistory:[55,63],candidateTriggers:5,activeArrayValues:[65,0,65],revocationAuditCount:1,heldOriginalProtected:true,retiredCloneDelete:true,oldAndNewColdCopyReopened:true,logicalDump:false,driverConnection:false,concurrentSessions:false,actualApp:false}));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
