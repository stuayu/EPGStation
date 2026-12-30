'use strict';
// A staging-only capacity estimator and cold copy/restore rehearsal. Never stops services,
// connects to a database, discovers machines, changes permissions, or writes an existing file.
const fs=require('node:fs'),p=require('node:path'),c=require('node:crypto'),cp=require('node:child_process');
const marker='.epgstation-qa-id',groups=['application','config','data','database','recordings','service'],win=process.platform==='win32';
const reject=msg=>{throw Error(msg);},ticket=v=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const count=n=>Number.isSafeInteger(n)&&n>=0;
function capacity(input){
 if(!Array.isArray(input?.volumes)||!input.volumes.length||input.volumes.length>64)reject('Provide volume estimates without names, paths or secrets.');
 return input.volumes.map((v,i)=>{
  const expected=['freeBytes','reserveFloorBytes','otherGrowthBytes','recoverySpaceBytes','peakMuxMbps','plannedTunerHours'];
  if(!v||expected.some(k=>!Object.hasOwn(v,k))||expected.slice(0,4).some(k=>!count(v[k]))||
     [v.peakMuxMbps,v.plannedTunerHours].some(n=>!Number.isFinite(n)||n<0)||v.peakMuxMbps===0&&v.plannedTunerHours!==0)return {volume:i+1,state:'UNKNOWN'};
  const retained=Math.ceil(v.peakMuxMbps*v.plannedTunerHours*450000000),need=retained+v.reserveFloorBytes+v.otherGrowthBytes+v.recoverySpaceBytes;
  if(!count(need))return {volume:i+1,state:'UNKNOWN'};
  return {volume:i+1,state:v.freeBytes>=need?'ESTIMATE_ONLY':'INSUFFICIENT',retainedBytes:retained,marginBytes:v.freeBytes-need};
 });
}
function checkedRoot(dir,id,synthetic=true){
 if(!ticket(id)||!p.isAbsolute(dir)||p.normalize(dir)!==dir||(synthetic&&!/^epgqa-[a-z0-9_-]+$/i.test(p.basename(dir))))reject('Use a canonical, explicitly marked private QA root');
 const st=fs.lstatSync(dir),real=fs.realpathSync.native(dir),cmp=x=>win?x.toLowerCase():x;
 if(!st.isDirectory()||st.isSymbolicLink()||cmp(real)!==cmp(dir))reject('Refused noncanonical QA root');
 nativeNoReparse(dir,true);
 const m=p.join(dir,marker),ms=fs.lstatSync(m);if(!ms.isFile()||ms.nlink!==1||ms.size>40||fs.readFileSync(m,'utf8').trim()!==id)reject('QA consent marker mismatch');
}
function nativeNoReparse(dir,ancestorsOnly=false){
 if(!win)return;
 // Script text is constant: the selected path is passed as data, never part of PowerShell source.
 const code="$ErrorActionPreference='Stop';$r=Get-Item -Force -LiteralPath $env:EPG_QA_CHECK;for($a=$r;$null -ne $a;$a=$a.Parent){if(($a.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){exit 2}};if($env:EPG_QA_ANCESTORS -eq '1'){exit 0};$todo=New-Object 'System.Collections.Generic.Stack[string]';$todo.Push($r.FullName);while($todo.Count -gt 0){$at=$todo.Pop();foreach($x in [IO.DirectoryInfo]::new($at).EnumerateFileSystemInfos()){if(($x.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){exit 2};if(($x.Attributes -band [IO.FileAttributes]::Directory) -ne 0){$todo.Push($x.FullName)}}}";
 const r=cp.spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',code],{env:{...process.env,EPG_QA_CHECK:dir,EPG_QA_ANCESTORS:ancestorsOnly?'1':'0'},timeout:300000,stdio:'ignore'});if(r.status!==0)reject('Windows reparse/ACL inspection unconfirmed; no copy');
}
async function hashFile(file){
 const st=await fs.promises.lstat(file,{bigint:true});if(!st.isFile()||st.nlink!==1n)reject('Nonregular or shared cold file');
 const h=await fs.promises.open(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));try{
  const eq=(a,b)=>a.isFile()&&b.isFile()&&a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
  if(!eq(st,await h.stat({bigint:true})))reject('Cold file changed');
  const d=c.createHash('sha256'),buf=Buffer.alloc(256*1024);
  for(;;){const n=(await h.read(buf,0,buf.length,null)).bytesRead;if(!n)break;d.update(buf.subarray(0,n));}
  if(!eq(st,await h.stat({bigint:true}))||!eq(st,await fs.promises.lstat(file,{bigint:true})))reject('Cold file changed');
  return [st.size.toString(),d.digest('hex')];
 }finally{await h.close();}
}
async function inventory(dir,id){
 checkedRoot(dir,id);nativeNoReparse(dir);const actual=fs.readdirSync(dir).filter(n=>n!==marker).sort();
 if(JSON.stringify(actual)!==JSON.stringify(groups))reject('Cold set requires exactly application, config, data, database, recordings, service directories');
 const rows=[],per={},dirs=[];let total=0n;
 async function walk(rel){const here=p.join(dir,rel),st=fs.lstatSync(here);if(!st.isDirectory()||st.isSymbolicLink())reject('Not a dedicated directory');dirs.push(rel);
  const names=fs.readdirSync(here).sort();for(const n of names){
   if(n===marker||/[-](journal|wal|shm)$/i.test(n)||/[:\\\x00-\x1f]/.test(n)||n==='..')reject('Unsafe entry or active database companion; perform proper cold recovery first');
   const relative=rel+'/'+n,file=p.join(dir,relative),s=fs.lstatSync(file);
   if(s.isSymbolicLink())reject('No links/reparse points in cold set');if(s.isDirectory())await walk(relative);
   else{if(rows.length>=100000)reject('Staging inventory exceeds bounded drill');const [bytes,sha]=await hashFile(file);rows.push([relative,bytes,sha]);total+=BigInt(bytes);}
  }}
 for(const g of groups){const n=rows.length;await walk(g);per[g]=rows.length-n;if(!per[g])reject('An expected cold-set group is empty');}
 const names=new Set(rows.map(r=>r[0]));
 for(const pair of [['data/recording-reference-journal.db','data/recording-reference-journal.db.identity'],['data/encodeQueue.json.v2.sqlite','data/encodeQueue.json.v2.sqlite.identity']])
   if(!names.has(pair[0])||!names.has(pair[1]))reject('Candidate cold set requires both journal/identity pairs; legacy baselines need native full snapshot restore');
 if(!names.has('data/operator-lock.db')||!names.has('config/config.yml')||!names.has('database/app.sql'))reject('Missing operator-lock.db, config.yml or app.sql fixture');
 const d=c.createHash('sha256').update(JSON.stringify({format:1,id,dirs,rows})).digest('hex');
 return {digest:d,files:rows.length,bytes:total.toString(),per,dirs,rows};
}
async function copyCold(source,dest,id,pin){
 const original=await inventory(source,id);if(!/^[a-f0-9]{64}$/.test(pin??'')||original.digest!==pin)reject('Source does not match separate approved digest');
 const parent=p.dirname(dest);checkedRoot(parent,id,false);
 if(!p.isAbsolute(dest)||p.normalize(dest)!==dest||!/^epgqa-[a-z0-9_-]+$/i.test(p.basename(dest))||fs.existsSync(dest)||
   (p.relative(source,dest).split(p.sep)[0]!=='..'&&!p.isAbsolute(p.relative(source,dest))))reject('Destination must be a new independent marked volume/sibling, not inside source');
 // Only create a new tree. On any error leave the unapproved partial copy intact for the operator; never delete or overwrite.
 const v=fs.statfsSync(parent,{bigint:true});if(v.bavail*v.bsize-BigInt(original.bytes)<8n*1024n**3n)reject('Need copy bytes plus 8 GiB free; keep partial and staging volumes separate');
 fs.mkdirSync(dest,{mode:0o700});fs.writeFileSync(p.join(dest,marker),id+'\n',{flag:'wx',mode:0o600});
 for(const rel of original.dirs)fs.mkdirSync(p.join(dest,rel),{mode:0o700});
 for(const [rel] of original.rows)await fs.promises.copyFile(p.join(source,rel),p.join(dest,rel),fs.constants.COPYFILE_EXCL);
 if((await inventory(source,id)).digest!==pin||(await inventory(dest,id)).digest!==pin)reject('Cold copy not verified; do not use');
 return {byteVerified:true,files:original.files,bytes:original.bytes,digest:pin};
}
async function main([cmd,...a]){
 if(cmd==='--plan'&&!a.length){console.log('Separate Windows VM+NTFS and isolated SMB test share. Keep all production routes inaccessible. Verify actual runtime/auth-off, both SQL restore and ordinary TCP app gates, original-preserving capacity per volume, native lock/descendant/SMB and physical app checks. Cold proof is only for bytes, not ACLs, free space or app validation. See docs/release-staging-r59.md.');return;}
 if(cmd==='--capacity'&&a.length===1){const s=fs.lstatSync(a[0]);if(!s.isFile()||s.size>32768)reject('bounded estimate JSON required');
  const v=capacity(JSON.parse(fs.readFileSync(a[0],'utf8')));console.log(JSON.stringify(v));if(v.some(x=>x.state!=='ESTIMATE_ONLY'))process.exitCode=2;return;}
 if(cmd==='--seal-cold'&&a.length===2||cmd==='--verify-cold'&&a.length===3){
  const res=await inventory(a[0],a[1]);if(cmd==='--verify-cold'&&a[2]!==res.digest)reject('Cold set differs from independently recorded digest');
  console.log(JSON.stringify({byteVerified:cmd==='--verify-cold',digest:res.digest,files:res.files,bytes:res.bytes,groups:res.per}));return;}
 if(cmd==='--copy-cold'&&a.length===5&&a[4]==='--all-staging-writers-stopped'){console.log(JSON.stringify(await copyCold(...a.slice(0,4))));return;}
 reject('Invalid staging arguments; see --plan');
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=2;});
module.exports={capacity,inventory,copyCold};
