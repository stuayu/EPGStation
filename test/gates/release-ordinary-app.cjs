'use strict';
// Build the exact candidate in a fresh checkout first. No production inputs, config, media, routes, or DB account accepted.
require('reflect-metadata');
const fs=require('node:fs'),p=require('node:path'),os=require('node:os'),http=require('node:http'),cp=require('node:child_process');
const a=require('node:assert/strict'),{createHash}=require('node:crypto'),yaml=require('js-yaml'),{DataSource}=require('typeorm');
const {free,childProcess,withLoopback,sleep}=require('./release-mysql-loopback.cjs');
const root=p.resolve(__dirname,'../..'),win=process.platform==='win32',sha=x=>createHash('sha256').update(x).digest('hex');
const sample='R59 synthetic recording',sid=3273601024,service={id:sid,serviceId:1024,networkId:32736,type:1,name:'R59 QA',channel:{type:'GR',channel:'27'},remoteControlKeyId:1,hasLogoData:false};
async function tuner(payload){
 const paths={},apis={'/status':'getStatus','/tuners':'getTuners','/services':'getServices','/programs':'getPrograms','/channels':'getChannels','/version':'getVersion','/events/stream':'getEventsStream','/services/{id}/stream':'getServiceStream','/services/{id}':'getService','/config/server':'getServerConfig'};
 for(const [pt,id] of Object.entries(apis))paths[pt]={parameters:[],get:{operationId:id,tags:[pt.endsWith('/stream')?'stream':'fixture'],parameters:pt.includes('{id}')?[{name:'id',in:'path',type:'integer',required:true}]:[]}};
 const docs={swagger:'2.0',basePath:'/api',paths},tuners=[{index:0,name:'R59 synthetic',types:['GR'],isAvailable:true,isFree:true,isUsing:false,users:[]}];
 const server=http.createServer((req,res)=>{const u=new URL(req.url,'http://127.0.0.1').pathname.replace(/^\/api/,'');
  if(u==='/events/stream'){res.writeHead(200,{'Content-Type':'application/json'});res.write(' ');return;}
  if(u==='/services/'+sid+'/stream'){res.writeHead(200,{'Content-Type':'video/mp2t'});let at=0;const step=Math.max(188,Math.round(payload.length/188/62.5)*188);
   const tick=()=>{if(!res.destroyed&&at<payload.length){const stop=Math.min(payload.length,at+step);res.write(payload.subarray(at,stop));at=stop;}};tick();
   const tim=setInterval(tick,240);res.once('close',()=>clearInterval(tim));return;}
  const value={'/docs':docs,'/tuners':tuners,'/status':{},'/config/server':{},'/version':{current:'3.9.0'},'/services':[service],['/services/'+sid]:service,
   '/channels':[{type:'GR',channel:'27',name:'R59 QA',services:[service]}],'/programs':[]}[u];
  if(value===undefined){res.writeHead(404).end();return;}res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(value));});
 await new Promise((ok,no)=>server.once('error',no).listen(0,'127.0.0.1',ok));
 return {port:server.address().port,close:()=>{server.closeAllConnections();return new Promise(ok=>server.close(ok));}};
}
async function runInstance(o){
 const staged=fs.mkdtempSync(p.join(os.tmpdir(),'epg-r59-app-')),port=await free(),sock=await free();
 const logs=[];let w,tsrv,appStatus;
 const media=p.join(staged,'media'),entry=p.join(staged,'dist','index.js');
 try{
  for(const n of ['config','data','media','thumb','drop','stream','logs','client','testhome'])fs.mkdirSync(p.join(staged,n),{mode:0o700});
  fs.cpSync(p.join(root,'dist'),p.join(staged,'dist'),{recursive:true});fs.cpSync(p.join(root,'client/dist'),p.join(staged,'client/dist'),{recursive:true});
  fs.symlinkSync(p.join(root,'node_modules'),p.join(staged,'node_modules'),win?'junction':'dir');
  for(const n of ['api.yml','package.json','ormconfig.js'])fs.copyFileSync(p.join(root,n),p.join(staged,n));
  for(const n of ['config.yml.template','config-win.yml.template','enc.js.template','operatorLogConfig.sample.yml','epgUpdaterLogConfig.sample.yml','serviceLogConfig.sample.yml']){
   fs.copyFileSync(p.join(root,'config',n),p.join(staged,'config',n));}
  const synth=cp.spawnSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=blue:s=320x180:r=25:d=15','-f','lavfi','-i','sine=frequency=600:duration=15',
   '-threads','1','-c:v','mpeg2video','-c:a','mp2','-f','mpegts','pipe:1'],{timeout:20000,maxBuffer:2*1024*1024});a.equal(synth.status,0,'FFmpeg fixture');
  const bytes=synth.stdout;fs.writeFileSync(p.join(media,'qa.ts'),bytes,{flag:'wx'});tsrv=await tuner(bytes);
  const blocked=Object.fromEntries(['watchHistory','notifications','metadataProviders','annictSync','externalFileImport','updateNotification','epgRealtimeSync','dataBroadcasting','seriesLibrary','programSeriesMapping'].map(x=>[x,false]));
  const tool=n=>process.env.PATH.split(p.delimiter).map(dir=>p.join(dir,n+(win?'.exe':''))).find(file=>fs.existsSync(file));
  const cfg={ffmpeg:tool('ffmpeg'),ffprobe:tool('ffprobe'),listenLoopbackOnly:true,port,socketioPort:sock,mirakurunPath:'http://127.0.0.1:'+tsrv.port,tunerServerType:'mirakurun',dbtype:'mysql',
    mysql:{host:'127.0.0.1',port:o.port,user:'epgqa',password:o.pass,database:'epgqa_broken'},recorded:[{name:'qa',path:media}],thumbnail:p.join(staged,'thumb'),
    dropLog:p.join(staged,'drop'),streamFilePath:p.join(staged,'stream'),auth:{enabled:false,allowAnonymous:false,downloadShare:{enabled:false}},power:{enabled:false},
    dlnaMediaServer:{enabled:false},notifications:{targets:[]},featureFlags:blocked,recording:{storageContinuationReadEnabled:false,storageContinuationPreviewEnabled:false,storagePublishRetryEnabled:false},
    timeSpecifiedStartMargin:0,timeSpecifiedEndMargin:0,isEnabledDropCheck:false,encode:[]};
  const d=p.join(root,'dist/db/migrations/mysql'),migs=fs.readdirSync(d).filter(n=>/^\d+-.+\.js$/.test(n)).sort();a.equal(migs.length,83);
  const ds=await new DataSource({type:'mysql',database:'epgqa_broken',username:'root',password:o.rootPass,extra:{socketPath:o.socketPath},entities:[p.join(root,'dist/db/entities/**/*.js')],
     migrations:migs.slice(0,-1).map(n=>Object.values(require(p.join(d,n)))[0]),synchronize:false}).initialize();
  try{a.equal((await ds.runMigrations({transaction:'none'})).length,82);
   await ds.query("INSERT INTO recorded(id,channelId,startAt,endAt,duration,name,halfWidthName,isRecording) VALUES(11,?,1000,16000,15000,?,?,0)",[sid,sample,sample]);
   await ds.query("INSERT INTO video_file(id,recordedId,parentDirectoryName,filePath,type,name,size) VALUES (12,11,'qa','qa.ts','ts','TS',?)",[bytes.length]);
   await ds.query("INSERT INTO channel(id,serviceId,networkId,name,halfWidthName,hasLogoData,channelTypeId,channelType,channel,type) VALUES (?,1024,32736,'R59 QA','R59 QA',0,0,'GR','27',1)",[sid]);
  }finally{await ds.destroy();}
  const args=['--single-transaction','--triggers','--routines','--events','--set-gtid-purged=OFF','--no-tablespaces','--hex-blob','--skip-dump-date','--skip-add-drop-table','epgqa_broken'];
  const backup=o.adminCli('mysqldump',args),backupPin=sha(backup);
  // An actual pre-change synthetic DB dump; the staged media stays in place. Not a whole-VM rollback exercise.
  const start=async(db)=>{
   cfg.mysql.database=db;fs.writeFileSync(p.join(staged,'config/config.yml'),yaml.dump(cfg),{mode:0o600});
   const policy='(version 1) (allow default) (deny network*) (allow network* (local unix-socket) (remote unix-socket) '+
     [o.port,tsrv.port].map(x=>'(remote tcp "localhost:'+x+'")').join(' ')+' '+[port,sock].map(x=>'(local tcp "localhost:'+x+'")').join(' ')+')';
   const cmd=win?process.execPath:'/usr/bin/sandbox-exec',args=win?[entry]:['-p',policy,process.execPath,entry];
   const env={PATH:process.env.PATH,HOME:p.join(staged,'testhome'),TMPDIR:staged,TEMP:staged,TMP:staged,...Object.fromEntries(['SystemRoot','WINDIR'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]))};
   w=childProcess(cmd,args,{cwd:staged,env,detached:!win,stdio:['ignore','pipe','pipe']});let log='';
   [w.c.stdout,w.c.stderr].forEach(s=>s.on('data',x=>{log=(log+x).slice(-180000);}));logs.push(()=>log);
  };
  async function waitFail(){const exit=await Promise.race([w.done,sleep(22000).then(()=>null)]);a.equal(exit,1,'bootstrap must terminate on unconfirmed DDL; not start GUI');a.match(logs.at(-1)(),/DatabaseInitializationRequiresReview/);}
  await start('epgqa_broken');await waitFail();
  const [hist]=await o.admin.query('SELECT COUNT(*) n FROM epgqa_broken.migrations');a.equal(Number(hist[0].n),82);
  const [tr]=await o.admin.query("SELECT COUNT(*) n FROM information_schema.triggers WHERE trigger_schema='epgqa_broken' AND trigger_name LIKE 'auto_encode_hold_%'");a.equal(Number(tr[0].n),0);
  const [has]=await o.admin.query("SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema='epgqa_broken' AND table_name='auto_encode_outbox'");a.equal(Number(has[0].n),1);
  await o.admin.query("GRANT TRIGGER ON epgqa_broken.* TO 'epgqa'@'127.0.0.1'");
  await start('epgqa_broken');await waitFail(); // Restoring a missing privilege is not a rollback of the partially committed table.
  a.equal(Number((await o.admin.query('SELECT COUNT(*) n FROM epgqa_broken.migrations'))[0][0].n),82);
  a.equal(sha(backup),backupPin);o.adminCli('mysql',['epgqa_restored'],backup);
  // Separate clone: qualify the one-shot migration command used while the Windows wrapper/SCM remains stopped.
  o.adminCli('mysql',['epgqa_preflight'],backup);cfg.mysql.database='epgqa_preflight';
  fs.writeFileSync(p.join(staged,'config/config.yml'),yaml.dump(cfg),{mode:0o600});
  const cli=p.join(staged,'node_modules/typeorm/cli.js'),cliArgs=[cli,'migration:run','-d','./ormconfig.js','--transaction','none'];
  const cliEnv={PATH:process.env.PATH,HOME:p.join(staged,'testhome'),TEMP:staged,TMP:staged,TMPDIR:staged,...Object.fromEntries(['SystemRoot','WINDIR'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]))};
  const preflight=cp.spawnSync(win?process.execPath:'/usr/bin/sandbox-exec',win?cliArgs:['-p','(version 1) (allow default) (deny network*) (allow network* (remote tcp "localhost:'+o.port+'"))',process.execPath,...cliArgs],{cwd:staged,env:cliEnv,timeout:35000,stdio:'ignore'});
  a.equal(preflight.status,0,'one-shot offline-wrapper preflight');
  a.equal(Number((await o.admin.query('SELECT COUNT(*) n FROM epgqa_preflight.migrations'))[0][0].n),83);
  a.equal(Number((await o.admin.query("SELECT COUNT(*) n FROM information_schema.triggers WHERE trigger_schema='epgqa_preflight'"))[0][0].n),5);
  await start('epgqa_restored');const base='http://127.0.0.1:'+port;
  const poll=async fn=>{const end=Date.now()+50000;let last;while(Date.now()<end&&!w.ended){try{const val=await fn();if(val)return val;}catch(e){last=e;}await sleep(200);}throw Error('fixture readiness expired '+(last?.message??''));};
  await poll(async()=>{const x=await fetch(base+'/api/recorded?isHalfWidth=false',{signal:AbortSignal.timeout(1200)});if(x.status!==200)return false;return (await x.json()).records?.some(j=>j.name===sample);});
  for(const expected of [port,sock]){
   let addresses;
   if(win){const cmd="$ErrorActionPreference='Stop';Get-NetTCPConnection -State Listen -LocalPort ([int]$env:EPG_QA_PORT) | ForEach-Object { $_.LocalAddress }";
    const x=cp.spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',cmd],{env:{...process.env,EPG_QA_PORT:String(expected)},encoding:'utf8',timeout:10000});
    a.equal(x.status,0,'test listener inventory');addresses=x.stdout.trim().split(/\s+/);}
   else{const x=cp.spawnSync('/usr/sbin/lsof',['-nP','-a','-iTCP:'+expected,'-sTCP:LISTEN','-Fn'],{encoding:'utf8',timeout:6000});
    a.equal(x.status,0,'test listener inventory');addresses=x.stdout.split(/\n/).filter(r=>r.startsWith('n')).map(r=>r.slice(1).replace(/:\d+$/,''));}
   a.deepEqual(addresses,['127.0.0.1'],'test web/Socket.IO must not bind wildcard or an extra address');
  }
  const auth=await (await fetch(base+'/api/auth')).json();a.equal(auth.enabled,false);a.equal((await fetch(base+'/api/download/admin')).status,404);
  a.equal((await fetch(base+'/api/recording-preview/start/1',{method:'POST'})).status,404);a.equal((await fetch(base+'/api/download/share/'+'A'.repeat(43))).status,404);
  a.equal((await fetch(base+'/api/encode?isHalfWidth=false')).status,200);
  const wanted='R59 timed synthetic';const now=Date.now();
  const added=await fetch(base+'/api/reserves',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({allowEndLack:false,startMarginSec:0,endMarginSec:0,
    timeSpecifiedOption:{name:wanted,channelId:sid,startAt:now+4000,endAt:now+9500}})});
  const ap=await added.json();a.equal(added.status,201,'staged ordinary reservation: '+JSON.stringify(ap));a.ok(ap.reserveId);
  const result=await poll(async()=>{const res=await fetch(base+'/api/recorded?isHalfWidth=false',{signal:AbortSignal.timeout(2000)});if(res.status!==200)return false;
   return (await res.json()).records.find(j=>j.name===wanted&&j.recordingStatus==='completed'&&j.videoFiles?.length===1&&j.videoFiles[0].size>0);});
  a.equal(result.recordingStatus,'completed');const source=result.videoFiles[0];a.ok(source.size>=188*100&&source.size<=bytes.length);
  const range=await fetch(base+'/api/videos/'+source.id+'?isDownload=true',{headers:{Range:'bytes=0-187'}});a.equal(range.status,206);
  a.deepEqual(Buffer.from(await range.arrayBuffer()),bytes.subarray(0,188));
  const full=await fetch(base+'/api/videos/'+source.id+'?isDownload=true',{signal:AbortSignal.timeout(10000)});a.equal(full.status,200);
  const captured=Buffer.from(await full.arrayBuffer());a.equal(captured.length,source.size);a.equal(captured.length%188,0);
  const [stored]=await o.admin.query('SELECT filePath FROM epgqa_restored.video_file WHERE id=? AND recordedId=?',[source.id,result.id]);
  a.equal(stored.length,1);a.equal(p.basename(stored[0].filePath),stored[0].filePath);const disk=fs.readFileSync(p.join(media,stored[0].filePath));a.equal(sha(disk),sha(captured));
  // Fixture starts from the first packet once and never loops. Validate the full captured prefix, not only the first PAT packet.
  a.equal(sha(captured),sha(bytes.subarray(0,captured.length)));
  const observe=(input)=>{const f=cp.spawnSync('ffprobe',['-v','error','-show_frames','-show_entries','frame=media_type,nb_samples','-of','json','-f','mpegts','pipe:0'],{input,timeout:20000,maxBuffer:4*1024*1024});
   a.equal(f.status,0,'decode complete captured TS');const frames=JSON.parse(f.stdout.toString()).frames;
   return {video:frames.filter(x=>x.media_type==='video').length,audioSamples:frames.filter(x=>x.media_type==='audio').reduce((s,x)=>s+Number(x.nb_samples),0)};};
  const decoded=observe(captured);a.deepEqual(decoded,observe(bytes.subarray(0,captured.length)));a.ok(decoded.video>=100&&decoded.audioSamples>=4*44100);
  const [dbRec]=await o.admin.query('SELECT id,isRecording,recordingStatus FROM epgqa_restored.recorded WHERE reserveId=?',[ap.reserveId]);
  a.equal(dbRec.length,1);a.equal(dbRec[0].isRecording,0);a.equal(dbRec[0].recordingStatus,'completed');
  const {chromium}=require(p.join(root,'test/e2e/node_modules/playwright')),b=await chromium.launch();
  try{const ctx=await b.newContext({serviceWorkers:'block'});await ctx.route('**/*',route=>{
   const u=new URL(route.request().url());return u.hostname==='127.0.0.1'&&[port,sock].includes(Number(u.port))?route.continue():route.abort();});
   const page=await ctx.newPage();await page.goto(base+'/#/recorded',{waitUntil:'domcontentloaded'});await page.getByText(sample,{exact:false}).first().waitFor({timeout:20000});await page.getByText(wanted,{exact:false}).first().waitFor({timeout:15000});
   await page.goto(base+'/#/encode',{waitUntil:'domcontentloaded'});await page.getByText('エンコード',{exact:true}).first().waitFor({timeout:10000});await ctx.close();
  }finally{await b.close();}
  const [final]=await o.admin.query('SELECT COUNT(*) n FROM epgqa_restored.migrations');a.equal(Number(final[0].n),83);
  const [guards]=await o.admin.query("SELECT COUNT(*) n FROM information_schema.triggers WHERE trigger_schema='epgqa_restored'");a.equal(Number(guards[0].n),5);
  a.equal(sha(fs.readFileSync(p.join(media,'qa.ts'))),sha(bytes));
  appStatus={engine:o.version,actualStartup:true,existingRecordInBrowser:true,newReservationRecorded:true,recordedSize:source.size,verifiedRange:188,allNewRecordingBytesMatch:true,decoded,encodeView:true,appAndDbBindings:'127.0.0.1',outboundRestriction:win?'VM firewall and process sockets require independent Windows proof':'macOS sandbox restricted to fixture TCP and local IPC',brokenMigrations:82,offlineWrapperPreflightMigrations:83,restoreMigrations:83,restoredTriggers:5,legacyDumpBytes:backup.length,mediaBytes:bytes.length};
 }catch(e){
  // Filter credentials, recording/user paths and SQL text from diagnostics. Only fixed fixture paths/err kinds are needed.
  const tail=(logs.at(-1)?.()??'').split('\n').filter(v=>/Error|error|WARN|FATAL/.test(v)).slice(-8).map(v=>v.replaceAll(o.pass,'[redacted]').replaceAll(o.rootPass,'[redacted]'));
  throw Error(e.message+'; fixture diagnostics: '+tail.join(' | '));
 }finally{
  if(w&&!w.ended){w.c.kill('SIGTERM');await Promise.race([w.done,sleep(12000)]);if(!w.ended){w.c.kill('SIGKILL');await Promise.race([w.done,sleep(3000)]);}}
  if(tsrv)await tsrv.close();
  if(w&&!w.ended)throw Error('test application exit unconfirmed; retained temporary fixture');
  if(!win&&w?.c.pid){let survivors=true;for(let i=0;i<50&&survivors;i++){const probe=cp.spawnSync('/bin/ps',['-A','-o','pgid='],{encoding:'utf8',timeout:2000});if(probe.status!==0)throw Error('cannot attest fixture process group closure');survivors=probe.stdout.split(/\s+/).includes(String(w.c.pid));if(survivors)await sleep(100);}
   if(survivors)throw Error('fixture process group still active; retained test directory');}
  // Windows process termination is not proof of descendant closure. Keep only this isolated VM fixture until manual handle/tree checks and snapshot disposal.
  if(!win)fs.rmSync(staged,{recursive:true,force:true});else console.log('Windows temporary fixture retained for mandatory child/handle review');
 }
 console.log(JSON.stringify(appStatus));
}
async function main(args){
 if(args.length===1&&args[0]==='--plan'){console.log('Fresh private MySQL: socket bootstrap -> credentialed IPv4 loopback TCP; no existing server accepted. Broken DDL (no TRIGGER) -> halt and restore to fresh DB -> real Operator/Service and confirmation in ordinary browser. Windows requires isolated virtual network, unconfigured built checkout and explicit --isolated-windows-vm.');return;}
 if(args.length!==(win?2:1)||(win&&args[1]!=='--isolated-windows-vm'))throw Error('see --plan');
 if(['config.yml','config.json','config.yaml'].some(n=>fs.existsSync(p.join(root,'config',n))))throw Error('configured checkout not permitted');
 await withLoopback(args[0],runInstance);
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
