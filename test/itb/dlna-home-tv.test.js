'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const { Readable, PassThrough } = require('node:stream');
const http = require('node:http');
const folder = '../../dist/model/dlna/server/';
const Library = require(folder + 'DlnaLiveLibrary').default;
const Region = require('../../dist/model/channel/BroadcastRegion').default;
const Directory = require(folder + 'DlnaContentDirectory').default;
const Soap = require(folder + 'DlnaSoapController').default;
const { createDlnaHttpHandler } = require(folder + 'DlnaHttpHandler');
const Streamer = require(folder + 'DlnaMediaStreamer').default;
const Limiter = require(folder + 'DlnaStreamLimiter').default;
const { setTimeout: delay } = require('node:timers/promises');
const CD = 'urn:schemas-upnp-org:service:ContentDirectory:1';
const rows = [{ id: 1701, name: 'テスト仙台', channelType: 'GR', networkId: 32000, serviceId: 17 * 1024 + 1, type: 1 }];
const table = { findAll: async () => rows, findId: async id => rows.find(x => x.id === id) || null };
const config = { getConfig: () => ({ streamingPriority: 0, recPriority: 5, conflictPriority: 1 }) };

async function start(t, open, streamerOptions = {}) {
    const state = { starts: 0, retains: 0, releases: 0, options: [] };
    const provider = {
        id: 'mock',
        kind: 'mirakurun',
        capabilities: { live: true },
        getServiceStream: async opts => {
            state.starts++;
            state.options.push(opts);
            return open(opts);
        },
    };
    const router = {
        selectForStream: () => [provider],
        // A television selecting an unavailable channel must not affect the shared recording/web circuit.
        beginStreamAttempt() {
            throw new Error('do not change recorder circuit');
        },
        reportStreamSuccess() {
            throw new Error('do not change recorder circuit');
        },
        reportStreamFailure() {
            throw new Error('do not change recorder circuit');
        },
        retainUpstream: () => state.retains++,
        releaseUpstream: () => state.releases++,
    };
    const library = new Library({}, {}, config, table, new Region(), router);
    const slots = new Limiter(8);
    const streamer = new Streamer({ library, limiter: slots, ...streamerOptions });
    const server = http.createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const host = '127.0.0.1:' + server.address().port;
    server.on(
        'request',
        createDlnaHttpHandler({
            host,
            servedAddress: { address: '127.0.0.1', netmask: '255.0.0.0' },
            udn: 'uuid:01234567-89ab-cdef-0123-456789abcdef',
            friendlyName: 'EPGStation',
            streamer,
            soap: new Soap(new Directory(library), 1),
        }),
    );
    t.after(
        () =>
            new Promise(resolve => {
                server.close(resolve);
                server.closeAllConnections();
            }),
    );
    return { base: 'http://' + host, state, slots };
}
function browse(id, { filter = '*', sort = '', index = 0, count = 20, flag = 'BrowseDirectChildren' } = {}) {
    return {
        method: 'POST',
        headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: '"' + CD + '#Browse"' },
        body:
            '<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:Browse xmlns:u="' +
            CD +
            '"><ObjectID>' +
            id +
            '</ObjectID><BrowseFlag>' + flag + '</BrowseFlag>' +
            (filter === null ? '' : '<Filter>' + filter + '</Filter>') +
            '<StartingIndex>' + index + '</StartingIndex><RequestedCount>' + count +
            '</RequestedCount><SortCriteria>' + sort + '</SortCriteria></u:Browse></s:Body></s:Envelope>',
    };
}
const packet = () => {
    const b = Buffer.alloc(188, 0xff);
    b.set([0x47, 0x1f, 0xff, 0x10]);
    return b;
};

