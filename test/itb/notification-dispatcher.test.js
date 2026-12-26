'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { HttpStubServer } = require('../support/HttpStubServer');
const NotificationDispatcher = require('../../dist/model/notification/NotificationDispatcher').default;

function makeQueueDB() {
    const rows = [];
    let nextId = 1;
    return {
        rows,
        retireUncertainShareRetries: async () => {},
        cancelPendingShareNotices:async()=>{},
        enqueue: async value => {
            const row = { id: nextId++, status: 'pending', attempts: 0, lastError: null, ...value };
            rows.push(row);
            return row;
        },
        findDue: async (now, limit) =>
            rows.filter(r => r.status === 'pending' && r.nextAttemptAt <= now).slice(0, limit),
        markSent: async (id, now) => {
            const row = rows.find(r => r.id === id);
            if (row) {
                row.status = 'sent';
                row.updatedAt = now;
            }
            return !!row;
        },
        markFailed: async (id, option) => {
            const row = rows.find(r => r.id === id);
            if (row) {
                row.status = option.terminal ? 'failed' : 'pending';
                row.attempts = option.attempts;
                row.nextAttemptAt = option.nextAttemptAt;
                row.lastError = option.lastError;
            }
            return !!row;
        },
        listFailed: async () => rows.filter(r => r.status === 'failed'),
    };
}

// 通知配送は永続キューで管理される (Service プロセス再起動をまたいで再送可能)。
// dispatch() の即時配信が失敗した場合はキューに積まれ、processQueue() の呼び出しで
// 指数バックオフに従い再試行され、最終的に成功する
test('notification dispatcher enqueues a failed delivery and processQueue() retries it to success', async t => {
    let attempts = 0;
    const stub = new HttpStubServer((_req, res) => {
        attempts++;
        res.writeHead(attempts === 1 ? 500 : 200);
        res.end();
    });
    const url = await stub.start();
    // アサーション失敗時でもサーバが開いたまま残りテストランナーが終了しなくなるのを防ぐ
    t.after(() => stub.stop());
    const errors = [];
    const config = {
        getConfig: () => ({
            featureFlags: { notifications: true },
            notifications: {
                targets: [{ name: 'test', type: 'webhook', url }],
                maxAttempts: 3,
                allowPrivateNetworkTargets: true,
                baseDelayMs: 1,
                timeoutMs: 1000,
            },
        }),
    };
    const queueDB = makeQueueDB();
    const dispatcher = new NotificationDispatcher(
        config,
        { getLogger: () => ({ system: { error: e => errors.push(e) } }) },
        { getAll: async () => ({}) },
        { isEncrypted: () => false, decrypt: value => value },
        queueDB,
    );

    // 1 回目の即時配信は失敗するのでキューへ積まれる
    await dispatcher.dispatch('recording.started', { name: 'test' });
    assert.equal(attempts, 1);
    assert.equal(queueDB.rows.length, 1);
    assert.equal(queueDB.rows[0].status, 'pending');

    // nextAttemptAt (baseDelayMs=1) を確実に過ぎさせてから再送する (Date.now() の分解能によるレースを防ぐ)
    await new Promise(resolve => setTimeout(resolve, 20));

    // 再送 (2 回目は成功する)
    const result = await dispatcher.processQueue();
    assert.equal(attempts, 2);
    assert.equal(result.sent, 1);
    assert.equal(result.failed, 0);
    assert.equal(queueDB.rows[0].status, 'sent');
});

test('notification dispatcher is a no-op while disabled', async () => {
    const dispatcher = new NotificationDispatcher(
        { getConfig: () => ({ featureFlags: {} }) },
        {
            getLogger: () => ({
                system: {
                    error: () => {
                        throw new Error('unexpected');
                    },
                },
            }),
        },
        { getAll: async () => ({}) },
        { isEncrypted: () => false, decrypt: value => value },
        makeQueueDB(),
    );
    await dispatcher.dispatch('recording.failed', { name: 'x' });
});

// リトライ上限に達すると failed 履歴として残り、設定画面の失敗履歴取得で参照できる
test('a delivery that exceeds maxAttempts becomes a permanent failure visible via getFailureHistory()', async t => {
    const stub = new HttpStubServer((_req, res) => {
        res.writeHead(500);
        res.end();
    });
    const url = await stub.start();
    // アサーション失敗時でもサーバが開いたまま残りテストランナーが終了しなくなるのを防ぐ
    t.after(() => stub.stop());
    const config = {
        getConfig: () => ({
            featureFlags: { notifications: true },
            notifications: {
                targets: [{ name: 'always-fails', type: 'webhook', url }],
                maxAttempts: 1,
                allowPrivateNetworkTargets: true,
                baseDelayMs: 1,
                timeoutMs: 1000,
            },
        }),
    };
    const queueDB = makeQueueDB();
    const dispatcher = new NotificationDispatcher(
        config,
        { getLogger: () => ({ system: { error: () => {} } }) },
        { getAll: async () => ({}) },
        { isEncrypted: () => false, decrypt: value => value },
        queueDB,
    );
    await dispatcher.dispatch('recording.failed', { name: 'x' });
    // nextAttemptAt (baseDelayMs=1) を確実に過ぎさせてから再送する (Date.now() の分解能によるレースを防ぐ)
    await new Promise(resolve => setTimeout(resolve, 20));
    await dispatcher.processQueue();
    const history = await dispatcher.getFailureHistory();
    assert.equal(history.length, 1);
    assert.equal(history[0].targetName, 'always-fails');
});

