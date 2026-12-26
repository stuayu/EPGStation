'use strict';
require('reflect-metadata');
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs/promises'),os=require('node:os');
const {DataSource}=require('typeorm'),RecordedDB=require('../../dist/model/db/RecordedDB').default;
const {recoverPublication,recoverRetainedOriginalToAlternative}=require('../../dist/model/operator/storage/StoragePublishRecovery');
const {sandbox}=require('./mysql-sandbox.cjs');

async function run(o){
    const settings={type:'mysql',username:'root',database:o.database,connectorPackage:'mysql2',extra:{socketPath:o.socketPath,connectionLimit:3},
        charset:'utf8mb4',bigNumberStrings:false,synchronize:false,
        entities:[path.resolve(__dirname,'../../dist/db/entities/**/*.js')],
        migrations:[path.resolve(__dirname,'../../dist/db/migrations/mysql/*.js')]};
    const a=await new DataSource(settings).initialize(), b=await new DataSource(settings).initialize();
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'epg-storage-test-'));
    try{
        const applied=await a.runMigrations({transaction:'none'});
        const dirs={};for(const name of ['tmp','NAS','NAS2','NAS3']){
            dirs[name]={name,path:path.join(root,name),mountMarker:'.mounted'};
            await fs.mkdir(dirs[name].path);await fs.writeFile(path.join(dirs[name].path,'.mounted'),'');
        }
        const data=Buffer.alloc(188*3,0x47);await fs.writeFile(path.join(dirs.tmp.path,'original.ts'),data);
        const db=s=>new RecordedDB({getConnection:async()=>s},{run:fn=>fn()},{},{},{getLogger:()=>({system:{error(){}}})});
        const ad=db(a),bd=db(b),records=a.getRepository('Recorded'),videos=a.getRepository('VideoFile'),receipts=a.getRepository('StorageRecoveryReceipt');
        await records.save({id:1,reserveId:null,channelId:1,isProtected:false,isRecording:false,startAt:0,endAt:1000,duration:1000,
            name:'fixture',halfWidthName:'fixture',recordingStatus:'completed',endReason:'storage-publish-failed'});
        await videos.save({id:1,recordedId:1,parentDirectoryName:'tmp',filePath:'original.ts',type:'ts',name:'TS',size:data.length,isExternalFile:false});
        await recoverPublication(dirs.tmp,dirs.NAS,1,await videos.findOneByOrFail({id:1}),async(fp,size,proof)=>{
            await videos.update({id:1},{filePath:'ORIGINAL.ts'});
            await assert.rejects(ad.commitStoragePublication(1,1,'original.ts','NAS',fp,size,proof),/PathChanged/);
            assert.equal((await records.findOneByOrFail({id:1})).endReason,'storage-publish-failed');
            assert.equal(await receipts.count(),0);
            await videos.update({id:1},{filePath:'original.ts'});
            await ad.commitStoragePublication(1,1,'original.ts','NAS',fp,size,proof);
        },1000);
        const receipt=await receipts.findOneByOrFail({videoFileId:1}),old=JSON.parse(receipt.evidenceJson);
        await fs.unlink(path.join(dirs.NAS.path,old.destination.relativePath)); // test-only lost first copy
        const ps=[];
        for(const name of ['NAS2','NAS3']) await recoverRetainedOriginalToAlternative(dirs.tmp,dirs[name],receipt,
            receipt.id,old.sha256,name,async(_fp,_size,proof)=>{ps.push(proof);},1000);
        // Stale evidence differing only in character case must not be accepted under MySQL's default CI collation.
        const altered=receipt.evidenceJson.replace('"NAS"','"nas"');assert.notEqual(altered,receipt.evidenceJson);
        await receipts.update({id:receipt.id},{evidenceJson:altered});
        await assert.rejects(ad.commitStorageRepublish(receipt,ps[0]),/ReceiptChanged/);
        assert.equal((await receipts.findOneByOrFail({id:receipt.id})).reclaimState,'retained');
        await receipts.update({id:receipt.id},{evidenceJson:receipt.evidenceJson});
        await a.query("CREATE TRIGGER qa_fail_history BEFORE INSERT ON storage_recovery_republish_receipt FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture history fault'");
        await assert.rejects(ad.commitStorageRepublish(receipt,ps[0]),/fixture history fault/);assert.equal((await receipts.findOneByOrFail({id:receipt.id})).reclaimState,'retained');
        assert.equal((await videos.findOneByOrFail({id:1})).parentDirectoryName,'NAS');assert.equal(await ad.findStorageRecoveryRepublishReceipt(receipt.id),null);
        await a.query('DROP TRIGGER qa_fail_history');
        const pair=await Promise.allSettled([ad.commitStorageRepublish(receipt,ps[0]),bd.commitStorageRepublish(receipt,ps[1])]);
        assert.equal(pair.filter(x=>x.status==='fulfilled').length,1,JSON.stringify(pair));
        assert.match(pair.find(x=>x.status==='rejected').reason.message,/ReceiptChanged|Deadlock/);
        const history=await bd.findStorageRecoveryRepublishReceipt(receipt.id);assert.equal(history.originalEvidenceJson,receipt.evidenceJson);
        const dest=JSON.parse(history.evidenceJson).destination;
        assert.equal((await videos.findOneByOrFail({id:1})).parentDirectoryName,dest.name);
        assert.equal((await receipts.findOneByOrFail({id:receipt.id})).reclaimState,'republished');
        assert.deepEqual(await fs.readFile(path.join(dirs.tmp.path,'original.ts')),data);
        assert.deepEqual(await fs.readFile(path.join(dirs[dest.name].path,dest.relativePath)),data);
        console.log('MySQL',o.version,applied.length,'app migrations, verified-FD fixture, stale case-only evidence rejected, fault rollback and 2-connection single winner with intact original passed.');
    }finally{await b.destroy();await a.destroy();await fs.rm(root,{recursive:true,force:true});}
}
if(require.main===module)sandbox(process.argv[2],process.argv[3],run).catch(e=>{console.error(e);process.exitCode=1;});