test('テレビの操作順: description → Browse 地上波/宮城/局 → HEAD → GET。実TSは元の映像・音声のまま', async t => {
    const ff = spawnSync('ffmpeg', [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=160x96:rate=10',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000',
        '-t',
        '1',
        '-c:v',
        'mpeg2video',
        '-c:a',
        'aac',
        '-f',
        'mpegts',
        'pipe:1',
    ]);
    assert.equal(ff.status, 0, String(ff.stderr || ff.error));
    const bytes = ff.stdout;
    // 実TSをそのまま返すことを確かめるため、SI の差し込み (既定は Panasonic 形式の SIT への書き換え) は止める
    const { base, state, slots } = await start(t, () => Readable.from([bytes.subarray(0, 137), bytes.subarray(137)]), { liveSi: false });
    const desc = await (await fetch(base + '/description.xml')).text();
    assert.match(desc, /MediaServer:1/);
    for (const [id, title] of [
        ['0', 'ライブ'],
        ['live', '地上波'],
        ['live-type-gr', '宮城'],
        ['live-region-miyagi', 'テスト仙台'],
    ]) {
        const r = await fetch(base + '/control/cd', browse(id));
        assert.equal(r.status, 200);
        const xml = await r.text();
        assert.ok(xml.includes(title), id);
        if (id === 'live-region-miyagi') {
            const didl = xml.replaceAll('&lt;', '<').replaceAll('&gt;', '>');
            // REGZA は 192 バイトのタイムスタンプ付き TS (.m2ts) と放送番組のクラスを要求する (DLNA.ORG_PN 付き)
            assert.ok(didl.includes(base + '/live/1701.m2ts'));
            assert.match(didl, /<upnp:class name="videoBroadcast">object\.item\.videoItem\.videoBroadcast<\/upnp:class>/);
            assert.match(didl, /DLNA\.ORG_PN=MPEG_TS_JP_T/);
            assert.doesNotMatch(didl, /duration=|size=/);
        }
    }
    assert.equal((await fetch(base + '/live/17', { method: 'GET' })).status, 404);
    assert.equal((await fetch(base + '/live/1701', { headers: { Range: 'bytes=3-' } })).status, 416);
    assert.equal((await fetch(base + '/live/1701', { method: 'HEAD' })).status, 200);
    assert.equal((await fetch(base + '/live/1701.ts', { method: 'HEAD' })).status, 200);
    assert.equal((await fetch(base + '/live/1701.m3u8', { method: 'HEAD' })).status, 404);
    assert.equal(state.starts, 0);
    const stream = await fetch(base + '/live/1701.ts', { headers: { Range: 'bytes=0-' } });
    assert.equal(stream.status, 200);
    assert.equal(stream.headers.get('accept-ranges'), 'none');
    const output = Buffer.from(await stream.arrayBuffer());
    assert.deepEqual(output, bytes);
    const probe = spawnSync(
        'ffprobe',
        ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,nb_read_frames', '-of', 'json', 'pipe:0'],
        { input: output },
    );
    assert.equal(probe.status, 0);
    const tracks = JSON.parse(probe.stdout).streams;
    assert.equal(Number(tracks.find(s => s.codec_name === 'mpeg2video').nb_read_frames), 10);
    assert.ok(Number(tracks.find(s => s.codec_name === 'aac').nb_read_frames) >= 40);
    assert.equal(state.options[0].decode, false);
    assert.equal(state.options[0].priority, 0);
    assert.equal(state.starts, 1);
    assert.equal(state.retains, state.releases);
    assert.equal(slots.getActiveCount(), 0);
});

test('同時選局は2件 (テレビは同じ URL を短い間隔で 2 回取りに来る)、切断で上流と枠を解放し次の選局を受ける', async t => {
    const open = () => {
        const stream = new PassThrough();
        stream.write(packet());
        return stream;
    };
    const { base, state, slots } = await start(t, open);
    const ac = new AbortController();
    const first = await fetch(base + '/live/1701', { signal: ac.signal });
    const reader = first.body.getReader();
    await reader.read();
    const ac1 = new AbortController();
    const second = await fetch(base + '/live/1701', { signal: ac1.signal });
    assert.equal(second.status, 200);
    await second.body.getReader().read();
    assert.equal((await fetch(base + '/live/1701')).status, 503);
    assert.equal(state.starts, 2);
    ac.abort();
    ac1.abort();
    for (let i = 0; i < 100 && state.retains !== state.releases; i++) await delay(5);
    assert.equal(slots.getActiveCount(), 0);
    assert.equal(state.retains, state.releases);
    const ac2 = new AbortController();
    const third = await fetch(base + '/live/1701', { signal: ac2.signal });
    assert.equal(third.status, 200);
    ac2.abort();
});
test('非TS・不完全なTS・スクランブル標識付き入力は初回の映像として返さない', async t => {
    const bad = packet();
    bad[3] = 0x90;
    const items = [Buffer.alloc(188), Buffer.from([0x47, 0]), bad];
    const { base, state, slots } = await start(t, () => Readable.from([items.shift()]));
    for (let i = 0; i < 3; i++) {
        // 選局に時間がかかるため、最初の映像を待たずにヘッダーを返す。不正な入力は映像として 1 バイトも返さず、接続を切る
        const r = await fetch(base + '/live/1701');
        const body = await r.arrayBuffer().catch(() => new ArrayBuffer(0));
        assert.equal(body.byteLength, 0);
    }
    for (let i = 0; i < 100 && slots.getActiveCount(); i++) await delay(5);
    assert.equal(state.retains, state.releases);
    assert.equal(slots.getActiveCount(), 0);
});

