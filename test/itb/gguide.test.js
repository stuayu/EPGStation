'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { mkdtemp, rm, readFile, readdir } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { HttpStubServer } = require('../support/HttpStubServer');
const GGuideModel = require('../../dist/model/gguide/GGuideModel').default;
const { default: GGuideClient, guideKey } = require('../../dist/model/gguide/GGuideClient');
const channels = require('../fixtures/gguide/channels.json');
const listings = require('../fixtures/gguide/listings.json');
const detail = require('../fixtures/gguide/detail.json');
const index = { 4: { 101: { id: 400101 }, 102: { id: 400102 } } };
const key = 'ab'.repeat(20);
const now = Date.parse('2026-01-01T15:05:00Z');

async function setup(t, handler) {
    const server = new HttpStubServer((req, res) => {
        const url = new URL(req.url, 'http://localhost');
        const json = (value, status = 200) => {
            res.writeHead(status, { 'content-type': 'application/json' });
            res.end(JSON.stringify(value));
        };
        if (handler?.(url, req, json)) return;
        switch (url.pathname) {
            case '/katana/getid':
                return json({ userId: 'stub-user' });
            case '/katana/getseed':
                return json({ seed: 'abcd', vcode: 'stub-code', expires: 20991231235959 });
            case '/epg/channelList':
                return json(channels);
            case '/epg/searchListing':
                return json(listings);
            case '/epg/markupTalent':
                return json(detail);
            default:
                return json({}, 404);
        }
    });
    const base = await server.start();
    t.after(() => server.stop());
    const cacheDir = await mkdtemp(join(tmpdir(), 'epg-guide-'));
    t.after(() => rm(cacheDir, { recursive: true, force: true }));
    const config = {
        enabled: true,
        globeSTBAPIBaseURL: base,
        roviAPIBaseURL: base,
        cacheDir,
        userKeySeed: key,
        // このファイルの疑似応答は BSD の局一覧なので、既定の複数種別取得を使わない。
        types: ['bsd'],
    };
    const db = {
        getConnection: async () => ({
            manager: { count: async () => 2, findOneBy: async () => ({ gcn: '1201', eid: '987654', type: 'bsd' }) },
        }),
    };
    const logs = [];
    const logger = { getLogger: () => ({ system: { warn: value => logs.push(value) } }) };
    const model = () =>
        new GGuideModel({ getConfig: () => ({ gGuide: config }) }, { isEncrypted: () => false }, db, logger);
    return { server, config, model, logs };
}

test('seed 失効時は1回だけ再取得し、複数GCNと日付を渡す。304・再起動・部分障害では成功分を保持する', async t => {
    let attempts = 0;
    let fail = false;
    const { server, config, model, logs } = await setup(t, (url, req, json) => {
        if (url.pathname === '/epg/channelList' && ++attempts === 1) {
            json({}, 401);
            return true;
        }
        if (req.headers['if-modified-since']) {
            json({}, 304);
            return true;
        }
        if (fail && url.pathname === '/epg/searchListing') {
            json({}, 500);
            return true;
        }
    });
    const guide = model();
    assert.deepEqual(await Promise.all([guide.refresh(index, now), guide.refresh(index, now)]), [true, true]);
    assert.equal(server.requests.filter(req => req.url === '/katana/getseed').length, 2);
    assert.equal(server.requests.filter(req => req.url === '/katana/getid').length, 1);
    const last = server.requests.at(-1);
    const url = new URL(last.url, 'http://localhost');
    assert.deepEqual(Object.fromEntries(url.searchParams), { date: '20260102', gcn: '1201,1202', fmt: 'json' });
    assert.equal(last.headers['user-agent'], 'Katana/310.102.1');
    assert.equal(last.headers['x-ktn-user-id'], 'stub-user');
    assert.equal(last.headers['x-ktn-vcode'], 'stub-code');
    assert.equal(last.headers['x-ktn-key'], guideKey('abcd', key));
    const fresh = model();
    assert.equal(await fresh.refresh(index, now + 1000), false);
    assert.equal(await fresh.refresh(index, now + 360 * 60000), true);
    assert.equal(server.requests.at(-2).headers['if-modified-since'], new Date(now).toUTCString());
    fail = true;
    assert.equal(await fresh.refresh(index, now + 720 * 60000), false);
    assert.equal((await model().snapshot()).updatedAt, now + 360 * 60000);
    assert.equal((await model().status()).lastError, 'RefreshFailed');
    assert.deepEqual(logs, ['G-GUIDE refresh failed: HTTP 500']);
    for (const file of await readdir(config.cacheDir)) {
        const data = await readFile(join(config.cacheDir, file), 'utf8');
        assert.ok(!data.includes(key) && !data.includes('stub-user') && !data.includes('stub-code'));
    }
    const result = await fresh.detail({ id: -1, source: 'gguide' });
    assert.deepEqual(result.talents, detail.Detail.talents);
    assert.match(server.requests.at(-1).url, /markupTalent\?gcn=1201&type=BSD&eid=987654&ct=kddi/);
});

