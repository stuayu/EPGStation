'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { DataSource } = require('typeorm');
const DownloadShare = require('../../dist/db/entities/DownloadShare').default;
const DownloadShareControl = require('../../dist/db/entities/DownloadShareControl').default;
const { AddDownloadShare1797600070000 } = require('../../dist/db/migrations/sqlite/1797600070000-AddDownloadShare');
const DownloadShareDB = require('../../dist/model/db/DownloadShareDB').default;
const DownloadShareStore = require('../../dist/model/downloadShare/DownloadShareStore').default;
const {
    countDownloadShareRequest,
    beginDownloadShareTransfer,
    reserveDownloadShareBytes,
} = require('../../dist/util/DownloadSharePolicy');

const now = 1700000000000;
const limits = {
    expiresAt: now + 86400000,
    ipWindowMs: 86400000,
    maxUniqueIps: 2,
    requestWindowMs: 60000,
    maxRequests: 120,
    maxDownloadStarts: 10,
    maxConcurrent: 4,
    maxBytes: 100,
};
const input = { videoFileId: 1, recordedId: 2, createdBy: 3, fileFingerprint: 'a'.repeat(64), limits };
const open = async database =>
    new DataSource({
        type: 'better-sqlite3',
        database,
        entities: [DownloadShare, DownloadShareControl],
        synchronize: false,
        invalidWhereValuesBehavior: { null: 'throw', undefined: 'throw' },
    }).initialize();
const dbFor = source => new DownloadShareDB({ getConnection: async () => source });
const count = (store, id, ip, time = now + 1) =>
    store.mutate(id, time, (state, policy) => countDownloadShareRequest(state, policy, time, ip));

test('SQLite migration up/down/up and persistent revocation across reconnect', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'epg-download-share-'));
    const database = path.join(directory, 'test.db');
    let source;
    try {
        source = await open(database);
        const migration = new AddDownloadShare1797600070000();
        await migration.up(source.createQueryRunner());
        await migration.down(source.createQueryRunner());
        await migration.up(source.createQueryRunner());
        let db = dbFor(source);
        let store = new DownloadShareStore(db);
        const issued = await store.issue(input, now);
        const row = await store.findToken(issued.token);
        assert.equal(row.id, issued.id);
        assert.notEqual(row.tokenHash, issued.token);
        assert.equal(JSON.stringify(row).includes(issued.token), false);
        assert.equal(await store.findToken('bad'), null);
        assert.equal(await store.findToken('Z'.repeat(43)), null);
        const result = await count(store, issued.id, '192.0.2.1');
        assert.equal(result.allowed, true);
        assert.equal((await count(store, issued.id, '192.0.2.2')).allowed, true);
        assert.deepEqual(await count(store, issued.id, '192.0.2.3'), {
            allowed: false,
            revoked: true,
            reason: 'uniqueIps',
        });
        await source.destroy();
        source = await open(database);
        db = dbFor(source);
        store = new DownloadShareStore(db);
        const record = (await store.list(10, 0, now + 2))[0];
        assert.equal(record.revokedReason, 'uniqueIps');
        assert.equal(record.uniqueIps, 2);
        assert.equal(record.requestsInWindow, 2);
        assert.equal('tokenHash' in record, false);
        assert.equal('fileFingerprint' in record, false);
        assert.equal((await count(store, issued.id, '192.0.2.1')).allowed, false);
        assert.equal(await db.compareAndSwap(row.id, row.revision, row.stateJson, null), false);
    } finally {
        if (source?.isInitialized) await source.destroy();
        await rm(directory, { recursive: true, force: true });
    }
});

test('CAS handles concurrent counting and refuses stale updates after manual and bulk revocation', async () => {
    const source = await open(':memory:');
    try {
        await new AddDownloadShare1797600070000().up(source.createQueryRunner());
        const db = dbFor(source);
        const store = new DownloadShareStore(db);
        const first = await store.issue(input, now);
        const second = await store.issue(input, now);
        const third = await store.issue({ ...input, recordedId: 4 }, now);
        await Promise.all(Array.from({ length: 10 }, () => count(store, first.id, '192.0.2.1')));
        const records = await store.list(10, 0, now + 2);
        assert.equal(records.find(row => row.id === first.id).requestsInWindow, 10);
        const stale = await db.findId(first.id);
        assert.equal(await store.revokeRecorded(2, now + 3), 2);
        assert.equal(await store.revoke(first.id, now + 4), 0);
        assert.equal(await db.compareAndSwap(first.id, stale.revision, stale.stateJson, null), false);
        assert.equal((await count(store, second.id, '192.0.2.1')).reason, 'manual');
        assert.equal(await store.revokeAll(now + 5), 1);
        assert.equal((await count(store, third.id, '192.0.2.1')).reason, 'manual');
        assert.equal(await store.revokeAll(now + 6), 0);
    } finally {
        await source.destroy();
    }
});

