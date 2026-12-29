'use strict';
// ダウンロード共有の HTTP 境界: 無効時の 404、管理操作の認可、入力検証。通信はループバックのみ。
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const { mkdtemp, writeFile, appendFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { DataSource } = require('typeorm');
const DownloadShareDB = require('../../dist/model/db/DownloadShareDB').default;
const DownloadShareStore = require('../../dist/model/downloadShare/DownloadShareStore').default;
const DownloadShareFile = require('../../dist/model/downloadShare/DownloadShareFile').default;
const DownloadShareManager = require('../../dist/model/downloadShare/DownloadShareManager').default;
const DownloadShareAuditLog = require('../../dist/model/downloadShare/DownloadShareAuditLog').default;
const DownloadShareHttp = require('../../dist/model/downloadShare/DownloadShareHttp').default;

const prefix = '/api/download';
const admin = prefix + '/admin';
const unknownId = '00000000-0000-0000-0000-000000000000';
const adminHeaders = {
    cookie: 'epgstation_session=admin',
    'content-type': 'application/json',
    'x-epgstation-share-action': '1',
};
const migrations = [
    ['1785092000000-AddNotificationQueue', 'AddNotificationQueue1785092000000'],
    ['1797600070000-AddDownloadShare', 'AddDownloadShare1797600070000'],
    ['1797600080000-AddDownloadShareAudit', 'AddDownloadShareAudit1797600080000'],
    ['1797600090000-AtomicDownloadShareAudit', 'AtomicDownloadShareAudit1797600090000'],
    ['1797600100000-DownloadSharePacing', 'DownloadSharePacing1797600100000'],
    ['1797600110000-DownloadShareActiveSlots', 'DownloadShareActiveSlots1797600110000'],
    ['1797600120000-DownloadShareLoadPeers', 'DownloadShareLoadPeers1797600120000'],
];

async function waitUntil(predicate) {
    for (let i = 0; i < 2000; i++) {
        if (await predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('timeout waiting for condition');
}

async function setup(t, { audit = true } = {}) {
    const dir = await mkdtemp(path.join(tmpdir(), 'epg-share-ut-'));
    const filepath = path.join(dir, 'video.ts');
    await writeFile(filepath, '0123456789');
    const ds = await new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [path.join(__dirname, '../../dist/db/entities/*.js')],
        synchronize: false,
    }).initialize();
    for (const [file, name] of migrations) {
        const Migration = require(`../../dist/db/migrations/sqlite/${file}`)[name];
        await new Migration().up(ds.createQueryRunner());
    }
    const config = {
        dbtype: 'sqlite',
        auth: { enabled: true, allowAnonymous: false, downloadShare: { enabled: true, trustedProxyIps: [] } },
        recorded: [{ name: 'r', path: dir }],
    };
    const configuration = { getConfig: () => config };
    const state = { uid: 1, errors: 0, verify: null };
    const auth = {
        isEnabled: () => config.auth.enabled,
        verify: async value => {
            if (state.verify) return state.verify(value);
            if (value === 'admin') return { role: 'admin', uid: state.uid };
            return value === 'user' ? { role: 'user', uid: 2 } : null;
        },
    };
    const provider = { getConnection: async () => ds };
    const store = new DownloadShareStore(new DownloadShareDB(provider));
    const video = {
        id: 1,
        recordedId: 2,
        type: 'ts',
        isExternalFile: false,
        importStatus: null,
        parentDirectoryName: 'r',
        filePath: 'video.ts',
    };
    const files = new DownloadShareFile(
        { findId: async id => (id === 1 ? video : null) },
        { findId: async () => ({ id: 2, startAt: 1, isRecording: false }) },
        configuration,
        { acquireRecordingFileReference: async () => async () => {} },
    );
    const auditLog = audit ? new DownloadShareAuditLog(provider) : undefined;
    const router = new DownloadShareHttp(
        '/api',
        auth,
        configuration,
        store,
        new DownloadShareManager(store, files),
        () => state.errors++,
        auditLog,
        { prepareShareTargets: async () => ({ targets: [] }) },
    );
    const app = express();
    router.mount(app);
    app.use((_req, res) => res.status(418).end());
    const server = await new Promise(resolve => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const idle = () => router.pending === 0 && router.admitted === 0;
    t.after(async () => {
        router.stopMaintenance();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await waitUntil(idle);
        await ds.destroy();
        await rm(dir, { recursive: true, force: true });
    });
    const base = 'http://127.0.0.1:' + server.address().port;
    const call = (url, options) => fetch(base + url, options);
    const get = url => call(url, { headers: adminHeaders });
    const post = (url, body = {}, headers = adminHeaders) =>
        call(url, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
    const issue = async options => {
        const res = await post(admin, { videoFileId: 1, ...options });
        assert.equal(res.status, 201);
        return res.json();
    };
    const list = async () => (await get(admin)).json();
    /** 監査ログの書き込みまで終わってから応答を返す。 */
    const download = async (url, options) => {
        const res = await call(url, options);
        const body = await res.text();
        await waitUntil(idle);
        return { status: res.status, headers: res.headers, body };
    };
    return { call, get, post, issue, list, download, config, state, store, router, filepath };
}

test('共有が無効になる条件では、管理者にも共有URLにも 404 を返す', async t => {
    const f = await setup(t);
    const issued = await f.issue();
    const disable = [
        () => (f.config.auth.allowAnonymous = true),
        () => delete f.config.auth.allowAnonymous,
        () => (f.config.auth.downloadShare.enabled = false),
        () => delete f.config.auth.downloadShare,
    ];
    const original = structuredClone(f.config);
    for (const change of disable) {
        change();
        for (const res of [await f.get(admin), await f.post(admin, { videoFileId: 1 }), await f.call(issued.path)]) {
            assert.equal(res.status, 404, change.toString());
            assert.match(res.headers.get('cache-control'), /no-store/);
        }
        Object.assign(f.config, structuredClone(original));
    }
    assert.equal((await f.download(issued.path)).body, '0123456789');
});

test('認証無効時は共有機能トグルが有効なら管理 API を使え、system actor を記録する', async t => {
    const f = await setup(t);
    f.config.auth.enabled = false;
    const headers = { 'content-type': 'application/json', 'x-epgstation-share-action': '1' };

    assert.equal((await f.call(admin, { headers })).status, 200);
    const issuedResponse = await f.post(admin, { videoFileId: 1 }, headers);
    assert.equal(issuedResponse.status, 201);
    const issued = await issuedResponse.json();
    assert.equal((await f.download(issued.path)).status, 200);
    const shares = await f.list();
    assert.equal(shares.shares[0].createdBy, 0);
    assert.equal((await f.get(admin + '/audit')).status, 200);
});

test('共有の経路は形の違う URL を 404 にし、他の API には影響しない', async t => {
    const f = await setup(t);
    const issued = await f.issue();
    for (const url of [
        prefix,
        prefix + '/other',
        prefix + '/share/short',
        prefix + '/share/%FF',
        issued.path + '?a=1',
        issued.path + '/x',
        issued.path.replace('/download/', '/Download/'),
        prefix + '/share/' + 'Z'.repeat(43),
    ]) {
        assert.equal((await f.download(url)).status, 404, url);
    }
    assert.equal((await f.download(issued.path, { method: 'POST' })).status, 404);
    assert.equal((await f.call('/api/videos/1')).status, 418);
});

test('管理操作は管理者セッションと専用ヘッダーが揃わないと拒否する', async t => {
    const f = await setup(t);
    const actions = ['', '/stop', '/resume', '/revoke-all', '/revoke/' + unknownId, '/recorded/2'];
    for (const suffix of actions) {
        const url = admin + suffix;
        const without = key => {
            const headers = { ...adminHeaders };
            delete headers[key];
            return headers;
        };
        assert.equal((await f.post(url, {}, without('cookie'))).status, 401, suffix);
        assert.equal((await f.post(url, {}, { ...adminHeaders, cookie: 'epgstation_session=user' })).status, 403);
        assert.equal((await f.post(url, {}, without('x-epgstation-share-action'))).status, 403, suffix);
        assert.equal((await f.post(url, {}, { ...adminHeaders, 'content-type': 'text/plain' })).status, 403);
    }
    assert.equal((await f.call(admin)).status, 401);
    assert.equal((await f.call(admin, { headers: { cookie: 'epgstation_session=user' } })).status, 403);
    assert.equal((await f.list()).shares.length, 0);
});

test('受付後に権限が失われた操作は実行しない', async t => {
    const f = await setup(t);
    for (const [second, expected] of [
        [null, 401],
        [{ role: 'user', uid: 1 }, 403],
        [{ role: 'admin', uid: 9 }, 403],
    ]) {
        let count = 0;
        f.state.verify = async () => (++count === 1 ? { role: 'admin', uid: 1 } : second);
        assert.equal((await f.post(admin, { videoFileId: 1 })).status, expected);
    }
    let count = 0;
    f.state.verify = async () => {
        if (++count === 2) f.config.auth.downloadShare.enabled = false;
        return { role: 'admin', uid: 1 };
    };
    assert.equal((await f.post(admin, { videoFileId: 1 })).status, 404);
    f.config.auth.downloadShare.enabled = true;
    f.state.verify = null;
    assert.equal((await f.list()).shares.length, 0);
});

test('発行の入力は許可した項目と正の整数だけを受け付ける', async t => {
    const f = await setup(t);
    for (const body of [
        '{broken',
        '[]',
        {},
        { videoFileId: '1' },
        { videoFileId: 0 },
        { videoFileId: 1.5 },
        { videoFileId: 1, unknown: 1 },
        { videoFileId: 1, maxUniqueIps: null },
        { videoFileId: 1, maxMbps: -1 },
        { videoFileId: 1, ttlSeconds: 1 },
        { videoFileId: 1, ttlSeconds: 31 * 86400 },
        { videoFileId: 1, maxTransferMultiplier: 101 },
    ]) {
        assert.equal((await f.post(admin, body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await f.post(admin, { videoFileId: 99 })).status, 404);
    assert.equal((await f.list()).shares.length, 0);
    const issued = await f.issue({ ttlSeconds: 60, maxMbps: 0 });
    assert.match(issued.path, /^\/api\/download\/share\/[A-Za-z0-9_-]{43}$/);
    assert.equal(f.state.errors, 0);
});

test('一覧と監査ログの検索条件・失効先の ID を検証する', async t => {
    const f = await setup(t);
    for (const query of ['limit=0', 'limit=101', 'limit=a', 'offset=-1', 'offset=x']) {
        assert.equal((await f.get(admin + '?' + query)).status, 400, query);
    }
    assert.equal((await f.get(admin + '/audit?offset=100001')).status, 400);
    assert.equal((await f.get(admin + '/audit?shareId=abc')).status, 400);
    assert.equal((await f.get(admin + '?limit=1&offset=0')).status, 200);
    assert.equal((await f.post(admin + '/recorded/0')).status, 400);
    assert.equal((await f.post(admin + '/revoke/abc')).status, 400);
    assert.equal((await f.post(admin + '/unknown')).status, 404);
    const issued = await f.issue();
    await f.download(issued.path, { method: 'HEAD' });
    const audit = await (await f.get(admin + '/audit?shareId=' + issued.id)).json();
    assert.ok(audit.events.some(e => e.event === 'HEAD'));
    assert.equal(JSON.stringify(audit).includes(issued.path.split('/').at(-1)), false);
});

test('監査ログが無い構成では監査の取得を 503 にする', async t => {
    const f = await setup(t, { audit: false });
    assert.equal((await f.get(admin + '/audit')).status, 503);
});

test('個別・録画単位・一括の失効後は共有URLを使えない', async t => {
    const f = await setup(t);
    for (const suffix of [id => '/revoke/' + id, () => '/recorded/2', () => '/revoke-all']) {
        const issued = await f.issue();
        assert.equal((await f.download(issued.path)).status, 200);
        const res = await f.post(admin + suffix(issued.id));
        assert.deepEqual(await res.json(), { revoked: 1, stopped: false });
        assert.equal((await f.download(issued.path)).status, 404);
    }
});

test('緊急停止中は配信も発行も拒否し、再開で発行できる', async t => {
    const f = await setup(t);
    const issued = await f.issue();
    assert.equal((await (await f.post(admin + '/stop')).json()).stopped, true);
    assert.equal((await f.download(issued.path)).status, 404);
    assert.equal((await f.post(admin, { videoFileId: 1 })).status, 409);
    assert.equal((await f.list()).stopped, true);
    assert.equal((await (await f.post(admin + '/resume')).json()).stopped, false);
    assert.equal((await f.download(issued.path)).status, 404);
    await f.issue();
});

test('HEAD と Range に応じ、範囲外は 416 にする', async t => {
    const f = await setup(t);
    const issued = await f.issue();
    const head = await f.download(issued.path, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), '10');
    assert.equal(head.body, '');
    const partial = await f.download(issued.path, { headers: { range: 'bytes=2-4' } });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('content-range'), 'bytes 2-4/10');
    assert.equal(partial.body, '234');
    const outside = await f.download(issued.path, { headers: { range: 'bytes=90-' } });
    assert.equal(outside.status, 416);
    assert.equal(outside.headers.get('content-range'), 'bytes */10');
});

test('発行後に録画ファイルが変わった共有は失効する', async t => {
    const f = await setup(t);
    const issued = await f.issue();
    await appendFile(f.filepath, 'changed');
    assert.equal((await f.download(issued.path)).status, 404);
    assert.equal((await f.list()).shares[0].revokedReason, 'fileChanged');
});

test('同時接続上限は 429、信頼済みプロキシで実IPが無ければ 400 にする', async t => {
    const f = await setup(t);
    const issued = await f.issue();
    f.config.auth.downloadShare.maxTotalConcurrent = 1;
    f.router.admitted = 1;
    assert.equal((await f.call(issued.path)).status, 429);
    // 応答の後で pending が戻るため、値を差し替える前に後処理の完了を待つ
    await waitUntil(() => f.router.pending === 0);
    f.router.admitted = 0;
    f.router.pending = 64;
    assert.equal((await f.call(issued.path)).status, 429);
    f.router.pending = 0;
    f.config.auth.downloadShare.trustedProxyIps = ['127.0.0.1'];
    assert.equal((await f.download(issued.path)).status, 400);
    const forwarded = await f.download(issued.path, { headers: { 'cf-connecting-ip': '203.0.113.5' } });
    assert.equal(forwarded.body, '0123456789');
});

test('帯域設定が不正な場合は配信も一覧も 503 にする', async t => {
    const f = await setup(t);
    const issued = await f.issue();
    for (const bad of [{ maxTotalMbps: -1 }, { busyTotalMbps: 0 }, { maxTotalConcurrent: 65 }]) {
        f.config.auth.downloadShare = { enabled: true, trustedProxyIps: [], ...bad };
        assert.equal((await f.download(issued.path)).status, 503, JSON.stringify(bad));
        assert.equal((await f.get(admin)).status, 503);
    }
    assert.ok(f.state.errors > 0);
});

test('保守処理は起動直後に期限切れの記録を整理し、二重には起動しない', async t => {
    const f = await setup(t);
    let pruned = 0;
    f.store.pruneAccessWindows = async () => {
        pruned++;
        throw new Error('fixture');
    };
    f.router.startMaintenance();
    f.router.startMaintenance();
    await waitUntil(() => f.state.errors === 1 && !f.router.maintenanceRunning);
    assert.equal(pruned, 1);
    f.router.stopMaintenance();
    assert.equal(f.router.maintenanceTimer, null);
});