test('two workers send one share retry; ambiguous interrupted ownership is visible and never blindly replayed', async t => {
    const fs=require('node:fs/promises'), path=require('node:path'), os=require('node:os');
    const {DataSource}=require('typeorm');
    const Entity=require('../../dist/db/entities/NotificationQueue').default;
    const DB=require('../../dist/model/db/NotificationQueueDB').default;
    const {AddNotificationQueue1785092000000}=require('../../dist/db/migrations/sqlite/1785092000000-AddNotificationQueue');
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'epg-notify-fence-')), file=path.join(dir,'queue.sqlite');
    let a,b,deliveries=0,enabled=true;
    try {
        const open=()=>new DataSource({type:'better-sqlite3',database:file,entities:[Entity]}).initialize();
        a=await open(); await new AddNotificationQueue1785092000000().up(a.createQueryRunner()); b=await open();
        const qa=new DB({getConnection:async()=>a}), qb=new DB({getConnection:async()=>b});
        const target={name:'fixture',type:'webhook',url:'https://stub.invalid/route'};
        const {encodeShareNotice,selectShareTargets}=require('../../dist/model/notification/DownloadShareNotice');
        const value={targetName:'fixture',eventType:'downloadShare.autoRevoked',payload:encodeShareNotice({id:'1'.repeat(36),type:'downloadShare.autoRevoked',occurredAt:Date.now(),
            payload:{shareId:'2'.repeat(36),recordedId:1,reason:'bytes'}},selectShareTargets([target])[0]),
            now:Date.now(),nextAttemptAt:Date.now()-10};
        const row=await qa.enqueue(value);
        const worker=q=>{
            const worker=Object.create(NotificationDispatcher.prototype); worker.queueDB=q; worker.configuration={getConfig:()=>({auth:{enabled:true,allowAnonymous:false,downloadShare:{enabled:true,notifyOnAutoRevoke:enabled}}})};
            worker.getConfig=async()=>({targets:[target]});
            // Delivery adapter is deliberately in-memory: no notification sent anywhere.
            worker.deliverOnce=async()=>{deliveries++;await new Promise(r=>setTimeout(r,25));return true;};
            return worker;
        };
        const wa=worker(qa),wb=worker(qb);
        const results=await Promise.all([wa.processQueue(),wb.processQueue()]);
        assert.equal(results.reduce((n,r)=>n+r.sent,0),1); assert.equal(deliveries,1);
        assert.equal((await a.getRepository(Entity).findOneBy({id:row.id})).status,'sent');

        const lost=await qa.enqueue(value);
        const claimedAt=Date.now();
        assert.equal(await qa.claimShareRetry(lost,claimedAt),true);
        await wb.processQueue();
        assert.equal(deliveries,1);
        await qb.retireUncertainShareRetries(claimedAt+3600001);
        assert.equal(await qa.markSent(lost.id,Date.now(),lost.attempts),false);
        assert.equal(await qa.markFailed(lost.id,{attempts:1,nextAttemptAt:Date.now(),terminal:false,lastError:'old'},lost.attempts),false);
        const [failure]=await qb.listFailed();assert.equal(failure.id,lost.id);assert.equal(failure.lastError,'DownloadShareDeliveryUnconfirmed');
        await wb.processQueue();assert.equal(deliveries,1);
        enabled=false;const optedOut=await qa.enqueue(value);await wb.processQueue();assert.equal(deliveries,1);
        assert.equal((await a.getRepository(Entity).findOneBy({id:optedOut.id})).lastError,'DownloadShareNotificationDisabled');
    } finally {if(b)await b.destroy();if(a)await a.destroy();await fs.rm(dir,{recursive:true,force:true});}
});

test('retiring a claimed share during configuration lookup prevents its stale worker from calling the delivery adapter',async()=>{
    const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{DataSource}=require('typeorm');
    const Entity=require('../../dist/db/entities/NotificationQueue').default, DB=require('../../dist/model/db/NotificationQueueDB').default;
    const {encodeShareNotice,selectShareTargets}=require('../../dist/model/notification/DownloadShareNotice');
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'epg-share-stale-delivery-'));let ds;
    try{
        ds=await new DataSource({type:'better-sqlite3',database:path.join(dir,'private.sqlite'),entities:[Entity]}).initialize();
        await new (require('../../dist/db/migrations/sqlite/1785092000000-AddNotificationQueue').AddNotificationQueue1785092000000)().up(ds.createQueryRunner());
        const db=new DB({getConnection:async()=>ds});
        const t={name:'one',type:'webhook',url:'https://fixture.invalid/target'},envelope=encodeShareNotice({type:'downloadShare.autoRevoked',
            id:'1'.repeat(36),occurredAt:Date.now(),payload:{shareId:'2'.repeat(36),recordedId:5,reason:'bytes'}},selectShareTargets([t])[0]);
        assert.throws(()=>selectShareTargets([t,{...t,name:'other',url:'https://fixture.invalid:443/target#same'}]),/Ambiguous/);
        const row=await db.enqueue({targetName:t.name,eventType:'downloadShare.autoRevoked',payload:envelope,now:Date.now(),nextAttemptAt:Date.now()-20});
        const worker=Object.create(NotificationDispatcher.prototype);worker.queueDB=db;
        worker.configuration={getConfig:()=>({auth:{enabled:true,allowAnonymous:false,downloadShare:{enabled:true,notifyOnAutoRevoke:true}}})};
        let checks=0,deliveries=0;worker.getConfig=async()=>{if(++checks===2)await db.retireUncertainShareRetries(Date.now()+3600100);return {targets:[t]};};
        worker.deliverOnce=async()=>{deliveries++;return true;};
        await worker.processQueue();assert.equal(deliveries,0);
        assert.equal((await ds.getRepository(Entity).findOneBy({id:row.id})).lastError,'DownloadShareDeliveryUnconfirmed');
    }finally{if(ds)await ds.destroy();await fs.rm(dir,{recursive:true,force:true});}
});