test('persistent reservations prevent parallel quota overshoot and corrupted state fails closed', async () => {
    const source = await open(':memory:');
    try {
        await new AddDownloadShare1797600070000().up(source.createQueryRunner());
        const store = new DownloadShareStore(dbFor(source));
        const first = await store.issue(input, now);
        for (const id of ['a', 'b']) {
            assert.equal(
                (await store.mutate(first.id, now + 1, (s, p) => beginDownloadShareTransfer(s, p, now + 1, id, true)))
                    .allowed,
                true,
            );
        }
        const results = await Promise.all(
            ['a', 'b'].map(id =>
                store.mutate(first.id, now + 2, (s, p) => reserveDownloadShareBytes(s, p, now + 2, id, 60)),
            ),
        );
        assert.equal(results.filter(v => v.allowed).length, 1);
        assert.equal(results.find(v => !v.allowed).reason, 'bytes');
        const record = (await store.list(10, 0, now + 3))[0];
        assert.equal(record.revokedReason, 'bytes');
        assert.equal(record.reservedBytes, 60);
        const broken = await store.issue(input, now);
        await source.getRepository(DownloadShare).update({ id: broken.id }, { stateJson: '{}' });
        await assert.rejects(count(store, broken.id, '192.0.2.1'), /InvalidDownloadShareState/);
        await assert.rejects(store.issue({ ...input, limits: {} }, now), /InvalidDownloadShareLimits/);
    } finally {
        await source.destroy();
    }
});

test('再起動や無応答では既存予約を取り消さず、永久失効後のみ未確定バイトを1度だけ計上する', async () => {
    const source = await open(':memory:');
    try {
        await new AddDownloadShare1797600070000().up(source.createQueryRunner());
        const db = dbFor(source);
        const firstStore = new DownloadShareStore(db);
        const interrupted = await firstStore.issue(input, now);
        const other = await firstStore.issue(input, now);
        await firstStore.mutate(interrupted.id, now + 1, (s, p) =>
            beginDownloadShareTransfer(s, p, now + 1, 'old', true),
        );
        await firstStore.mutate(interrupted.id, now + 2, (s, p) => reserveDownloadShareBytes(s, p, now + 2, 'old', 10));
        const restarted = new DownloadShareStore(db);
        await restarted.pruneAccessWindows(now + 7200000);
        let record = (await restarted.list(10, 0, now + 7200000)).find(x => x.id === interrupted.id);
        assert.deepEqual([record.revokedReason,record.sentBytes,record.reservedBytes,record.activeTransfers],[null,0,10,1]);
        // An unidentifiable old session may already have written these bytes. Only its owner
        // can finish the session, or expiry/manual revoke can make the link permanently inert.
        await restarted.pruneAccessWindows(limits.expiresAt);
        await firstStore.settle(interrupted.id, 'old', 10, true); // late completion: never count twice
        await restarted.pruneAccessWindows(limits.expiresAt + 1);
        const rows = await restarted.list(10, 0, limits.expiresAt + 2);
        record = rows.find(x => x.id === interrupted.id);
        assert.deepEqual([record.revokedReason,record.sentBytes,record.reservedBytes,record.activeTransfers],['expired',10,0,0]);
        assert.equal(rows.find(row => row.id === other.id).revokedAt,null);
        assert.equal(await restarted.isActive(interrupted.id,now),false); // wall clock rollback cannot reopen a fenced link
        await restarted.setStopped(true);
        assert.equal(await new DownloadShareStore(db).isStopped(), true);
    } finally {
        await source.destroy();
    }
});

test('定期メンテナンスは失効済みリンクの古いIPを削除しても累計と失効状態を維持する', async () => {
    const source = await open(':memory:');
    try {
        await new AddDownloadShare1797600070000().up(source.createQueryRunner());
        const db = dbFor(source);
        const store = new DownloadShareStore(db);
        const issued = await store.issue(input, now);
        await count(store, issued.id, '192.0.2.1', now + 1);
        await store.revoke(issued.id, now + 2);
        await store.pruneAccessWindows(now + 2 * 86400000);
        const row = await db.findId(issued.id);
        const state = JSON.parse(row.stateJson);
        assert.deepEqual(state.ipLastSeen, []);
        assert.deepEqual(state.requests, []);
        assert.equal(state.totalRequests, 1);
        assert.equal(row.revokedReason, 'manual');
        assert.equal((await count(store, issued.id, '192.0.2.1', now + 3)).allowed, false);
    } finally {
        await source.destroy();
    }
});

