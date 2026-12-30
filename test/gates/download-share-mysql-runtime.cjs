'use strict';
require('reflect-metadata');
const assert=require('node:assert/strict');
const {DataSource}=require('typeorm');
const {sandbox}=require('./mysql-sandbox.cjs');
const DownloadShare=require('../../dist/db/entities/DownloadShare').default;
const Control=require('../../dist/db/entities/DownloadShareControl').default;
const Queue=require('../../dist/db/entities/NotificationQueue').default;
const QueueDB=require('../../dist/model/db/NotificationQueueDB').default;
const Audit=require('../../dist/db/entities/DownloadShareAudit').default;
const DB=require('../../dist/model/db/DownloadShareDB').default;
const Store=require('../../dist/model/downloadShare/DownloadShareStore').default;

async function run(opts){
    const migrations=['1785092020000-AddNotificationQueue','1797600070000-AddDownloadShare','1797600080000-AddDownloadShareAudit','1797600090000-AtomicDownloadShareAudit','1797600100000-DownloadSharePacing','1797600110000-DownloadShareActiveSlots','1797600120000-DownloadShareLoadPeers']
        .map(f=>Object.values(require('../../dist/db/migrations/mysql/'+f))[0]);
    const get=()=>new DataSource({type:'mysql',username:'root',database:opts.database,extra:{socketPath:opts.socketPath,connectionLimit:3},
        connectorPackage:'mysql2',entities:[DownloadShare,Control,Audit,Queue],migrations,synchronize:false});
    const a=await get().initialize(), b=await get().initialize();
    try{
        await a.runMigrations({transaction:'none'});
        const maps=s=>new DB({getConnection:async()=>s}), ad=maps(a), bd=maps(b), as=new Store(ad),bs=new Store(bd);
        const now=Date.now(),input={videoFileId:1,recordedId:2,createdBy:1,fileFingerprint:'a'.repeat(64),
            limits:{expiresAt:now+86400000,ipWindowMs:86400000,maxUniqueIps:4,requestWindowMs:60000,maxRequests:30,maxDownloadStarts:4,maxConcurrent:2,maxBytes:100000}};
        const one=await as.issue(input,now);
        await b.query("CREATE TRIGGER qa_pace_error BEFORE UPDATE ON download_share FOR EACH ROW BEGIN IF NEW.nextPaceMs<>OLD.nextPaceMs THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture pace failure'; END IF; END");
        await assert.rejects(ad.reservePace(one.id,12500,1,1),/fixture pace failure/);
        assert.equal(Number((await b.query('SELECT nextPaceMs FROM download_share_control WHERE id=1'))[0].nextPaceMs),0);
        await b.query('DROP TRIGGER qa_pace_error');
        const slots=await Promise.all([ad.reservePace(one.id,125000,1,1),bd.reservePace(one.id,125000,1,1)]);
        assert.equal(slots.filter(s=>s.granted).length,1);

        await b.query("CREATE TRIGGER qa_stop_error BEFORE INSERT ON download_share_audit FOR EACH ROW BEGIN IF NEW.event='stop' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture stop audit'; END IF; END");
        await assert.rejects(ad.changeControl('stop',7,now+1,false),/fixture stop audit/);
        assert.equal(await bd.isStopped(),false);assert.equal((await bd.findId(one.id)).revokedAt,null);
        assert.equal(await b.getRepository(Audit).countBy({event:'revoked'}),0);
        await b.query('DROP TRIGGER qa_stop_error');
        assert.equal(await ad.changeControl('stop',7,now+2,false),1);
        assert.equal(await bd.isStopped(),true);
        await assert.rejects(bs.issue(input,now+3),/DownloadShareStopped/);
        await b.query("CREATE TRIGGER qa_resume_error BEFORE INSERT ON download_share_audit FOR EACH ROW BEGIN IF NEW.event='resume' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture resume audit'; END IF; END");
        await assert.rejects(bd.changeControl('resume',8,now+4,false),/fixture resume audit/);
        assert.equal(await ad.isStopped(),true);
        await b.query('DROP TRIGGER qa_resume_error');
        assert.equal(await bd.changeControl('resume',8,now+5,false),0);
        assert.equal(await ad.isStopped(),false);assert.notEqual((await ad.findId(one.id)).revokedAt,null);
        const stop=await b.getRepository(Audit).findBy({event:'stop'}),resume=await b.getRepository(Audit).findBy({event:'resume'});
        assert.deepEqual(stop.map(x=>x.actorId),[7]);assert.deepEqual(resume.map(x=>x.actorId),[8]);
        for(let i=0;i<12;i++){
            const outcome=await Promise.allSettled([ad.changeControl('stop',7,now+10+i,false),bs.issue(input,now+10+i)]);
            assert.equal(outcome[0].status,'fulfilled',String(outcome[0].reason));
            if(outcome[1].status==='fulfilled')assert.notEqual((await ad.findId(outcome[1].value.id)).revokedAt,null);
            else assert.match(outcome[1].reason.message,/DownloadShareStopped/);
            assert.equal(await bd.isStopped(),true);await bd.changeControl('resume',8,now+30+i,false);
        }
        const policy=require('../../dist/util/DownloadSharePolicy');
        const keyA=await as.issue(input,now),keyB=await bs.issue(input,now);
        const admit=(store,share,k)=>store.mutate(share.id,now,(s,p)=>policy.beginDownloadShareTransfer(s,p,now,k,true),undefined,1);
        const slots2=await Promise.all([admit(as,keyA,'one'),admit(bs,keyB,'two')]);
        assert.equal(slots2.filter(r=>r.allowed).length,1);
        assert.equal(slots2.find(r=>!r.allowed).reason,'globalConcurrency');
        const winner=slots2[0].allowed?keyA:keyB,loser=slots2[0].allowed?keyB:keyA,token=slots2[0].allowed?'one':'two';
        assert.equal(await as.sharedOccupancy(),1);
        await bs.pruneAccessWindows(now+172800000);
        assert.equal((await ad.findId(winner.id)).revokedAt,null,'fast peer clock cannot permanently revoke before DB deadline');
        assert.equal((await bs.mutate(winner.id,now+172800000,()=>{throw Error('not reached');})).revoked,false);
        assert.equal(await as.isActive(winner.id,now),true);
        const historical=await as.issue({...input,limits:{...input.limits,expiresAt:now-30000}},now-60000);
        assert.equal(await bs.isActive(historical.id,now-45000),false);
        assert.equal((await bs.mutate(historical.id,now,()=>{throw Error('not reached');})).revoked,true);
        assert.equal((await ad.findId(historical.id)).revokedReason,'expired');
        await bs.pruneAccessWindows(now+120000);
        assert.equal(await as.sharedOccupancy(),1);assert.equal((await ad.findId(winner.id)).revokedAt,null);
        await as.mutate(winner.id,now,(s,p)=>policy.reserveDownloadShareBytes(s,p,now,token,60));
        await as.revoke(winner.id,now+1);
        await Promise.all([as.pruneAccessWindows(now+2),bs.pruneAccessWindows(now+2)]);
        assert.equal(await bs.sharedOccupancy(),0);await bs.settle(winner.id,token,60,true);
        const retired=(await bs.list(100,0,now+3)).find(r=>r.id===winner.id);
        assert.deepEqual([retired.sentBytes,retired.activeTransfers,retired.reservedBytes],[60,0,0]);
        assert.equal((await admit(bs,loser,'next')).allowed,true);
        const m=new (require('../../dist/db/migrations/mysql/1797600110000-DownloadShareActiveSlots').DownloadShareActiveSlots1797600110000)();
        const qr=a.createQueryRunner();
        try {
        await assert.rejects(m.down(qr),/StopDownloadSharingBeforeRollback/);
        await ad.setStopped(true);
        await assert.rejects(m.down(qr),/DrainDownloadSharesBeforeRollback/);
        await bs.settle(loser.id,'next',0,true);
        await m.down(qr);await m.up(qr);
        } finally {await qr.release();}
        console.log('Global admissions on distinct links: one winner, one full; peer restart preserves owner, manual fence charges once, pre-drain rollback refused.');
        await ad.setStopped(false);
        const r=await as.issue(input,now), auditBefore=await b.getRepository(Audit).countBy({event:'autoRevoked'});
        const plan={targets:[{name:'one',fingerprint:'f'.repeat(64)},{name:'two',fingerprint:'d'.repeat(64)}]};
        const revoke=(store)=>store.mutate(r.id,now,(state)=>policy.revokeDownloadShare(state,'bytes'),async()=>plan);
        await a.query("CREATE TRIGGER qa_outbox_error BEFORE INSERT ON notification_queue FOR EACH ROW BEGIN IF NEW.targetName='two' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture outbox'; END IF; END");
        await assert.rejects(revoke(as),/fixture outbox/);assert.equal((await bd.findId(r.id)).revokedAt,null);
        assert.equal(await b.getRepository(Queue).count(),0);assert.equal(await b.getRepository(Audit).countBy({event:'autoRevoked'}),auditBefore);
        await a.query('DROP TRIGGER qa_outbox_error');
        await Promise.all([revoke(as),revoke(bs)]);
        const initial=await b.getRepository(Queue).find();
        assert.equal(initial.length,2);assert.ok(initial.every(v=>v.status==='pending-share-v1'));
        assert.equal(new Set(initial.map(v=>JSON.parse(v.payload).event.id)).size,1);
        assert.equal(await b.getRepository(Audit).countBy({event:'autoRevoked'}),auditBefore+1);
        const {checkRoster}=require('../../dist/model/db/DownloadShareClusterLoad');
        const epoch='3bf3ecb5-c6bf-4c9a-971a-85113e164530',ownerA='3bf3ecb5-c6bf-4c9a-971a-85113e164531',ownerB='3bf3ecb5-c6bf-4c9a-971a-85113e164532';
        const roster=member=>checkRoster({epoch,member,members:['a','b']},{maxTotalMbps:9,maxTotalConcurrent:8,busyTotalMbps:1});
        const stamp=await as.loadClock();await as.publishLoad(roster('a'),ownerA,'idle',stamp);assert.equal(await bs.observeLoad(roster('b')),'unknown');
        await bs.publishLoad(roster('b'),ownerB,'idle',stamp);assert.equal(await as.observeLoad(roster('a')),'idle');
        await bs.publishLoad(roster('b'),ownerB,'busy',stamp);assert.equal(await as.observeLoad(roster('a')),'busy');
        await bs.publishLoad(roster('b'),ownerB,'idle',stamp-10000);assert.equal(await as.observeLoad(roster('a')),'unknown');
        await bs.publishLoad(roster('b'),ownerA,'idle',stamp);await bs.publishLoad(roster('b'),ownerB,'idle',stamp);
        assert.equal(await as.observeLoad(roster('a')),'unknown');
        const lm=new (require('../../dist/db/migrations/mysql/1797600120000-DownloadShareLoadPeers').DownloadShareLoadPeers1797600120000)(),lq=a.createQueryRunner();
        try {
            await assert.rejects(lm.down(lq),/StopDownloadSharing/);await ad.setStopped(true);await lm.down(lq);await lm.up(lq);
            assert.equal(await as.observeLoad(roster('a')),'unknown');
        }finally{await lq.release();}
        console.log('Shared load: missing/stale/reused owner -> unknown, observed viewing -> busy. Revocation and two first notification intents/audit rollback together, then one winner commits both.');
        const qa=new QueueDB({getConnection:async()=>a}),qb=new QueueDB({getConnection:async()=>b});
        const retry=await qa.enqueue({targetName:'fixture',eventType:'downloadShare.autoRevoked',payload:'{}',nextAttemptAt:now,now});
        const [ra,rb]=await Promise.all([qa.findDue(now,10),qb.findDue(now,10)]);
        const claimed=await Promise.all([qa.claimShareRetry(ra.find(v=>v.id===retry.id),now),qb.claimShareRetry(rb.find(v=>v.id===retry.id),now)]);
        assert.equal(claimed.filter(Boolean).length,1);
        await qb.retireUncertainShareRetries(now+3600001);
        assert.equal(await qa.markSent(retry.id,now+3600002,0),false);
        assert.equal((await qa.listFailed())[0].lastError,'DownloadShareDeliveryUnconfirmed');
        console.log('Shared pacing: two concurrent grant attempts -> one grant, one wait. Forced second update failure rolled back global slot. Retry queue: one owner; interrupted claim fenced from stale acknowledgement.');
        console.log('MySQL',opts.version,'2 independent DataSources, actual ORM migrations/locks, audit rollback, stop/resume actors, old-link retention and 12 concurrent issue/stop rounds passed.');
    }finally{await b.destroy();await a.destroy();}
}
if(require.main===module)sandbox(process.argv[2],process.argv[3],run).catch(err=>{console.error(err);process.exitCode=1;});
