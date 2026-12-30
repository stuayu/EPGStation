'use strict';
// Only the signed 11.5.2 Linux x86_64 archive and freshly generated synthetic data.
// Never install a service, read a real config, accept a DSN, run as root or open a network port.
const fs=require('node:fs'),p=require('node:path'),os=require('node:os'),{spawn,spawnSync}=require('node:child_process'),a=require('node:assert/strict');
const sleep=n=>new Promise(r=>setTimeout(r,n));
async function main(args){
 if(args.length===1&&args[0]==='--plan'){console.log('Signed MariaDB 11.5.2 Linux x86_64 basedir only. Stage a fresh datadir behind a private socket (TCP OFF), exercise production mysql driver, 69->83 migrations, concurrent outbox and verified fresh-schema restore. Not a Windows/SMB rehearsal.');return;}
 const base=args[0],here=p.resolve(__dirname,'../..');a.ok(args.length===1&&process.platform==='linux'&&process.arch==='x64'&&process.getuid()!==0&&p.isAbsolute(base)&&fs.realpathSync(base)===base);
 a.ok(!['config.yml','config.yaml','config.json'].some(x=>fs.existsSync(p.join(here,'config',x))),'configured checkout refused');
 const init=p.join(base,'scripts/mariadb-install-db'),bin=p.join(base,'bin');for(const n of [init,...['mariadbd','mariadb','mariadb-dump'].map(x=>p.join(bin,x))])a.ok(fs.statSync(n).isFile());
 const dir=fs.mkdtempSync(p.join(os.tmpdir(),'epg-r60-mdb-'));fs.chmodSync(dir,0o700);const data=p.join(dir,'data'),sock=p.join(dir,'m.sock'),env={HOME:dir,TMPDIR:dir,LC_ALL:'C',PATH:bin+':/usr/bin:/bin'};
 let child,done,ended=false,cn,owned=false,code='none';
 try{for(const sub of ['data','files'])fs.mkdirSync(p.join(dir,sub),{mode:0o700});
  const installed=spawnSync(init,['--no-defaults','--basedir='+base,'--datadir='+data,'--auth-root-authentication-method=normal','--skip-test-db','--skip-networking'],{env,cwd:dir,timeout:60000,encoding:'utf8'});
  a.equal(installed.status,0,'isolated MariaDB bootstrap: '+(installed.error?.code??(installed.stderr||'').slice(-400)));
  child=spawn(p.join(bin,'mariadbd'),['--no-defaults','--basedir='+base,'--datadir='+data,'--skip-networking','--skip-log-bin','--local-infile=0','--socket='+sock,'--pid-file='+p.join(dir,'pid'),'--log-error='+p.join(dir,'error.log'),'--secure-file-priv='+p.join(dir,'files'),'--innodb-buffer-pool-size=32M'],{env,cwd:dir,stdio:'ignore'});
  done=new Promise(ok=>{child.once('error',()=>{if(!child.pid){ended=true;ok();}});child.once('close',()=>{ended=true;ok();});});
  const mysql=require('mysql2/promise');
  for(let n=0;n<150&&!ended;n++){try{cn=await mysql.createConnection({socketPath:sock,user:'root',connectTimeout:1000});break;}catch(e){code=String(e.code??e.name).slice(0,48);await sleep(100);}}
  if(!cn){const f=p.join(dir,'error.log');const tail=fs.existsSync(f)?fs.readFileSync(f,'utf8').split('\n').filter(x=>/ERROR|Warning.*socket/i.test(x)).slice(-4).join('; ').slice(-700):'no daemon diagnostics';throw Error('private socket unavailable: '+code+' (socket exists='+fs.existsSync(sock)+', exited='+ended+'): '+tail);}const [[v]]=await cn.query('SELECT @@datadir d,@@socket s,@@skip_networking n,VERSION() v');
  a.equal(fs.realpathSync(v.d),fs.realpathSync(data));a.equal(v.s,sock);a.equal(Number(v.n),1);a.match(v.v,/^11\.5\.2-MariaDB(?:[-+]|$)/);owned=true;
  await cn.query('CREATE DATABASE qa_epg CHARACTER SET utf8mb4');
  await require('./release-restore-mysql.cjs').gates({family:'mariadb',database:'qa_epg',version:v.v,socketPath:sock},bin);
 }finally{
  if(cn){try{if(owned)await cn.query('SHUTDOWN');}catch{}try{await cn.end();}catch{}}
  if(child&&!ended){for(let i=0;i<60&&!ended;i++)await sleep(100);if(!ended)child.kill('SIGTERM');if(done)await Promise.race([done,sleep(5000)]);}
  if(child&&!ended)throw Error('private database exit unconfirmed; fixture intentionally retained');fs.rmSync(dir,{recursive:true,force:true});
 }
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