test('独立したSQLite接続でも停止状態・失効CAS・原子的監査を共有する', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'epg-share-cross-db-'));
    const file = path.join(dir, 'share.db');
    const Audit = require('../../dist/db/entities/DownloadShareAudit').default;
    const {
        AddDownloadShareAudit1797600080000,
    } = require('../../dist/db/migrations/sqlite/1797600080000-AddDownloadShareAudit');
    const {
        AtomicDownloadShareAudit1797600090000,
    } = require('../../dist/db/migrations/sqlite/1797600090000-AtomicDownloadShareAudit');
    const make = () =>
        new DataSource({
            type: 'better-sqlite3',
            database: file,
            entities: [DownloadShare, DownloadShareControl, Audit],
            synchronize: false,
        }).initialize();
    let a, b;
    try {
        a = await make();
        await new AddDownloadShare1797600070000().up(a.createQueryRunner());
        await new AddDownloadShareAudit1797600080000().up(a.createQueryRunner());
        const migration = new AtomicDownloadShareAudit1797600090000();
        await migration.up(a.createQueryRunner());
        await migration.down(a.createQueryRunner());
        await migration.up(a.createQueryRunner());
        b = await make();
        const da = dbFor(a),
            db = dbFor(b);
        const sa = new DownloadShareStore(da),
            sb = new DownloadShareStore(db);
        const issued = await sa.issue(input, now);
        const stale = await db.findId(issued.id);
        await da.setStopped(true);
        assert.equal(await sb.isStopped(), true);
        await assert.rejects(sb.issue(input, now), /DownloadShareStopped/);
        assert.equal(await da.revokeAll(now + 1), 1);
        assert.equal(await db.compareAndSwap(stale.id, stale.revision, stale.stateJson, null), false);
        assert.equal(await sb.isActive(issued.id, now + 2), false);
        await da.setStopped(false);
        assert.equal(await sb.isActive(issued.id, now + 2), false);
        const history = await b.getRepository(Audit).find({ where: { shareId: issued.id }, order: { id: 'ASC' } });
        assert.deepEqual(
            history.map(e => e.event),
            ['issued', 'revoked'],
        );
        assert.equal(history[0].actorId, 3);
    } finally {
        if (b?.isInitialized) await b.destroy();
        if (a?.isInitialized) await a.destroy();
        await rm(dir, { recursive: true, force: true });
    }
});

test('database pacing loses no atomicity on link update failure or canceled owner; shutdown fences migration down',async()=>{
    const dir=await mkdtemp(path.join(tmpdir(),'epg-pace-txn-')), file=path.join(dir,'test.sqlite');
    const migration=new (require('../../dist/db/migrations/sqlite/1797600100000-DownloadSharePacing').DownloadSharePacing1797600100000)();
    let a,b;
    try{
        a=await open(file); const q=a.createQueryRunner();
        await new AddDownloadShare1797600070000().up(q);
        await q.query('ALTER TABLE download_share_control ADD COLUMN nextPaceMs BIGINT NOT NULL DEFAULT 0');
        await migration.up(q);await migration.up(q);b=await open(file);
        const da=dbFor(a),db=dbFor(b), current=Date.now();
        const x=await new DownloadShareStore(da).issue({...input,limits:{...limits,expiresAt:current+3600000}},current);
        await a.query("CREATE TRIGGER fail_pace BEFORE UPDATE OF nextPaceMs ON download_share BEGIN SELECT RAISE(ABORT,'fixture'); END");
        await assert.rejects(da.reservePace(x.id,12500,1,1),/fixture/);
        assert.equal((await b.query('SELECT nextPaceMs FROM download_share_control'))[0].nextPaceMs,0);
        await a.query('DROP TRIGGER fail_pace');
        const first=await da.reservePace(x.id,125000,1,1);assert.equal(first.granted,true);
        const abandoned=await db.reservePace(x.id,12500,1,1);assert.equal(abandoned.granted,false);
        await assert.rejects(migration.down(q),/StopDownloadSharingBeforeRollback/);
        await da.setStopped(true);
        await assert.rejects(db.reservePace(x.id,10,1,1),/Unavailable/);
        await migration.down(q);await migration.up(q);
        assert.equal((await b.query('SELECT stopped FROM download_share_control'))[0].stopped,1);
    }finally{if(b)await b.destroy();if(a)await a.destroy();await rm(dir,{recursive:true,force:true});}
});

