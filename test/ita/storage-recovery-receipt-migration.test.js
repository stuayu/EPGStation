'use strict';
require('reflect-metadata');
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {DataSource}=require('typeorm');
const Receipt=require('../../dist/db/entities/StorageRecoveryReceipt').default;
const {AddStorageRecoveryReceipt1797600010000:Migration}=require('../../dist/db/migrations/sqlite/1797600010000-AddStorageRecoveryReceipt');
const {AddStorageRecoveryReclaimState1797600020000:ReclaimMigration}=require('../../dist/db/migrations/sqlite/1797600020000-AddStorageRecoveryReclaimState');
const {AddStorageRecoveryReviewedAt1797600050000:ReviewMigration}=require('../../dist/db/migrations/sqlite/1797600050000-AddStorageRecoveryReviewedAt');
test('SQLite: migration, process connection restart and nonempty rollback protection',async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'epg-receipt-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const config={type:'better-sqlite3',database:path.join(root,'test.db'),entities:[Receipt],migrations:[Migration,ReclaimMigration,ReviewMigration],synchronize:false};
    let ds=new DataSource(config);await ds.initialize();
    try{
        await ds.runMigrations();
        await ds.getRepository(Receipt).insert({recordedId:11,videoFileId:22,verifiedAt:100,evidenceJson:'{"version":1}'});
    }finally{await ds.destroy();}
    ds=new DataSource(config);await ds.initialize();
    try{
        const row=await ds.getRepository(Receipt).findOneByOrFail({videoFileId:22});
        assert.equal(row.recordedId,11);assert.equal(row.evidenceJson,'{"version":1}');
        assert.equal(row.reclaimState,'retained');
        assert.equal(row.reviewedAt,null);
        await ds.undoLastMigration(); // old rows survive additive review migration
        await ds.runMigrations();
        await ds.getRepository(Receipt).update({id:row.id},{reclaimState:'reclaiming',reclaimStartedAt:200});
        await ds.getRepository(Receipt).update({id:row.id},{reclaimState:'review-retained',reviewedAt:300});
        await assert.rejects(ds.undoLastMigration(),/StorageRecoveryReviewHistoryExists/);
        await ds.getRepository(Receipt).update({id:row.id},{reclaimState:'reclaiming',reviewedAt:null});
        await ds.undoLastMigration();
        await assert.rejects(ds.undoLastMigration(),/StorageRecoveryReclaimHistoryExists/);
        await ds.runMigrations();
        assert.equal(await ds.getRepository(Receipt).count(),1);
        await ds.getRepository(Receipt).delete({id:row.id});
        await ds.undoLastMigration();
        await ds.undoLastMigration();
        await ds.undoLastMigration();
        await ds.runMigrations();
        assert.equal(await ds.getRepository(Receipt).count(),0);
    }finally{await ds.destroy();}
});
test('MySQL/PostgreSQL: migration DDL is independent of the recorded table and refuses nonempty down',async()=>{
    for(const dialect of ['mysql','postgres']){
        const {AddStorageRecoveryReceipt1797600010000:Migration}=require('../../dist/db/migrations/'+dialect+'/1797600010000-AddStorageRecoveryReceipt');
        const statements=[];
        const migration=new Migration();
        await migration.up({query:async sql=>statements.push(sql)});
        assert.match(statements[0],/CREATE TABLE .*storage_recovery_receipt/);
        assert.match(statements[0],/UNIQUE/);
        assert.doesNotMatch(statements[0],/REFERENCES/i);
        await assert.rejects(migration.down({query:async()=>[{count:'1'}]}),/StorageRecoveryReceiptsExist/);
        const down=[];
        await migration.down({query:async sql=>{down.push(sql);return [{count:'0'}];}});
        assert.equal(down.at(-1),'DROP TABLE storage_recovery_receipt');
    }
});

test('review migration DDL is additive in MySQL/PostgreSQL and preserves nonempty review history',async()=>{
    for(const dialect of ['mysql','postgres']){
        const {AddStorageRecoveryReviewedAt1797600050000:Migration}=require('../../dist/db/migrations/'+dialect+'/1797600050000-AddStorageRecoveryReviewedAt');
        const queries=[];const migration=new Migration();
        await migration.up({query:async sql=>queries.push(sql)});
        assert.match(queries[0],/ADD COLUMN .*reviewedAt.*bigint NULL/);
        await assert.rejects(migration.down({query:async()=>[{count:1}]}),/StorageRecoveryReviewHistoryExists/);
        const down=[];await migration.down({query:async sql=>{down.push(sql);return [{count:0}];}});
        assert.match(down.at(-1),/DROP COLUMN .*reviewedAt/);
    }
});