test('選局待ち中の切断: 枠を直ちに戻し、遅れて来た上流も破棄する', async t => {
    let pending;
    let woke;
    const opening = new Promise(r => {
        woke = r;
    });
    let sequence = 0;
    const { base, state, slots } = await start(t, () => {
        if (sequence++ === 0) {
            woke();
            return new Promise(r => {
                pending = r;
            });
        }
        return Readable.from([packet()]);
    });
    const controller = new AbortController();
    const first = fetch(base + '/live/1701', { signal: controller.signal }).catch(() => {});
    await opening;
    controller.abort();
    await first;
    for (let i = 0; i < 100 && slots.getActiveCount(); i++) await delay(5);
    assert.equal(slots.getActiveCount(), 0);
    assert.equal(state.retains, state.releases);
    assert.equal((await fetch(base + '/live/1701')).status, 503);
    assert.equal(state.starts, 1);
    const late = new PassThrough();
    pending(late);
    for (let i = 0; i < 100 && !late.destroyed; i++) await delay(5);
    assert.equal(late.destroyed, true);
    const again = await fetch(base + '/live/1701');
    assert.equal(again.status, 200);
    assert.equal((await again.arrayBuffer()).byteLength, 188);
});

test('標準のSOAP Browse: 仮想フォルダ・必須属性・任意Filter・未対応Sort・メタデータ引数', async t => {
    const { base, state } = await start(t, () => assert.fail('catalog browse must not tune'));
    const { XMLParser, XMLValidator } = require('fast-xml-parser');
    const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true });
    async function check(id, args) {
        const r = await fetch(base + '/control/cd', browse(id, args));
        const xml = await r.text();
        assert.equal(XMLValidator.validate(xml), true);
        const soap = parser.parse(xml).Envelope.Body;
        if (!r.ok) return { status: r.status, fault: soap.Fault.detail.UPnPError.errorCode };
        const result = soap.BrowseResponse;
        assert.equal(XMLValidator.validate(result.Result), true);
        assert.match(result.Result, /xmlns="urn:schemas-upnp-org:metadata-1-0\/DIDL-Lite\/"/);
        return { status: r.status, result, didl: parser.parse(result.Result)['DIDL-Lite'] };
    }

    const regions = await check('live-type-gr', { filter: '@childCount' });
    assert.equal(regions.result.NumberReturned, 1);
    assert.equal(regions.didl.container.class, 'object.container');
    assert.equal(regions.didl.container.title, '宮城');
    assert.equal(regions.didl.container['@_childCount'], '1');
    assert.equal(regions.didl.container.storageUsed, undefined);

    const id = 'live-region-miyagi';
    const filtered = await check(id, { filter: '' });
    assert.equal(filtered.result.NumberReturned, 1);
    assert.equal(filtered.result.TotalMatches, 1);
    assert.equal(filtered.didl.item['@_id'], 'live-item-1701');
    assert.equal(filtered.didl.item['@_parentID'], id);
    assert.equal(filtered.didl.item['@_restricted'], '1');
    assert.equal(filtered.didl.item.title, 'テスト仙台');
    assert.equal(filtered.didl.item.class['#text'], 'object.item.videoItem.videoBroadcast');
    assert.equal(filtered.didl.item.class['@_name'], 'videoBroadcast');
    assert.equal(filtered.didl.item.channelName, undefined);
    assert.equal(filtered.didl.item.res, undefined);

    for (const filter of ['res', 'res@protocolInfo', 'dc:title,res@protocolInfo']) {
        const r = await check(id, { filter });
        assert.match(r.didl.item.res['@_protocolInfo'], /^http-get:\*:video\/vnd\.dlna\.mpeg-tts:DLNA\.ORG_PN=MPEG_TS_JP_T;/);
        assert.equal(r.didl.item.res['#text'], base + '/live/1701.m2ts');
        assert.equal(r.didl.item.channelName, undefined);
        assert.equal(r.didl.item.res['@_duration'], undefined);
        assert.equal(r.didl.item.res['@_size'], undefined);
    }
    const full = await check(id, { filter: null });
    assert.equal(full.didl.item.res['#text'], base + '/live/1701.m2ts');
    assert.equal(full.didl.item.channelName, 'テスト仙台');
    const beyond = await check(id, { filter: '*', index: 1, count: 3 });
    assert.equal(beyond.result.NumberReturned, 0);
    assert.equal(beyond.result.TotalMatches, 1);
    // SortCriteria は 709 で拒否せず無視する (REGZA は dc:title の並べ替えを付けて Browse し、拒否すると一覧が空になる)
    const sorted = await check(id, { sort: '+dc:title' });
    assert.equal(sorted.status, 200);
    assert.equal(sorted.result.NumberReturned, 1);
    assert.deepEqual(await check(id, { flag: 'BrowseMetadata', index: 1 }), { status: 500, fault: 402 });
    assert.deepEqual(await check(id, { count: 4294967296 }), { status: 500, fault: 402 });
    assert.deepEqual(await check(id, { index: 4294967296 }), { status: 500, fault: 402 });
    const meta = await check(id, { filter: '', flag: 'BrowseMetadata' });
    assert.equal(meta.result.NumberReturned, 1);
    assert.equal(meta.result.TotalMatches, 1);
    assert.equal(meta.didl.container['@_childCount'], undefined);
    assert.equal(state.starts, 0);
});