test('global index includes pre-migration reservations, refuses an unconfirmed permit, and blocks rollback while occupied',async()=>{
    const ds=await open(':memory:');try{
        const q=ds.createQueryRunner(),db=dbFor(ds),store=new DownloadShareStore(db);
        await new AddDownloadShare1797600070000().up(q);
        const legacy=await store.issue(input,now),other=await store.issue(input,now);
        await store.mutate(legacy.id,now,(s,p)=>beginDownloadShareTransfer(s,p,now,'legacy',true));
        const m=new (require('../../dist/db/migrations/sqlite/1797600110000-DownloadShareActiveSlots').DownloadShareActiveSlots1797600110000)();
        await m.up(q);assert.equal(await store.sharedOccupancy(),1);
        const row=await db.findId(other.id);
        assert.equal(await db.compareAndAdmit(row.id,row.revision,row.stateJson,0,1),'full');
        // Submit a malformed proposed update: postcondition must roll back revision AND occupancy.
        await assert.rejects(db.compareAndAdmit(row.id,row.revision,row.stateJson,0,2),/Unconfirmed/);
        assert.equal((await db.findId(row.id)).revision,row.revision);assert.equal(await store.sharedOccupancy(),1);
        const plan=await ds.query('EXPLAIN QUERY PLAN SELECT SUM(activeSlotCount) FROM download_share WHERE activeSlotCount>0');
        assert.ok(plan.some(p=>p.detail.includes('IDX_download_share_active_slots')));
        await ds.query("UPDATE download_share SET stateJson='{}' WHERE id=?",[row.id]);assert.equal(await store.sharedOccupancy(),66);
        await ds.query('UPDATE download_share SET stateJson=? WHERE id=?',[row.stateJson,row.id]);
        await assert.rejects(m.down(q),/StopDownloadSharingBeforeRollback/);
        await db.setStopped(true);await assert.rejects(m.down(q),/DrainDownloadSharesBeforeRollback/);
        await store.settle(legacy.id,'legacy',0,true);await m.down(q);await m.up(q);
        assert.equal(await store.sharedOccupancy(),0);
    }finally{await ds.destroy();}
});

test('a future Service clock denies locally without expiring a live peer or clearing its reservation; a slow clock cannot serve past DB expiry',async()=>{
    const ds=await open(':memory:');try{
        const q=ds.createQueryRunner(),db=dbFor(ds),store=new DownloadShareStore(db),real=Date.now();
        await new AddDownloadShare1797600070000().up(q);
        const future={...input,limits:{...limits,expiresAt:real+3600000}};
        const issued=await store.issue(future,real);
        await store.mutate(issued.id,real,(s,p)=>beginDownloadShareTransfer(s,p,real,'peer',true));
        await store.mutate(issued.id,real,(s,p)=>reserveDownloadShareBytes(s,p,real,'peer',10));
        await store.pruneAccessWindows(real+7200000);
        const skewed=await store.mutate(issued.id,real+7200000,()=>{throw Error('not reached')});
        assert.deepEqual(skewed,{allowed:false,reason:'expired',revoked:false});
        const entry=(await store.list(10,0,real))[0];
        assert.deepEqual([entry.revokedAt,entry.reservedBytes,entry.activeTransfers],[null,10,1]);
        assert.equal(await store.isActive(issued.id,real),true);assert.equal(await store.isStopped(),false);
        const old=await store.issue(input,now);
        assert.equal(await store.isActive(old.id,now+1),false);
    }finally{await ds.destroy();}
});

test('load roster rejects mismatching caps, slow/future reports and occupied migration rollback',async()=>{
    const ds=await open(':memory:');
    try{
        const q=ds.createQueryRunner(),db=dbFor(ds);
        await new AddDownloadShare1797600070000().up(q);
        const m=new (require('../../dist/db/migrations/sqlite/1797600120000-DownloadShareLoadPeers').DownloadShareLoadPeers1797600120000)();
        await m.up(q);
        const {checkRoster}=require('../../dist/model/db/DownloadShareClusterLoad');
        const epoch='42a4ed29-0086-4042-83b1-98d92e0ba5a2',owner='47a4ed29-0086-4042-83b1-98d92e0ba5a2';
        const config={epoch,member:'a',members:['a']},rates={maxTotalMbps:9,busyTotalMbps:1,maxTotalConcurrent:8};
        const valid=checkRoster(config,rates);
        assert.throws(()=>checkRoster({...config,members:['a','a']},rates),/Invalid/);
        assert.throws(()=>checkRoster(config,{...rates,busyTotalMbps:undefined}),/Invalid/);
        const stamp=await db.loadClock();
        for(const offset of [-8000,8000]){
            await db.publishLoad(valid,owner,'idle',stamp+offset);
            assert.equal(await db.observeLoad(valid),'unknown');
        }
        await db.publishLoad(valid,owner,'idle',stamp);
        assert.equal(await db.observeLoad(valid),'idle');
        assert.equal(await db.observeLoad(checkRoster(config,{...rates,maxTotalMbps:100})),'unknown');
        await assert.rejects(m.down(q),/StopDownloadSharing/);
        await db.setStopped(true);await m.down(q);await m.up(q);assert.equal(await db.observeLoad(valid),'unknown');
    }finally{await ds.destroy();}
});
