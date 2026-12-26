'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const DB = require('better-sqlite3');
const { RecordingReferenceJournal: Journal } = require('../../dist/model/operator/storage/RecordingReferenceJournal');
const { OperatorLock } = require('../../dist/model/operator/storage/OperatorLock');
const { runReferenceMaintenance: maintenance } = require('../../dist/RecordingReferenceMaintenance');

const current = {host:'a'.repeat(64),boot:'b'.repeat(64)};
const old = {host:'a'.repeat(64),boot:'c'.repeat(64)};
const other = {host:'d'.repeat(64),boot:'e'.repeat(64)};
function fixture(t) {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'epg-reference-maintenance-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    return {dir,file:path.join(dir,'recording-reference-journal.db')};
}
function grant(file, identity, token, scope){
    const j=new Journal(file,identity);
    try {j.grant('owner',token,scope);} finally {j.close();}
}
function scopes(file) {
    const j=new Journal(file);
    try{return j.load().sort((a,b)=>(a??-1)-(b??-1));}finally{j.close();}
}
test('legacy migration preserves holds; offline review only selects same-host known previous boot',t=>{
    const {dir,file}=fixture(t);
    const db=new DB(file);
    db.exec('CREATE TABLE recording_reference_v1(owner TEXT NOT NULL,token TEXT NOT NULL,scope INTEGER, PRIMARY KEY(owner,token))');
    db.prepare('INSERT INTO recording_reference_v1 VALUES(?,?,?)').run('legacy','token',11);
    db.close();
    grant(file,old,'old',22);
    grant(file,current,'current',33);
    grant(file,other,'other',44);
    grant(file,undefined,'unsupported',55);
    grant(file,old,'wildcard',null);
    assert.deepEqual(scopes(file),[null,11,22,33,44,55]);
    const result=maintenance(dir,['--review'],current).review;
    assert.equal(result.eligible,2);
    assert.equal(result.remaining,4);
    assert.deepEqual(result.recordedIds,[22]);
    assert.equal(result.all,true);
    assert.equal(JSON.stringify(result).includes('owner'),false);
    assert.equal(JSON.stringify(result).includes(old.boot),false);
    assert.throws(()=>maintenance(dir,['--resolve',result.digest],current),/Use --review/);
    assert.deepEqual(scopes(file),[null,11,22,33,44,55]);
    assert.deepEqual(maintenance(dir,['--resolve',result.digest,'--confirm-same-host-reboot-and-all-resources-stopped'],current),
        {action:'resolve',removed:2});
    assert.deepEqual(scopes(file),[11,33,44,55]);
    assert.equal(maintenance(dir,['--review'],current).review.eligible,0);
});
test('offline maintenance refuses while live operator lock held, when unsupported, and on changed snapshot',t=>{
    const {dir,file}=fixture(t);
    grant(file,old,'first',22);
    const lock=new OperatorLock(path.join(dir,'operator-lock.db'));
    try{
        assert.throws(()=>maintenance(dir,['--review'],current),/locked|busy/i);
    }finally{lock.close();}
    assert.throws(()=>maintenance(dir,['--review'],undefined),/BootIdentityUnavailable/);
    const review=maintenance(dir,['--review'],current).review;
    grant(file,old,'second',23);
    assert.throws(()=>maintenance(dir,['--resolve',review.digest,'--confirm-same-host-reboot-and-all-resources-stopped'],current),
        /ReviewChanged/);
    assert.deepEqual(scopes(file),[22,23]);
});
test('unknown or malformed boot metadata is never eligible',t=>{
    const {dir,file}=fixture(t);
    grant(file,old,'known',22);
    grant(file,undefined,'legacy',12);
    const db=new DB(file);
    db.prepare('UPDATE recording_reference_v1 SET host=? WHERE token=?').run('bad','legacy');
    db.close();
    assert.throws(()=>maintenance(dir,['--review'],current),/InvalidRows/);
    assert.deepEqual(scopes(file),[12,22]);
});

test('delete failure rolls back the entire explicitly reviewed older-boot set',t=>{
    const {dir,file}=fixture(t);
    grant(file,old,'a',22);
    grant(file,old,'b',23);
    const review=maintenance(dir,['--review'],current).review;
    const db=new DB(file);
    db.exec("CREATE TRIGGER test_fail_delete BEFORE DELETE ON recording_reference_v1 WHEN OLD.token='b' BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
    db.close();
    assert.throws(()=>maintenance(dir,['--resolve',review.digest,'--confirm-same-host-reboot-and-all-resources-stopped'],current),
        /fixture failure/);
    assert.deepEqual(scopes(file),[22,23]);
});
