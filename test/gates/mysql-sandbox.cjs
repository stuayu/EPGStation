'use strict';
// Private, non-production MySQL 8.4 sandbox. No host/port/DSN arguments. No daemon install.
const assert=require('node:assert/strict'),os=require('node:os'),fs=require('node:fs/promises'),path=require('node:path');
const {spawn,spawnSync}=require('node:child_process'),mysql=require('mysql2/promise');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function sandbox(bin,base,body){
    if(process.platform==='win32'||!bin||!base||!path.isAbsolute(bin)||!path.isAbsolute(base))throw Error('Requires POSIX and absolute paths to a test mysqld and its basedir');
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'epg-mysql-')),data=path.join(root,'data'),files=path.join(root,'files'),socketPath=path.join(root,'m.sock');
    let child,closed,finished=false;
    try{
        await fs.chmod(root,0o700);await fs.mkdir(files,{mode:0o700});await fs.mkdir(data,{mode:0o700});
        const args=['--no-defaults','--basedir='+base,'--datadir='+data,'--socket='+socketPath,'--pid-file='+path.join(root,'pid'),
            '--log-error='+path.join(root,'log'),'--skip-networking','--mysqlx=0','--skip-log-bin','--secure-file-priv='+files,'--innodb-buffer-pool-size=32M','--innodb-redo-log-capacity=32M'];
        const init=spawnSync(bin,[...args,'--initialize-insecure'],{timeout:120000,encoding:'utf8',maxBuffer:1024*1024});
        assert.equal(init.status,0,init.error?.message||init.stderr||'initialization failed');
        child=spawn(bin,args,{stdio:'ignore'});
        closed=new Promise(resolve=>{child.once('error',()=>{finished=true;resolve();});child.once('close',()=>{finished=true;resolve();});});
        let conn;
        for(let i=0;i<200&&!finished;i++){
            try{conn=await mysql.createConnection({socketPath,user:'root',connectTimeout:1000});break;}
            catch{await sleep(100);}
        }
        assert.ok(conn,'sandbox socket unavailable');
        try{
            const [[info]]=await conn.query('SELECT @@datadir AS dir, @@skip_networking AS privateOnly, VERSION() AS version');
            assert.equal(await fs.realpath(info.dir),await fs.realpath(data));
            assert.equal(Number(info.privateOnly),1);assert.match(info.version,/^8\.4\./);
            await conn.query('CREATE DATABASE qa_epg');
            await body({socketPath,database:'qa_epg',version:info.version});
        }finally{await conn.end();}
    }finally{
        if(child&&!finished){
            child.kill('SIGTERM');for(let i=0;i<100&&!finished;i++)await sleep(100);
            if(!finished)child.kill('SIGKILL');
            await closed;
        }
        await fs.rm(root,{recursive:true,force:true});
    }
}
module.exports={sandbox};