test('無効・秘密値未設定で通信せず、認証失敗は2回で終了。外部リダイレクトを追わない', async t => {
    const { server, config, model } = await setup(t, (url, req, json) => {
        if (url.pathname === '/epg/channelList') {
            json({}, 403);
            return true;
        }
    });
    config.enabled = false;
    assert.equal(await model().refresh(index, now), false);
    config.enabled = true;
    config.userKeySeed = '';
    assert.equal((await model().status()).lastError, 'Unconfigured');
    assert.equal(await model().refresh(index, now), false);
    assert.equal(server.requests.length, 0);
    config.userKeySeed = key;
    await assert.rejects(new GGuideClient(config).fetch(index), /AuthenticationFailed/);
    assert.equal(server.requests.filter(r => r.url.startsWith('/epg/channelList')).length, 2);
    const redirect = new HttpStubServer((_req, res) => {
        res.writeHead(302, { location: config.globeSTBAPIBaseURL + '/redirected' });
        res.end();
    });
    const base = await redirect.start();
    t.after(() => redirect.stop());
    await assert.rejects(new GGuideClient({ ...config, globeSTBAPIBaseURL: base }).fetch(index), /302/);
    assert.ok(!server.requests.some(r => r.url === '/redirected'));
});

test('一部の局・番組が壊れていても取り込み、件数を記録し、欠けた局は前回分を残す。全滅なら置換しない', async t => {
    let response = listings;
    let channelResponse = channels;
    const { model, logs } = await setup(t, (url, _req, json) => {
        if (url.pathname === '/epg/channelList') {
            json(channelResponse);
            return true;
        }
        if (url.pathname === '/epg/searchListing') {
            json(response);
            return true;
        }
    });
    const guide = model();
    const program = { id: 1, title: '番組', startdate: '20260102', starttime: '120000', duration: '010000' };
    const station = (gcn, ...programs) => ({ Listing: { '@gcn': gcn, program: programs } });
    response = [station(1201, program), station(1202, { ...program, id: 2 })];
    assert.equal(await guide.refresh(index, now), true);
    assert.deepEqual(logs, []);

    channelResponse = { ChannelList: { channel: [...channels.ChannelList.channel, {}] } };
    response = [station(1201, { ...program, id: 3 }, {})];
    assert.equal(await guide.refresh(index, now + 360 * 60000), true);
    assert.deepEqual((await guide.snapshot()).listings.map(p => [p.gcn, p.eid]).sort(), [
        ['1201', '3'],
        ['1202', '2'],
    ]);
    assert.deepEqual(logs, ['G-GUIDE skipped invalid elements: channels=1 listings=1 details=0 missingStations=1']);

    response = [station(1201, {}), station(1202, {})];
    assert.equal(await guide.refresh(index, now + 720 * 60000), false);
    assert.equal((await guide.snapshot()).updatedAt, now + 360 * 60000);
    assert.equal((await guide.status()).lastError, 'RefreshFailed');
});

test('番組詳細は短時間キャッシュし、期限後の取得失敗では前回の応答を返す', async t => {
    let fail = false;
    const { server, model, logs } = await setup(t, (url, _req, json) => {
        if (fail && url.pathname === '/epg/markupTalent') {
            json({}, 500);
            return true;
        }
    });
    t.mock.timers.enable({ apis: ['Date'], now });
    const guide = model();
    const program = { id: -1, source: 'gguide' };
    const count = () => server.requests.filter(r => r.url.startsWith('/epg/markupTalent')).length;

    const first = await guide.detail(program);
    assert.deepEqual(first.talents, detail.Detail.talents);
    t.mock.timers.setTime(now + 5 * 60000 - 1);
    assert.deepEqual(await guide.detail(program), first);
    assert.equal(count(), 1);
    t.mock.timers.setTime(now + 5 * 60000);
    assert.deepEqual(await guide.detail(program), first);
    assert.equal(count(), 2);

    fail = true;
    t.mock.timers.setTime(now + 10 * 60000);
    assert.deepEqual(await guide.detail(program), first);
    assert.deepEqual(logs, ['G-GUIDE detail failed: HTTP 500']);
    // キャッシュが無ければ外部識別子だけを返す。
    assert.deepEqual(await model().detail(program), { gcn: '1201', eid: '987654' });
});
