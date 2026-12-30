'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const mysql=require('mysql2');
// Bootstrap-only test of actual migration DDL; does not connect to an existing DB or exercise application IPC.
async function fixture(dir){
    const q=[], checks=new Map(), rows=(sql)=>q.push(sql);
    rows('CREATE DATABASE qa_epg');rows('USE qa_epg');
    for(const f of ['1797600010000-AddStorageRecoveryReceipt','1797600020000-AddStorageRecoveryReclaimState',
        '1797600050000-AddStorageRecoveryReviewedAt','1797600060000-AddStorageRecoveryRepublishReceipt']){
        const C=Object.values(require('../../dist/db/migrations/mysql/'+f))[0];
        await new C().up({query:async sql=>rows(sql)});
    }
    const persisted='(SELECT reclaimState FROM storage_recovery_receipt WHERE id=1),(SELECT COUNT(*) FROM storage_recovery_republish_receipt)';
    const write=(name,query,expected)=>{
        checks.set(name,expected);
        rows(query+' INTO OUTFILE '+mysql.escape(path.join(dir,name+'.tsv').replaceAll('\\','/')));
    };
    rows("INSERT INTO storage_recovery_receipt(videoFileId,recordedId,verifiedAt,evidenceJson) VALUES (1,1,42,'old')");
    const update="UPDATE storage_recovery_receipt SET reclaimState='republished' WHERE id=1 AND reclaimState='retained'";
    const insert="INSERT INTO storage_recovery_republish_receipt(receiptId,recordedId,videoFileId,verifiedAt,originalEvidenceJson,evidenceJson) VALUES (1,1,1,42,'old','new')";
    rows('START TRANSACTION');rows(update);rows(insert);rows('ROLLBACK');
    write('rollback','SELECT '+persisted,'retained\t0');
    rows('START TRANSACTION');rows(update);rows(insert);rows('COMMIT');
    write('commit','SELECT '+persisted,'republished\t1');
    rows('CREATE PROCEDURE dupe() BEGIN DECLARE CONTINUE HANDLER FOR 1062 SET @dup=1; SET @dup=0; '+insert+'; END');
    rows('CALL dupe()');write('unique','SELECT @dup,'+persisted,'1\trepublished\t1');
    return {sql:'delimiter $$\n'+q.map(s=>s+'$$').join('\n')+'\n',checks};
}
async function run(){
    const [bin,base,messages]=process.argv.slice(2);
    if(!bin||!base||!path.isAbsolute(bin)||!path.isAbsolute(base))throw Error('Usage: node test/gates/storage-republish-mysql-bootstrap.cjs ABS_MYSQLD ABS_BASEDIR [ABS_MESSAGES_DIR]');
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'epg-storage-mysql-')),data=path.join(root,'data'),dir=path.join(root,'checks');
    try{
        fs.mkdirSync(data);fs.mkdirSync(dir);
        const file=path.join(root,'fixture.sql'),{sql,checks}=await fixture(dir);
        fs.writeFileSync(file,sql,{mode:0o600});
        const r=cp.spawnSync(bin,['--no-defaults','--initialize-insecure','--skip-networking','--mysqlx=0',
            '--basedir='+base,'--datadir='+data,'--secure-file-priv='+dir,'--init-file='+file,'--skip-log-bin',
            '--innodb-buffer-pool-size=32M','--innodb-redo-log-capacity=32M',...(messages?['--lc-messages-dir='+messages]:[])],
            {encoding:'utf8',timeout:120000,maxBuffer:1024*1024});
        assert.equal(r.status,0,r.error?.message||r.stderr||'bootstrap failed');assert.doesNotMatch(r.stderr,/\[ERROR\]/);
        for(const [key,want] of checks)assert.equal(fs.readFileSync(path.join(dir,key+'.tsv'),'utf8').trim(),want,key);
        console.log('Storage migrations:',checks.size,'checks passed (isolated MySQL initialization)');
    }finally{fs.rmSync(root,{force:true,recursive:true});}
}
module.exports={fixture};
if(require.main===module)run().catch(e=>{console.error(e.message);process.exitCode=1;});
