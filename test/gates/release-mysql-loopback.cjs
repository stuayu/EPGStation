'use strict';
// Only a newly initialized, owned local server. Neither host, URL nor an existing database is accepted.
const f=require('node:fs'),os=require('node:os'),p=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn,spawnSync}=require('node:child_process'),{randomBytes,randomUUID}=require('node:crypto');
const mysql=require('mysql2/promise'),sleep=ms=>new Promise(r=>setTimeout(r,ms)),win=process.platform==='win32';
async function free(){const s=net.createServer();await new Promise((ok,no)=>s.once('error',no).listen(0,'127.0.0.1',ok));const port=s.address().port;await new Promise(ok=>s.close(ok));return port;}
function childProcess(exe,args,opts){const c=spawn(exe,args,opts),w={c,ended:false,status:null};w.done=new Promise(resolve=>{
 c.once('error',()=>{if(!c.pid){w.ended=true;resolve(-1);}});c.once('close',code=>{w.status=code;w.ended=true;resolve(code);});});return w;}
async function stop(w,conn){if(conn){try{await conn.query('SHUTDOWN');}catch{}try{await conn.end();}catch{}}
 for(let n=0;n<80&&!w.ended;n++)await sleep(100);if(!w.ended)w.c.kill();await Promise.race([w.done,sleep(4000)]);if(!w.ended)throw Error('private MySQL exit unconfirmed: retain isolated directory');}
async function withLoopback(basedir,exercise){
 if(!p.isAbsolute(basedir)||p.resolve(basedir)!==basedir||!['darwin','win32'].includes(process.platform))throw Error('Expected verified private OS-appropriate MySQL basedir');
 const bin=p.join(basedir,'bin'),exe=n=>p.join(bin,n+(win?'.exe':''));for(const n of ['mysqld','mysql','mysqldump'])if(!f.statSync(exe(n)).isFile())throw Error('missing binary');
 const tmp=f.mkdtempSync(p.join(os.tmpdir(),'epg-r59-mysql-')),dat=p.join(tmp,'data'),fdir=p.join(tmp,'files');
 const pipe='epg_r59_'+randomUUID().replaceAll('-',''),ep=win?'\\\\.\\pipe\\'+pipe:p.join(tmp,'m.sock'),port=await free();
 const env={PATH:bin,...Object.fromEntries(['WINDIR','SystemRoot','TMP','TEMP','TMPDIR'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]))};
 const common=['--no-defaults','--basedir='+basedir,'--datadir='+dat,'--pid-file='+p.join(tmp,'pid'),'--log-error='+p.join(tmp,'err'),
   '--secure-file-priv='+fdir,'--mysqlx=0','--skip-log-bin','--skip-name-resolve','--innodb-buffer-pool-size=32M','--innodb-redo-log-capacity=32M',
   ...(win?['--named-pipe=ON','--shared-memory=OFF','--socket='+pipe]:['--socket='+ep])];
 const pass=randomBytes(28).toString('hex'),rootPass=randomBytes(28).toString('hex');
 let w,cn,owned=false;
 try{f.mkdirSync(dat,{mode:0o700});f.mkdirSync(fdir,{mode:0o700});
  const init=spawnSync(exe('mysqld'),[...common,'--skip-networking','--initialize-insecure'],{stdio:'ignore',env,timeout:120000});assert.equal(init.status,0,'private initialization');
  const start=async(tcp)=>{owned=false;w=childProcess(exe('mysqld'),[...common,...(tcp?['--bind-address=127.0.0.1','--port='+port]:['--skip-networking'])],{stdio:'ignore',env});
   for(let i=0;i<180&&!w.ended;i++){try{cn=await mysql.createConnection({socketPath:ep,user:'root',password:tcp?rootPass:undefined,connectTimeout:1000});break;}catch{await sleep(100);}}
   assert.ok(cn,'private management socket did not open');const [[v]]=await cn.query('SELECT @@datadir d,@@server_uuid u,@@bind_address bindAddr,@@skip_networking noTcp,@@port port,VERSION() v');
   assert.equal(f.realpathSync.native(v.d).toLowerCase(),f.realpathSync.native(dat).toLowerCase());assert.match(v.v,/^8\.4\./);
   assert.equal(Number(v.noTcp),tcp?0:1);if(tcp){assert.equal(v.bindAddr,'127.0.0.1');assert.equal(Number(v.port),port);}owned=true;return v;};
  const id=await start(false);await cn.query("ALTER USER 'root'@'localhost' IDENTIFIED BY ?",[rootPass]);
  for(const db of ['epgqa_broken','epgqa_restored','epgqa_preflight'])await cn.query('CREATE DATABASE '+db+' CHARACTER SET utf8mb4');
  await cn.query("CREATE USER 'epgqa'@'127.0.0.1' IDENTIFIED BY ?",[pass]);
  const grants='SELECT,INSERT,UPDATE,DELETE,CREATE,ALTER,DROP,INDEX,REFERENCES';
  await cn.query('GRANT '+grants+" ON epgqa_broken.* TO 'epgqa'@'127.0.0.1'");
  for(const db of ['epgqa_restored','epgqa_preflight'])await cn.query('GRANT '+grants+",TRIGGER ON "+db+".* TO 'epgqa'@'127.0.0.1'");
  await stop(w,cn);cn=null;
  const live=await start(true);assert.equal(live.u,id.u);
  const c=await mysql.createConnection({host:'127.0.0.1',port,user:'epgqa',password:pass,database:'epgqa_restored',connectTimeout:1500});
  try{const [[t]]=await c.query('SELECT @@server_uuid id,CURRENT_USER() AS principal');assert.equal(t.id,id.u);assert.equal(t.principal,'epgqa@127.0.0.1');}finally{await c.end();}
  // The dump clients use a private defaults file, never a credential in argv or stdout.
  const ini=p.join(tmp,'my-client.ini');f.writeFileSync(ini,'[client]\nuser=root\npassword='+rootPass+'\nprotocol='+(win?'PIPE':'SOCKET')+'\nsocket="'+(win?pipe:ep)+'"\n',{mode:0o600,flag:'wx'});
  function adminCli(n,args,input){const r=spawnSync(exe(n),['--defaults-file='+ini,'--no-login-paths',...args],{env,input,timeout:45000,maxBuffer:16*1024*1024});
   if(r.status!==0)throw Error(n+' private fixture failed ('+(r.error?.code??r.status)+')');return r.stdout;}
  await exercise({socketPath:ep,port,pass,rootPass,admin:cn,version:live.v,adminCli});
 }finally{if(w&&!w.ended)await stop(w,owned?cn:null);if(w&&!w.ended)throw Error('uncertain MySQL cleanup');f.rmSync(tmp,{recursive:true,force:true});}
}
module.exports={free,childProcess,withLoopback,sleep};
