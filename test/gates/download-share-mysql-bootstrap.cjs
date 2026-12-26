'use strict';
// Test-only. No server connections, environment configuration, or production DB credentials.
// Derive DDL offline from the installed TypeORM MySQL driver and the compiled migrations.
const {DataSource}=require('typeorm');
const mysql=require('mysql2');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const cp=require('node:child_process');

async function statements() {
    const ds=new DataSource({type:'mysql',database:'qa_epg',connectorPackage:'mysql2'});
    const driver=ds.createQueryRunner(), output=[];
    const q={
        query: async sql=>output.push(sql),
        createTable: async table=>output.push(driver.createTableSql(table,true).query),
        createIndex: async (table,index)=>output.push(driver.createIndexSql(table,index).query),
        manager: {createQueryBuilder() {
            const qb=ds.manager.createQueryBuilder();
            const original=qb.insert.bind(qb);
            qb.insert=()=>{const ins=original();ins.execute=async()=>{
                const [sql,args]=ins.getQueryAndParameters(); output.push(mysql.format(sql,args));
            };return ins;};
            return qb;
        }}
    };
    for(const f of ['1797600070000-AddDownloadShare','1797600080000-AddDownloadShareAudit','1797600090000-AtomicDownloadShareAudit']){
        const C=Object.values(require('../../dist/db/migrations/mysql/'+f))[0];
        await new C().up(q);
    }
    return output;
}
function script(ddl,dir) {
    const checks=new Map();
    const record=(key,query,expected)=>{
        checks.set(key,expected);
        const marker=path.join(dir,key+'.tsv').replaceAll('\\','/');
        return query+' INTO OUTFILE '+mysql.escape(marker);
    };
    const issue=id=>"INSERT INTO download_share (id,tokenHash,videoFileId,recordedId,createdBy,fileFingerprint,createdAt,expiresAt,limitsJson,stateJson) VALUES ("+
        [id,id,1,1,1,'test',1000,2000,'{}','{}'].map(x=>mysql.escape(x)).join(',')+")";
    const counts="(SELECT COUNT(*) FROM download_share),(SELECT COUNT(*) FROM download_share_audit)";
    const catchFailure=(name,command)=>'CREATE PROCEDURE '+name+'() BEGIN DECLARE CONTINUE HANDLER FOR SQLSTATE \'45000\' BEGIN GET DIAGNOSTICS CONDITION 1 @failure = MESSAGE_TEXT; END; SET @failure = NULL; '+command+'; END';
    const sql='delimiter $$\n'+['CREATE DATABASE qa_epg','USE qa_epg',...ddl,issue('issued'),
        record('issue','SELECT '+counts+",(SELECT event FROM download_share_audit LIMIT 1)",'1\t1\tissued'),
        "UPDATE download_share SET revokedAt=1500,revokedReason='manual' WHERE id='issued'",
        record('revoke','SELECT '+counts+",(SELECT COUNT(*) FROM download_share_audit WHERE event='revoked')",'1\t2\t1'),
        'START TRANSACTION', issue('rollback'), 'ROLLBACK',record('rollback','SELECT '+counts,'1\t2'),
        'UPDATE download_share_control SET stopped=true WHERE id=1',
        catchFailure('expect_stop',issue('stopped')), 'CALL expect_stop()',
        record('stop','SELECT @failure,'+counts,'DownloadShareStopped\t1\t2'),
        'UPDATE download_share_control SET stopped=false WHERE id=1',
        "CREATE TRIGGER qa_reject_audit BEFORE INSERT ON download_share_audit FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture audit offline'",
        catchFailure('expect_noaudit',issue('noAudit')), 'CALL expect_noaudit()',
        record('audit_failure','SELECT @failure,'+counts,'fixture audit offline\t1\t2'),
        "SELECT VERSION() INTO OUTFILE "+mysql.escape(path.join(dir,'version.tsv').replaceAll('\\','/'))
    ].map(s=>s.replace(/\s*\n\s*/g,' ').trim().replace(/;$/,'')+'$$').join('\n')+'\n';
    return {sql,checks};
}
// Fully isolated MySQL initialization: never connect to an existing server; never bind a port.
async function run() {
    const bin=process.argv[2],base=process.argv[3],messages=process.argv[4];
    if (!bin || !base || !path.isAbsolute(bin) || !path.isAbsolute(base)) throw Error('Usage: node test/gates/download-share-mysql-bootstrap.cjs ABS_MYSQLD ABS_BASEDIR [ABS_MESSAGES_DIR]');
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'epg-share-mysql-')), data=path.join(root,'data'),dir=path.join(root,'checks');
    try {
        fs.mkdirSync(data);fs.mkdirSync(dir);
        const {sql,checks}=script(await statements(),dir), file=path.join(root,'fixture.sql');
        fs.writeFileSync(file,sql,{mode:0o600});
        const r=cp.spawnSync(bin,['--no-defaults','--initialize-insecure','--skip-networking','--mysqlx=0',
            '--basedir='+base,'--datadir='+data,'--secure-file-priv='+dir,'--init-file='+file,'--skip-log-bin',
            '--innodb-buffer-pool-size=32M','--innodb-redo-log-capacity=16M',...(messages?['--lc-messages-dir='+messages]:[])],
            {encoding:'utf8',timeout:120000,maxBuffer:1024*1024});
        assert.equal(r.status,0,r.error?.message || r.stderr || 'bootstrap failed');
        assert.doesNotMatch(r.stderr,/\[ERROR\]/);
        for(const [key,want] of checks) assert.equal(fs.readFileSync(path.join(dir,key+'.tsv'),'utf8').trim(),want,key);
        console.log('MySQL',fs.readFileSync(path.join(dir,'version.tsv'),'utf8').trim(),':',checks.size,'checks passed (isolated initialization)');
    } finally {fs.rmSync(root,{recursive:true,force:true});}
}
module.exports={statements,script};
if(require.main===module) run().catch(error=>{console.error(error.message);process.exitCode=1;});
