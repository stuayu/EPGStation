'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');
const http = require('node:http');
const { mkdtemp, mkdir, writeFile, truncate, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { DataSource } = require('typeorm');
const DownloadShare = require('../../dist/db/entities/DownloadShare').default;
const DownloadShareControl = require('../../dist/db/entities/DownloadShareControl').default;
const DownloadShareAudit = require('../../dist/db/entities/DownloadShareAudit').default;
const DownloadShareAuditLog = require('../../dist/model/downloadShare/DownloadShareAuditLog').default;
const {
    AddDownloadShareAudit1797600080000,
} = require('../../dist/db/migrations/sqlite/1797600080000-AddDownloadShareAudit');
const { AddDownloadShare1797600070000 } = require('../../dist/db/migrations/sqlite/1797600070000-AddDownloadShare');
const {
    AtomicDownloadShareAudit1797600090000,
} = require('../../dist/db/migrations/sqlite/1797600090000-AtomicDownloadShareAudit');
const DownloadShareDB = require('../../dist/model/db/DownloadShareDB').default;
const DownloadShareStore = require('../../dist/model/downloadShare/DownloadShareStore').default;
const DownloadShareFile = require('../../dist/model/downloadShare/DownloadShareFile').default;
const DownloadShareManager = require('../../dist/model/downloadShare/DownloadShareManager').default;
const DownloadShareHttp = require('../../dist/model/downloadShare/DownloadShareHttp').default;

const Queue = require('../../dist/db/entities/NotificationQueue').default;
const QueueDB = require('../../dist/model/db/NotificationQueueDB').default;
const Dispatcher = require('../../dist/model/notification/NotificationDispatcher').default;
const prefix = '/epg/api/download';
const admin = prefix + '/admin';
const secretHeaders = {
    cookie: 'epgstation_session=admin',
    'content-type': 'application/json',
    'x-epgstation-share-action': '1',
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function setup(t, { trusted = false, big = false, size = 0, dispatcher, loadProbe, ipc, cluster, join = false } = {}) {
    const dir = await mkdtemp(path.join(tmpdir(), 'epg-share-http-'));
    const root = path.join(cluster ?? dir, 'recorded');
    if (!join) await mkdir(root);
    const filepath = path.join(root, '録画.ts');
    if (!join) await writeFile(filepath, Buffer.from('0123456789'));
    if (!join && (big || size)) await truncate(filepath, size || 64 * 1024 * 1024);
    const ds = await new DataSource({
        type: 'better-sqlite3',
        database: cluster ? path.join(cluster,'test.sqlite') : ':memory:',
        entities: [DownloadShare, DownloadShareControl, DownloadShareAudit,Queue],
        synchronize: false,
    }).initialize();
    if (!join) {
        await new (require('../../dist/db/migrations/sqlite/1785092000000-AddNotificationQueue').AddNotificationQueue1785092000000)().up(ds.createQueryRunner());
        await new AddDownloadShare1797600070000().up(ds.createQueryRunner());
        await new AddDownloadShareAudit1797600080000().up(ds.createQueryRunner());
        await new AtomicDownloadShareAudit1797600090000().up(ds.createQueryRunner());
        await new (require('../../dist/db/migrations/sqlite/1797600100000-DownloadSharePacing').DownloadSharePacing1797600100000)().up(ds.createQueryRunner());
        await new (require('../../dist/db/migrations/sqlite/1797600110000-DownloadShareActiveSlots').DownloadShareActiveSlots1797600110000)().up(ds.createQueryRunner());
        await new (require('../../dist/db/migrations/sqlite/1797600120000-DownloadShareLoadPeers').DownloadShareLoadPeers1797600120000)().up(ds.createQueryRunner());
    }
    const audit = new DownloadShareAuditLog({ getConnection: async () => ds });
    const notifications = [];
    const db = new DownloadShareDB({ getConnection: async () => ds });
    const store = new DownloadShareStore(db);
    const config = {
        auth: {
            enabled: true,
            allowAnonymous: false,
            downloadShare: { enabled: true, trustedProxyIps: trusted ? ['127.0.0.1'] : [] },
        },
        recorded: [{ name: 'r', path: root }],
    };
    const configuration = { getConfig: () => config };
    const queue=new QueueDB({getConnection:async()=>ds}), worker=dispatcher??Object.create(Dispatcher.prototype);
    worker.queueDB=queue;
    if(!dispatcher) {
        worker.configuration=configuration;
        worker.getConfig=async()=>({targets:[{name:'fixture',type:'webhook',url:'https://fixture.invalid/local'}]});
        worker.deliverOnce=async(_t,event)=>{notifications.push({type:event.type,payload:event.payload});return true;};
    }
    const auth = {
        isEnabled: () => config.auth.enabled,
        verify: async value =>
            value === 'admin' ? { role: 'admin', uid: 1 } : value === 'user' ? { role: 'user', uid: 2 } : null,
    };
    const files = new DownloadShareFile(
        {
            findId: async id =>
                id === 1
                    ? {
                          id: 1,
                          recordedId: 2,
                          type: 'ts',
                          isExternalFile: false,
                          importStatus: null,
                          parentDirectoryName: 'r',
                          filePath: '録画.ts',
                      }
                    : null,
        },
        { findId: async () => ({ id: 2, startAt: 1, isRecording: false }) },
        configuration,
        ipc ?? {acquireRecordingFileReference:async()=>async()=>{}},
    );
    const manager = new DownloadShareManager(store, files);
    const logs = [];
    let errors = 0;
    const app = express();
    const router=new DownloadShareHttp(
        '/epg/api',
        auth,
        configuration,
        store,
        manager,
        () => {
            errors++;
        },
        audit,
        worker,
        loadProbe,
    );router.mount(app);
    app.use((req, res) => {
        logs.push(req.url);
        res.status(401).end();
    });
    const server = await new Promise(resolve => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = 'http://127.0.0.1:' + server.address().port;
    t.after(async () => {
        router.stopMaintenance();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        // Allow handler finally blocks to release file handles and DB state.
        await sleep(30);
        await ds.destroy();
        await rm(dir, { recursive: true, force: true });
    });
    const call = (url, options) => fetch(base + url, options);
    const post = (url, body = {}, headers = secretHeaders) =>
        call(url, { method: 'POST', headers, body: JSON.stringify(body) });
    const issue = async options => {
        const res = await post(admin, { videoFileId: 1, ...options });
        assert.equal(res.status, 201);
        return res.json();
    };
    const list = async () => (await call(admin, { headers: secretHeaders })).json();
    return {
        call,
        post,
        issue,
        list,
        config,
        logs,
        base,
        store,
        db,
        errors: () => errors,
        filepath,
        auth,
        audit,
        router,notifications,worker,drain:()=>worker.processQueue(),
        ds,
    };
}

test('共有APIは既定無効、管理者のみ発行、既存APIには認証例外なし', async t => {
    const f = await setup(t);
    assert.equal((await f.call(admin)).status, 401);
    assert.equal((await f.call(admin, { headers: { cookie: 'epgstation_session=user' } })).status, 403);
    assert.equal(
        (
            await f.post(
                admin,
                { videoFileId: 1 },
                { cookie: 'epgstation_session=admin', 'content-type': 'application/json' },
            )
        ).status,
        403,
    );
    assert.equal((await f.post(admin, { videoFileId: 1, maxUniqueIps: null })).status, 400);
    f.config.auth.downloadShare.enabled = false;
    assert.equal((await f.post(admin, { videoFileId: 1 })).status, 404);
    f.config.auth.downloadShare.enabled = true;
    f.config.auth.allowAnonymous = true;
    assert.equal((await f.post(admin, { videoFileId: 1 })).status, 404);
    f.config.auth.allowAnonymous = false;
    const issued = await f.issue();
    assert.match(issued.path, /^\/epg\/api\/download\/share\/[A-Za-z0-9_-]{43}$/);
    assert.equal((await f.call('/epg/api/videos/1')).status, 401);
    assert.equal((await f.call(issued.path + '?x=1')).status, 404);
    assert.equal((await f.call(issued.path + '/extra')).status, 404);
    assert.equal((await f.call(issued.path.replace('/download/', '/DOWNLOAD/'))).status, 404);
    assert.equal((await f.call(prefix + '/share/%FF')).status, 404);
    assert.equal((await f.call(issued.path, { method: 'POST' })).status, 404);
    assert.equal((await f.call(prefix + '/share/' + 'Z'.repeat(43))).status, 404);
    assert.deepEqual(f.logs, ['/epg/api/videos/1']);
    const records = await f.list();
    assert.equal(records.shares.length, 1);
    assert.equal(JSON.stringify(records).includes(issued.path.split('/').at(-1)), false);
    assert.equal(f.errors(), 0);
});

test('HEAD/Range/416・ファイル名・キャッシュ禁止・回数と転送量の計測', async t => {
    const f = await setup(t);
    const issued = await f.issue({ maxDownloadStarts: 2 });
    let r = await f.call(issued.path, { method: 'HEAD' });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-length'), '10');
    assert.match(r.headers.get('cache-control'), /no-store/);
    assert.match(r.headers.get('content-disposition'), /%E9%8C%B2%E7%94%BB/);
    assert.equal((await r.arrayBuffer()).byteLength, 0);
    r = await f.call(issued.path, { headers: { range: 'bytes=2-4' } });
    assert.equal(r.status, 206);
    assert.equal(r.headers.get('content-range'), 'bytes 2-4/10');
    assert.equal(await r.text(), '234');
    r = await f.call(issued.path, { headers: { range: 'bytes=5-' } });
    assert.equal(r.status, 206);
    assert.equal(await r.text(), '56789');
    r = await f.call(issued.path, { headers: { range: 'bytes=90-99' } });
    assert.equal(r.status, 416);
    assert.equal(r.headers.get('content-range'), 'bytes */10');
    r = await f.call(issued.path);
    assert.equal(r.status, 200);
    assert.equal(await r.text(), '0123456789');
    await sleep(20);
    const record = (await f.list()).shares[0];
    assert.equal(record.requestsInWindow, 5);
    assert.equal(record.downloadStarts, 2);
    assert.equal(record.sentBytes, 18);
    assert.equal(record.activeTransfers, 0);
    assert.equal(record.reservedBytes, 0);
    assert.equal((await f.call(issued.path)).status, 404);
    assert.equal((await f.list()).shares[0].revokedReason, 'downloadStarts');
    assert.equal(f.errors(), 0);
});

test('信頼済みプロキシだけ実IPを採用し、IP数とリクエスト閾値で拒否・失効', async t => {
    const f = await setup(t, { trusted: true });
    const issued = await f.issue({ maxUniqueIps: 1, maxRequestsPerMinute: 2 });
    assert.equal((await f.call(issued.path)).status, 400);
    const req = ip => f.call(issued.path, { method: 'HEAD', headers: { 'cf-connecting-ip': ip } });
    assert.equal((await req('192.0.2.1')).status, 200);
    assert.equal((await req('192.0.2.1')).status, 200);
    assert.equal((await req('192.0.2.1')).status, 429);
    assert.equal((await req('192.0.2.2')).status, 404);
    assert.equal((await req('192.0.2.1')).status, 404);
    assert.equal((await f.list()).shares[0].revokedReason, 'uniqueIps');
    const second = await f.issue({ maxUniqueIps: 1 });
    f.config.auth.downloadShare.trustedProxyIps = [];
    for (const ip of ['192.0.2.1', '192.0.2.2']) {
        assert.equal((await f.call(second.path, { method: 'HEAD', headers: { 'cf-connecting-ip': ip } })).status, 200);
    }
    assert.equal(f.errors(), 0);
});

test('累計上限超過・個別/録画単位失効・緊急停止と再開で旧URLが復活しない', async t => {
    const f = await setup(t);
    const a = await f.issue({ maxTransferMultiplier: 1 });
    assert.equal(await (await f.call(a.path)).text(), '0123456789');
    await sleep(10);
    assert.equal((await f.call(a.path)).status, 404);
    assert.equal((await f.list()).shares[0].revokedReason, 'bytes');
    const b = await f.issue();
    assert.equal((await f.post(admin + '/revoke/' + b.id)).status, 200);
    assert.equal((await f.call(b.path)).status, 404);
    const c = await f.issue();
    assert.equal((await f.post(admin + '/recorded/2')).status, 200);
    assert.equal((await f.call(c.path)).status, 404);
    const d = await f.issue();
    assert.equal((await f.post(admin + '/stop')).status, 200);
    assert.equal(await f.db.isStopped(), true);
    assert.equal((await f.call(d.path)).status, 404);
    assert.equal((await f.post(admin, { videoFileId: 1 })).status, 409);
    assert.equal((await f.post(admin + '/resume')).status, 200);
    assert.equal(await f.db.isStopped(), false);
    assert.equal((await f.call(d.path)).status, 404);
    const e = await f.issue();
    assert.equal((await f.call(e.path, { method: 'HEAD' })).status, 200);
    assert.equal(f.errors(), 0);
});

test('転送中の個別失効で進行中の接続を強制切断する', { timeout: 10000 }, async t => {
    const f = await setup(t, { big: true });
    const issued = await f.issue();
    const response = await new Promise((resolve, reject) => {
        const req = http.get(f.base + issued.path, res => {
            res.pause();
            resolve(res);
        });
        req.on('error', reject);
    });
    assert.equal(response.statusCode, 200);
    const closed = new Promise(resolve => {
        response.once('aborted', resolve);
        response.once('error', resolve);
        response.once('close', resolve);
    });
    assert.equal((await f.post(admin + '/revoke/' + issued.id)).status, 200);
    response.resume();
    await closed;
    assert.equal(response.complete, false);
    for (let i = 0; i < 50; i++) {
        if ((await f.list()).shares[0].activeTransfers === 0) break;
        await sleep(20);
    }
    const record = (await f.list()).shares[0];
    assert.equal(record.revokedReason, 'manual');
    assert.equal(record.activeTransfers, 0);
    assert.equal(record.reservedBytes, 0);
    assert.equal((await f.call(issued.path)).status, 404);
});

test('累計リクエスト数超過でHEADを含む利用を自動失効する', async t => {
    const f = await setup(t);
    const issued = await f.issue({ maxTotalRequests: 2, maxRequestsPerMinute: 10 });
    assert.equal((await f.call(issued.path, { method: 'HEAD' })).status, 200);
    assert.equal((await f.call(issued.path, { method: 'HEAD' })).status, 200);
    assert.equal((await f.call(issued.path, { method: 'HEAD' })).status, 404);
    const record = (await f.list()).shares.find(row => row.id === issued.id);
    assert.equal(record.totalRequests, 2);
    assert.equal(record.revokedReason, 'totalRequests');
    assert.equal(record.downloadStarts, 0);
});

test('期限切れをHTTPで拒否し、録画ファイルを差し替えても旧リンクは利用できない', async t => {
    const f = await setup(t);
    const expired = await f.issue();
    await f.db.revoke(expired.id, Date.now()); // revocation path is covered separately; expire by issuing with a historical clock
    const old = await f.store.issue(
        {
            videoFileId: 1,
            recordedId: 2,
            createdBy: 1,
            fileFingerprint: 'a'.repeat(64),
            limits: {
                expiresAt: Date.now() - 100,
                ipWindowMs: 86400000,
                maxUniqueIps: 5,
                requestWindowMs: 60000,
                maxRequests: 120,
                maxTotalRequests: 1000,
                maxDownloadStarts: 10,
                maxConcurrent: 4,
                maxBytes: 50,
            },
        },
        Date.now() - 2000,
    );
    assert.equal((await f.call(prefix + '/share/' + old.token)).status, 404);
    assert.equal((await f.list()).shares.find(row => row.id === old.id).revokedReason, 'expired');
    const valid = await f.issue();
    await writeFile(f.filepath, 'different-file');
    assert.equal((await f.call(valid.path)).status, 404);
});

test('監査ログは管理者限定、失効イベントは一度だけ通知し、共有URLとIPを通知に含めない', async t => {
    const f = await setup(t, { trusted: true });
    f.config.auth.downloadShare.notifyOnAutoRevoke = true;
    const issued = await f.issue({ maxUniqueIps: 1 });
    const head = ip => f.call(issued.path, { method: 'HEAD', headers: { 'cf-connecting-ip': ip } });
    assert.equal((await head('192.0.2.1')).status, 200);
    assert.equal((await head('192.0.2.2')).status, 404);
    assert.equal((await head('192.0.2.3')).status, 404);
    assert.equal((await f.call(admin + '/audit')).status, 401);
    assert.equal((await f.call(admin + '/audit', { headers: { cookie: 'epgstation_session=user' } })).status, 403);
    await sleep(20);
    const records = await (await f.call(admin + '/audit?shareId=' + issued.id, { headers: secretHeaders })).json();
    assert.equal(records.events.filter(e => e.event === 'issued').length, 1);
    assert.equal(records.events.filter(e => e.event === 'HEAD').length, 2);
    assert.equal(records.events.filter(e => e.event === 'autoRevoked').length, 1);
    assert.equal(
        records.events.some(e => e.ipGroup === '192.0.2.1'),
        true,
    );
    assert.equal(JSON.stringify(records).includes(issued.path.split('/').at(-1)), false);
    await f.drain();
    assert.equal(f.notifications.length, 1);
    assert.deepEqual(f.notifications[0], {
        type: 'downloadShare.autoRevoked',
        payload: {
            shareId: issued.id,
            recordedId: 2,
            reason: 'uniqueIps',
        },
    });
    const again = await f.issue({ maxTotalRequests: 1 });
    f.config.auth.downloadShare.notifyOnAutoRevoke = false;
    const opts = { method: 'HEAD', headers: { 'cf-connecting-ip': '192.0.2.1' } };
    assert.equal((await f.call(again.path, opts)).status, 200);
    assert.equal((await f.call(again.path, opts)).status, 404);
    await f.drain();
    assert.equal(f.notifications.length, 1);
    assert.equal(f.errors(), 0);
});

test('監査履歴の保持期間を過ぎた行を削除し、GETの実転送量を記録する', async t => {
    const f = await setup(t);
    const now = Date.now();
    await f.audit.append({ event: 'HEAD' }, now - 31 * 86400000);
    await f.audit.prune(now);
    assert.equal(await f.ds.getRepository(DownloadShareAudit).count(), 0);
    const issued = await f.issue();
    assert.equal(await (await f.call(issued.path, { headers: { range: 'bytes=2-5' } })).text(), '2345');
    await sleep(20);
    const events = await f.audit.list(100, 0, Date.now(), issued.id);
    assert.equal(events.find(e => e.event === 'GET').bytes, 4);
    assert.equal(events.find(e => e.event === 'GET').status, 206);
});

test(
    '大容量合成ファイルを並列Rangeで転送し、ハッシュと転送量を検証する',
    { skip: process.env.EPG_SHARE_LARGE_TEST !== '1', timeout: 120000 },
    async t => {
        const { createHash } = require('node:crypto');
        const gib = Number(process.env.EPG_SHARE_LARGE_GIB ?? 2);
        assert.ok(Number.isSafeInteger(gib) && gib >= 2 && gib <= 32);
        const size = gib * 1024 ** 3;
        const f = await setup(t, { size });
        const issued = await f.issue({ maxTransferMultiplier: 1, maxConcurrent: 2 });
        const started = performance.now();
        const rssBefore = process.memoryUsage().rss;
        let peak = rssBefore;
        const timer = setInterval(() => {
            peak = Math.max(peak, process.memoryUsage().rss);
        }, 20);
        try {
            const transfer = async (start, end) => {
                const r = await f.call(issued.path, { headers: { range: 'bytes=' + start + '-' + end } });
                assert.equal(r.status, 206);
                const hash = createHash('sha256');
                let bytes = 0;
                for await (const chunk of r.body) {
                    hash.update(chunk);
                    bytes += chunk.length;
                }
                const expected = createHash('sha256');
                const zero = Buffer.alloc(1024 * 1024);
                if (start === 0) Buffer.from('0123456789').copy(zero);
                for (let i = 0; i < bytes / zero.length; i++) {
                    expected.update(zero);
                    if (i === 0) zero.fill(0);
                }
                assert.equal(hash.digest('hex'), expected.digest('hex'));
                assert.equal(bytes, end - start + 1);
            };
            await Promise.all([transfer(0, size / 2 - 1), transfer(size / 2, size - 1)]);
            for (let i = 0; i < 50; i++) {
                if ((await f.list()).shares[0].activeTransfers === 0) break;
                await sleep(20);
            }
            const row = (await f.list()).shares[0];
            assert.equal(row.sentBytes, size);
            assert.equal(row.activeTransfers, 0);
            assert.equal(row.reservedBytes, 0);
            assert.equal(row.downloadStarts, 1);
            assert.equal((await f.call(issued.path, { headers: { range: 'bytes=0-0' } })).status, 404);
            console.log(
                gib +
                    'GiB benchmark: ' +
                    JSON.stringify({
                        elapsedMs: Math.round(performance.now() - started),
                        peakRssMiB: Math.round(peak / 1024 ** 2),
                        deltaRssMiB: Math.round((peak - rssBefore) / 1024 ** 2),
                    }),
            );
        } finally {
            clearInterval(timer);
        }
    },
);

test('監査トリガー失敗時は発行・失効が原子的に失敗し、共有を緊急停止する', async t => {
    const f = await setup(t, { trusted: true });
    const issued = await f.issue({ maxUniqueIps: 1 });
    const head = ip => f.call(issued.path, { method: 'HEAD', headers: { 'cf-connecting-ip': ip } });
    assert.equal((await head('192.0.2.1')).status, 200);
    await f.ds.query(
        "CREATE TRIGGER fail_audit BEFORE INSERT ON download_share_audit WHEN NEW.event = 'autoRevoked' BEGIN SELECT RAISE(ABORT, 'injected failure'); END",
    );
    assert.equal((await head('192.0.2.2')).status, 503);
    assert.equal(await f.db.isStopped(), true);
    assert.equal((await f.db.findId(issued.id)).revokedAt, null); // atomic rollback
    assert.equal((await head('192.0.2.1')).status, 404);
    assert.equal((await f.post(admin, { videoFileId: 1 })).status, 409);
    await f.ds.query('DROP TRIGGER fail_audit');
    assert.equal((await f.post(admin + '/resume')).status, 200);
    assert.equal((await head('192.0.2.1')).status, 404);
    const history = await f.audit.list(100, 0, Date.now(), issued.id);
    assert.equal(history.filter(e => e.event === 'revoked').length, 1);
    await f.ds.query(
        "CREATE TRIGGER fail_issue_audit BEFORE INSERT ON download_share_audit WHEN NEW.event = 'issued' BEGIN SELECT RAISE(ABORT, 'injected failure'); END",
    );
    const before = (await f.list()).shares.length;
    assert.equal((await f.post(admin, { videoFileId: 1 })).status, 503);
    assert.equal((await f.list()).shares.length, before);
    assert.equal(await f.db.isStopped(), true);
});

test('停止中はDBへ直接発行しても拒否し、稼働中の再開操作は旧リンクを失効させない', async t => {
    const f = await setup(t);
    const issued = await f.issue();
    const row = await f.db.findId(issued.id);
    await f.db.setStopped(true);
    await assert.rejects(
        f.store.issue(
            {
                videoFileId: row.videoFileId,
                recordedId: row.recordedId,
                createdBy: row.createdBy,
                fileFingerprint: row.fileFingerprint,
                limits: JSON.parse(row.limitsJson),
            },
            Date.now(),
        ),
        /DownloadShareStopped/,
    );
    await f.db.setStopped(false);
    assert.equal((await f.post(admin + '/resume')).status, 200);
    assert.equal((await f.call(issued.path, { method: 'HEAD' })).status, 200);
});

test('自動失効から実際のNotificationDispatcher経由で署名付きWebhookとDiscord形式をローカル配送する', async t => {
    const { createHmac } = require('node:crypto');
    const NotificationDispatcher = require('../../dist/model/notification/NotificationDispatcher').default;
    const received = [];
    const server = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        received.push({ path: req.url, body: Buffer.concat(chunks).toString(), headers: req.headers });
        res.statusCode = 200;
        res.end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    });
    const url = 'http://127.0.0.1:' + server.address().port;
    const secret = 'test-only-secret';
    const dispatcher = new NotificationDispatcher(
        {
            getConfig: () => ({
                auth:{enabled:true,allowAnonymous:false,downloadShare:{enabled:true,notifyOnAutoRevoke:true}},
                featureFlags: { notifications: true },
                notifications: {
                    allowPrivateNetworkTargets: true,
                    targets: [
                        {
                            name: 'webhook-test',
                            type: 'webhook',
                            url: url + '/webhook',
                            secret,
                            events: ['downloadShare.autoRevoked'],
                        },
                        {
                            name: 'discord-test',
                            type: 'discord',
                            url: url + '/discord',
                            events: ['downloadShare.autoRevoked'],
                        },
                        { name: 'ignored', type: 'webhook', url: url + '/ignored', events: ['recording.started'] },
                    ],
                },
            }),
        },
        { getLogger: () => ({ system: { error: () => {} } }) },
        { getAll: async () => ({}) },
        { isEncrypted: () => false },
        {
            enqueue: async () => {
                throw new Error('unexpected retry');
            },
        },
    );
    const f = await setup(t, { trusted: true, dispatcher });
    f.config.auth.downloadShare.notifyOnAutoRevoke = true;
    const issued = await f.issue({ maxUniqueIps: 1 });
    for (const [ip, status] of [
        ['192.0.2.1', 200],
        ['192.0.2.2', 404],
        ['192.0.2.3', 404],
    ]) {
        assert.equal(
            (await f.call(issued.path, { method: 'HEAD', headers: { 'cf-connecting-ip': ip } })).status,
            status,
        );
    }
    assert.equal(received.length,0);await f.drain();
    for (let i = 0; i < 100 && received.length < 2; i++) await sleep(10);
    assert.equal(received.length, 2);
    const hook = received.find(r => r.path === '/webhook');
    assert.equal(hook.headers['x-epgstation-event'], 'downloadShare.autoRevoked');
    assert.equal(
        hook.headers['x-epgstation-signature-256'],
        'sha256=' + createHmac('sha256', secret).update(hook.body).digest('hex'),
    );
    assert.deepEqual(JSON.parse(hook.body).payload, { shareId: issued.id, recordedId: 2, reason: 'uniqueIps' });
    const discord = JSON.parse(received.find(r => r.path === '/discord').body);
    assert.equal(discord.embeds[0].title, '録画共有リンクを自動失効しました');
    assert.equal(discord.embeds[0].color, 15158332);
    assert.equal(JSON.stringify(received).includes(issued.path.split('/').at(-1)), false);
    assert.equal(
        received.some(r => r.body.includes('192.0.2.')),
        false,
    );
});

test('同一リンクの並列Rangeは帯域上限を共有する', { timeout: 15000 }, async t => {
    const size = 256 * 1024;
    const f = await setup(t, { size });
    const issued = await f.issue({ maxMbps: 1, maxConcurrent: 2 });
    const started = performance.now();
    const download = async (start, end) => {
        const r = await f.call(issued.path, { headers: { range: 'bytes=' + start + '-' + end } });
        assert.equal(r.status, 206);
        assert.equal((await r.arrayBuffer()).byteLength, end - start + 1);
    };
    await Promise.all([download(0, size / 2 - 1), download(size / 2, size - 1)]);
    const elapsedMs = performance.now() - started;
    assert.ok(elapsedMs >= (size / 125) * 0.98, 'shared limit exceeded: ' + elapsedMs);
    console.log('per-link measured Mbps: ' + ((size * 8) / elapsedMs / 1000).toFixed(3));
    const row = (await f.list()).shares.find(r => r.id === issued.id);
    assert.equal(row.limits.maxMbps, 1);
    assert.equal(row.sentBytes, size);
    assert.equal(row.activeTransfers, 0);
});

test('異なるリンクの並列転送もService全体帯域上限を共有する', { timeout: 15000 }, async t => {
    const size = 128 * 1024;
    const f = await setup(t, { size });
    f.config.auth.downloadShare.maxTotalMbps = 1;
    const a = await f.issue(),
        b = await f.issue({ maxMbps: 10 });
    const started = performance.now();
    await Promise.all(
        [a, b].map(async item => {
            const r = await f.call(item.path);
            assert.equal(r.status, 200);
            assert.equal((await r.arrayBuffer()).byteLength, size);
        }),
    );
    const elapsedMs = performance.now() - started;
    assert.ok(elapsedMs >= ((size * 2) / 125) * 0.98, 'global limit exceeded: ' + elapsedMs);
    console.log('global measured Mbps: ' + ((size * 2 * 8) / elapsedMs / 1000).toFixed(3));
});

test('Service全体の接続上限、転送進捗、帯域待ち中の緊急停止と資源解放', { timeout: 15000 }, async t => {
    const f = await setup(t, { size: 2 * 1024 ** 2 });
    f.config.auth.downloadShare.maxTotalConcurrent = 1;
    f.config.auth.downloadShare.maxTotalMbps = 1;
    const a = await f.issue(),
        b = await f.issue();
    const r = await f.call(a.path);
    assert.equal(r.status, 200);
    const reader = r.body.getReader();
    assert.ok((await reader.read()).value.length > 0);
    const denied = await f.call(b.path);
    assert.equal(denied.status, 429);
    assert.equal((await f.call(b.path, { method: 'HEAD' })).status, 200);
    const { traffic } = await f.list();
    assert.equal(traffic.maxTotalConcurrent, 1);
    assert.equal(traffic.maxTotalMbps, 1);
    assert.equal(traffic.transfers.length, 1);
    const transfer = traffic.transfers[0];
    assert.equal(transfer.shareId, a.id);
    assert.equal(transfer.requestedBytes, 2 * 1024 ** 2);
    assert.equal(transfer.rangeStart, 0);
    assert.ok(transfer.sentBytes > 0 && transfer.sentBytes < transfer.requestedBytes);
    assert.ok(transfer.bytesPerSecond > 0);
    assert.ok(transfer.etaSeconds > 0);
    const started = performance.now();
    assert.equal((await f.post(admin + '/stop')).status, 200);
    await assert.rejects(async () => {
        for (;;) {
            if ((await reader.read()).done) break;
        }
    });
    for (let i = 0; i < 50; i++) {
        if ((await f.list()).traffic.transfers.length === 0) break;
        await sleep(20);
    }
    assert.ok(performance.now() - started < 2500);
    const final = await f.list();
    assert.equal(final.traffic.transfers.length, 0);
    assert.equal(final.shares.find(row => row.id === a.id).reservedBytes, 0);
    assert.equal(final.shares.find(row => row.id === a.id).activeTransfers, 0);
    assert.equal((await f.call(a.path)).status, 404);
});

test('帯域設定の不正値は拒否し、無制限0を許容する', async t => {
    const f = await setup(t);
    for (const maxMbps of [-1, 10001, 0.5, null, '1']) {
        assert.equal((await f.post(admin, { videoFileId: 1, maxMbps })).status, 400);
    }
    const a = await f.issue({ maxMbps: 0 });
    assert.equal((await f.call(a.path)).status, 200);
});

test('busy recording/viewing QoS caps aggregate parallel transfers even when normal global rate is unlimited',
    { timeout: 15000 }, async t => {
        const size = 128 * 1024;
        const f = await setup(t, { size, loadProbe: async () => false });
        f.config.auth.downloadShare.maxTotalMbps = 0;
        f.config.auth.downloadShare.busyTotalMbps = 1;
        const a = await f.issue(), b = await f.issue();
        const started = performance.now();
        await Promise.all([a, b].map(async item => {
            const r = await f.call(item.path);
            assert.equal(r.status, 200);
            assert.equal((await r.arrayBuffer()).byteLength, size);
        }));
        const elapsed = performance.now() - started;
        assert.ok(elapsed >= (size * 2 / 125) * 0.98, 'busy protection exceeded: ' + elapsed);
        const { traffic } = await f.list();
        assert.equal(traffic.maxTotalMbps, 0);
        assert.equal(traffic.effectiveTotalMbps, 1);
        assert.ok(['busy', 'unknown'].includes(traffic.loadState));
    });

test('in-flight download detects transition to a busy load cap and stops promptly on emergency revoke',
    { timeout: 15000 }, async t => {
        let idle = true;
        const f = await setup(t, { size: 4 * 1024 * 1024, loadProbe: async () => idle });
        f.config.auth.downloadShare.maxTotalMbps = 8;
        f.config.auth.downloadShare.busyTotalMbps = 1;
        const a = await f.issue();
        const response = await f.call(a.path);
        assert.equal(response.status, 200);
        const reader = response.body.getReader();
        assert.ok((await reader.read()).value.length > 0);
        let traffic = (await f.list()).traffic;
        assert.equal(traffic.loadState, 'idle');
        assert.equal(traffic.effectiveTotalMbps, 8);
        idle = false;
        // Sample freshness is 2s; the actual HTTP transfer continues to sample
        // while reads are backpressured, and the admin query observes the cap.
        for (let i = 0; i < 70; i++) {
            const { done } = await Promise.race([reader.read(), sleep(1000).then(() => { throw Error('read timeout'); })]);
            assert.equal(done, false);
            traffic = (await f.list()).traffic;
            if (traffic.loadState === 'busy') break;
            await sleep(35);
        }
        assert.equal(traffic.loadState, 'busy');
        assert.equal(traffic.effectiveTotalMbps, 1);
        assert.equal(traffic.transfers.length, 1);
        assert.equal((await f.post(admin + '/stop')).status, 200);
        await assert.rejects(async () => {
            for (;;) if ((await reader.read()).done) break;
        });
        for (let i = 0; i < 50; i++) {
            if ((await f.list()).traffic.transfers.length === 0) break;
            await sleep(20);
        }
        const final = await f.list();
        const row = final.shares.find(x => x.id === a.id);
        assert.equal(final.traffic.transfers.length, 0);
        assert.equal(row.activeTransfers, 0);
        assert.equal(row.reservedBytes, 0);
    });

test('stop and resume acknowledge only a committed actor audit; database failures preserve the safety latch', async t => {
    const f=await setup(t), a=await f.issue(), b=await f.issue();
    await f.ds.query("CREATE TRIGGER qa_stop_fault BEFORE INSERT ON download_share_audit WHEN NEW.event='stop' BEGIN SELECT RAISE(ABORT,'fixture unavailable'); END");
    assert.equal((await f.post(admin+'/stop')).status,503);
    assert.equal(await f.db.isStopped(),true,'separate emergency safety latch');
    for(const row of [a,b]) assert.equal((await f.db.findId(row.id)).revokedAt,null,'all revocations rolled back');
    let events=await f.audit.list(100,0,Date.now());
    assert.equal(events.filter(e=>['stop','revoked'].includes(e.event)).length,0);
    assert.equal((await f.call(a.path,{method:'HEAD'})).status,404);
    await f.ds.query('DROP TRIGGER qa_stop_fault');
    const stopped=await f.post(admin+'/stop');
    assert.equal(stopped.status,200);assert.deepEqual(await stopped.json(),{revoked:2,stopped:true});
    events=await f.audit.list(100,0,Date.now());
    assert.deepEqual(events.filter(e=>e.event==='stop').map(e=>e.actorId),[1]);
    assert.equal(events.filter(e=>e.event==='revoked').length,2);
    await f.ds.query("CREATE TRIGGER qa_resume_fault BEFORE INSERT ON download_share_audit WHEN NEW.event='resume' BEGIN SELECT RAISE(ABORT,'fixture unavailable'); END");
    assert.equal((await f.post(admin+'/resume')).status,503);assert.equal(await f.db.isStopped(),true);
    assert.equal((await f.audit.list(100,0,Date.now())).filter(e=>e.event==='resume').length,0);
    await f.ds.query('DROP TRIGGER qa_resume_fault');
    assert.equal((await f.post(admin+'/resume')).status,200);
    assert.equal(await f.db.isStopped(),false);
    assert.equal((await f.call(b.path,{method:'HEAD'})).status,404);
    assert.deepEqual((await f.audit.list(100,0,Date.now())).filter(e=>e.event==='resume').map(e=>e.actorId),[1]);
});

test('administrative actions require the same active administrator and enabled authentication at command admission', async t => {
    const f=await setup(t), verify=f.auth.verify;
    for (const [change,status] of [// 認証を無効にした場合は全員が管理者になるので、ここでは拒否を期待しない
        ['anonymous',404],['signout',401],['role',403],['different',403]]) {
        f.config.auth.enabled=true;f.config.auth.allowAnonymous=false;
        let checks=0;
        f.auth.verify=async v=>{
            if(++checks===2){
                if(change==='anonymous')f.config.auth.allowAnonymous=true;
                if(change==='signout')return null;
                if(change==='role')return {role:'user',uid:1};
                if(change==='different')return {role:'admin',uid:9};
            }
            return verify(v);
        };
        assert.equal((await f.post(admin+'/stop')).status,status,change);
        assert.equal(await f.db.isStopped(),false);
    }
    assert.equal((await f.audit.list(100,0,Date.now())).filter(e=>e.event==='stop').length,0);
});

test('authenticated issue, HEAD, and an interrupted ranged transfer use recording references; a disabled share feature never opens the file',async t=>{
    let n=0,active=0;const ipc={acquireRecordingFileReference:async id=>{
        assert.equal(id,1);n++;active++;let released=false;
        return async()=>{assert.equal(released,false);released=true;active--;};
    }};
    const f=await setup(t,{size:2*1024*1024,ipc});
    f.config.auth.downloadShare.enabled=false;
    assert.equal((await f.post(admin,{videoFileId:1})).status,404);assert.equal(n,0);
    f.config.auth.downloadShare.enabled=true;
    const issued=await f.issue({maxMbps:1});
    assert.equal(n,1);assert.equal(active,0);
    assert.equal((await f.call(issued.path,{method:'HEAD'})).status,200);
    for(let i=0;i<100&&active;i++)await sleep(5);
    assert.equal(n,2);assert.equal(active,0);
    const ac=new AbortController();const response=await f.call(issued.path,{signal:ac.signal,headers:{Range:'bytes=0-1048575'}});
    assert.equal(response.status,206);const reader=response.body.getReader();
    assert.ok((await reader.read()).value.length);assert.equal(active,1);
    ac.abort();await reader.cancel().catch(()=>{});
    for(let i=0;i<100&&active;i++)await sleep(10);
    assert.equal(n,3);assert.equal(active,0);
});


test('two independent Services share static link/global pace slots and one auto-revoke transition', {timeout:15000}, async t => {
    const cluster=await mkdtemp(path.join(tmpdir(),'epg-share-cluster-'));
    // Setup owns two distinct TypeORM connections and loopback HTTP servers. No configured service is used.
    try {
        const size=128*1024, a=await setup(t,{cluster,size}), b=await setup(t,{cluster,join:true});
        assert.notEqual(a.ds,b.ds);
        a.config.auth.downloadShare.maxTotalMbps=1; b.config.auth.downloadShare.maxTotalMbps=1;
        await Promise.all([a.list(),b.list()]); // both start up BEFORE opening a transfer; reboot fencing is a separate gate
        const x=await a.issue(), y=await b.issue();
        const read=async(f,url)=>{const r=await f.call(url);assert.equal(r.status,200);assert.equal((await r.arrayBuffer()).byteLength,size);};
        let start=performance.now();
        await Promise.all([read(a,x.path),read(b,y.path)]);
        const globalMs=performance.now()-start;
        assert.ok(globalMs>=0.98*size*2/125,'global duplicated: '+globalMs);
        a.config.auth.downloadShare.maxTotalMbps=0; b.config.auth.downloadShare.maxTotalMbps=0;
        const z=await a.issue({maxMbps:1});
        start=performance.now();
        await Promise.all([read(a,z.path),read(b,z.path)]);
        const linkMs=performance.now()-start;
        assert.ok(linkMs>=0.98*size*2/125,'link duplicated: '+linkMs);
        console.log(JSON.stringify({twoServices:true,combinedGlobalMbps:(size*2*8/globalMs/1000).toFixed(3),combinedLinkMbps:(size*2*8/linkMs/1000).toFixed(3)}));
        a.config.auth.downloadShare.notifyOnAutoRevoke=true; b.config.auth.downloadShare.notifyOnAutoRevoke=true;
        const w=await a.issue({maxTotalRequests:1});
        await a.call(w.path,{method:'HEAD'});
        const denied=await Promise.all([a,b].map(f=>f.call(w.path,{method:'HEAD'})));
        assert.ok(denied.every(r=>r.status===404));
        assert.equal(a.notifications.length+b.notifications.length,0);
        await Promise.all([a.drain(),b.drain()]);
        assert.equal(a.notifications.length+b.notifications.length,1);
        assert.equal((await a.audit.list(100,0,Date.now(),w.id)).filter(e=>e.event==='autoRevoked').length,1);
    } finally {
        t.after(()=>rm(cluster,{recursive:true,force:true}));
    }
});

test('late joining Service cannot revoke or settle a peer mid-response', {timeout:15000},async t=>{
    const cluster=await mkdtemp(path.join(tmpdir(),'epg-share-late-'));
    try {
        const size=128*1024, a=await setup(t,{cluster,size}), link=await a.issue({maxMbps:1,maxConcurrent:1});
        const res=await a.call(link.path); assert.equal(res.status,200);
        const reader=res.body.getReader(); let n=(await reader.read()).value.length;
        const b=await setup(t,{cluster,join:true});
        const snap=(await b.list()).shares.find(x=>x.id===link.id);
        assert.equal(snap.revokedAt,null);assert.equal(snap.activeTransfers,1);
        await b.store.pruneAccessWindows(Date.now());
        assert.equal((await b.call(link.path)).status,429); // cannot reclaim owner's occupied slot
        for(;;){const {done,value}=await reader.read();if(done)break;n+=value.length;}
        assert.equal(n,size);
        for(let i=0;i<100&&(await b.list()).shares[0].activeTransfers;i++)await sleep(5);
        const final=(await b.list()).shares[0]; assert.equal(final.revokedAt,null);
        assert.deepEqual([final.sentBytes,final.reservedBytes,final.activeTransfers],[size,0,0]);
        assert.equal((await b.call(link.path,{method:'HEAD'})).status,200);
    }finally{t.after(()=>rm(cluster,{recursive:true,force:true}));}
});

test('independent Service HTTP responses share a GET concurrency budget across different links; HEAD is free', {timeout:15000}, async t=>{
    const cluster=await mkdtemp(path.join(tmpdir(),'epg-share-admission-'));
    try {
        const size=128*1024,a=await setup(t,{cluster,size}),b=await setup(t,{cluster,join:true});
        for(const f of [a,b])f.config.auth.downloadShare.maxTotalConcurrent=1;
        const x=await a.issue({maxMbps:1}),y=await b.issue({maxMbps:1});
        const responses=await Promise.all([a.call(x.path),b.call(y.path)]);
        assert.deepEqual(responses.map(r=>r.status).sort(),[200,429]);const winner=responses[0].ok?0:1;
        const f=[b,a][winner], link=[y,x][winner];
        const snap=await f.list();
        assert.equal(snap.traffic.occupiedSlots,1);
        assert.equal(snap.traffic.transfers.length,0); // peer owns the only shared slot
        assert.equal(snap.shares.find(s=>s.id===link.id).downloadStarts,0);
        assert.equal((await f.call(link.path,{method:'HEAD'})).status,200);
        assert.equal((await responses[winner].arrayBuffer()).byteLength,size);
        for(let i=0;i<100&&(await f.list()).traffic.occupiedSlots;i++)await sleep(5);
        assert.equal((await f.call(link.path,{headers:{range:'bytes=0-9'}})).status,206);
        assert.equal(a.errors()+b.errors(),0);
    }finally{t.after(()=>rm(cluster,{recursive:true,force:true}));}
});

test('revocation/audit/initial target intents commit together or roll back together; restart only dispatches pinned destinations',async t=>{
    const cluster=await mkdtemp(path.join(tmpdir(),'epg-share-outbox-'));
    try {
        const a=await setup(t,{cluster}),b=await setup(t,{cluster,join:true});
        const orig=[{name:'A',type:'webhook',url:'https://fixture.invalid/a'},{name:'B',type:'discord',url:'https://fixture.invalid/b'}];
        let current=orig;
        for(const f of [a,b]){f.config.auth.downloadShare.notifyOnAutoRevoke=true;f.worker.getConfig=async()=>({targets:current});}
        const trigger=async(f,x)=>{assert.equal((await f.call(x.path,{method:'HEAD'})).status,200);return (await f.call(x.path,{method:'HEAD'})).status;};
        const first=await a.issue({maxTotalRequests:1});
        await a.ds.query("CREATE TRIGGER fail_second BEFORE INSERT ON notification_queue WHEN NEW.targetName='B' BEGIN SELECT RAISE(ABORT,'fixture second'); END");
        assert.equal(await trigger(a,first),503);assert.equal(await b.db.isStopped(),true);
        assert.equal((await b.db.findId(first.id)).revokedAt,null);
        assert.equal((await b.audit.list(100,0,Date.now(),first.id)).filter(x=>x.event==='autoRevoked').length,0);
        assert.equal(await b.ds.getRepository(Queue).count(),0);await a.ds.query('DROP TRIGGER fail_second');
        await a.post(admin+'/resume');const x=await a.issue({maxTotalRequests:1});
        assert.equal(await trigger(a,x),404); // A never runs the worker after commit
        const rows=await b.ds.getRepository(Queue).find();
        assert.equal(rows.length,2);assert.ok(rows.every(r=>r.status==='pending-share-v1'));
        assert.equal(new Set(rows.map(r=>JSON.parse(r.payload).event.id)).size,1);
        assert.ok(rows.every(r=>!r.payload.includes('fixture.invalid')&&!r.payload.includes(x.path.split('/').at(-1))));
        current=[orig[0],{...orig[1],url:'https://fixture.invalid/CHANGED'}];
        await Promise.all([b.drain(),b.drain()]);assert.equal(b.notifications.length,1);
        assert.equal((await b.ds.getRepository(Queue).findOneBy({targetName:'B'})).status,'failed');
        const lost=await b.issue({maxTotalRequests:1});assert.equal(await trigger(b,lost),404);
        let attempts=0;b.worker.deliverOnce=async()=>{attempts++;return false;}; // ambiguous ACK, not safe to replay
        await b.drain();await b.drain();assert.equal(attempts,2);
        const failed=await b.ds.getRepository(Queue).findBy({lastError:'DownloadShareDeliveryUnconfirmed'});
        assert.equal(failed.length,2);
        assert.equal(a.notifications.length,0);
    }finally{t.after(()=>rm(cluster,{recursive:true,force:true}));}
});

test('a peer with only viewers lowers other Services aggregate rate; missing/stale/duplicate reports never authorize idle', {timeout:20000},async t=>{
    const cluster=await mkdtemp(path.join(tmpdir(),'epg-share-load-cluster-'));
    try{
        const size=96*1024,epoch='3bf3ecb5-c6bf-4c9a-971a-85113e164530';
        let viewing=false;
        const a=await setup(t,{cluster,size,loadProbe:async()=>true});
        const b=await setup(t,{cluster,join:true,loadProbe:async()=>!viewing});
        const configure=(s,member)=>Object.assign(s.config.auth.downloadShare,{maxTotalMbps:9,busyTotalMbps:1,
            loadCluster:{epoch,member,members:['alpha','beta']}});
        configure(a,'alpha');configure(b,'beta');
        const wait=async(state)=>{
            const until=performance.now()+6000;let traffic;
            do{traffic=(await a.list()).traffic;
                if(traffic?.loadState===state){assert.equal(traffic.loadScope,'cluster');return traffic;}
                await sleep(30);
            }while(performance.now()<until);
            assert.fail('expected '+state+' got '+JSON.stringify(traffic));
        };
        a.router.startMaintenance();
        assert.equal((await wait('unknown')).effectiveTotalMbps,1);
        b.router.startMaintenance();
        assert.equal((await wait('idle')).effectiveTotalMbps,9);
        viewing=true; // no download, admin request, or other traffic at peer B
        assert.equal((await wait('busy')).effectiveTotalMbps,1);
        const x=await a.issue(),y=await a.issue(),start=performance.now();
        await Promise.all([x,y].map(async link=>{
            const res=await a.call(link.path);assert.equal(res.status,200);assert.equal((await res.arrayBuffer()).byteLength,size);
        }));
        const elapsed=performance.now()-start;
        assert.ok(elapsed>=2*size/125*0.98,'busy combined Mbps exceeded');
        console.log('Peer-only viewing aggregate Mbps:',(2*size*8/elapsed/1000).toFixed(3));
        b.router.stopMaintenance();assert.equal((await wait('unknown')).effectiveTotalMbps,1);
        // Both processes are still alive; never replace an old owner solely because of inactivity.
        const c=await setup(t,{cluster,join:true,loadProbe:async()=>true});configure(c,'beta');
        c.router.startMaintenance();await sleep(80);
        const [conflict]=await a.ds.query('SELECT loadState FROM download_share_load_peer WHERE memberId=?',['beta']);
        assert.equal(conflict.loadState,'conflict');
        assert.equal((await wait('unknown')).effectiveTotalMbps,1);
        b.router.startMaintenance();await sleep(80);
        assert.equal((await a.ds.query('SELECT loadState FROM download_share_load_peer WHERE memberId=?',['beta']))[0].loadState,'conflict');
    }finally{t.after(()=>rm(cluster,{recursive:true,force:true}));}
});
