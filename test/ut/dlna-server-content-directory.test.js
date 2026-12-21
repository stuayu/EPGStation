'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const DlnaContentDirectory = require('../../dist/model/dlna/server/DlnaContentDirectory').default;
const { DLNA_BROWSE_MAX_COUNT, terrestrialChannelNr } = require('../../dist/model/dlna/server/DlnaContentDirectory');
const DlnaSoapController = require('../../dist/model/dlna/server/DlnaSoapController').default;
const DlnaLibrary = require('../../dist/model/dlna/server/DlnaLibrary').default;

const BASE = 'http://192.168.1.10:8200';
const CD = 'urn:schemas-upnp-org:service:ContentDirectory:1';
const CM = 'urn:schemas-upnp-org:service:ConnectionManager:1';

/** 録画 n 件・シリーズと局を持つ偽のライブラリ (startAt は id に比例させて降順を確かめる) */
const makeLibrary = (count, options = {}) => {
    const items = [];
    for (let id = 1; id <= count; id++) {
        items.push({
            videoFileId: id,
            name: `番組 ${id} & <x>`,
            startAt: 1_000_000 + id * 60_000,
            durationMs: 60_000,
            channelName: 'テレビ',
            size: 1000 + id,
            width: 1920,
            height: 1080,
            filePath: `/rec/${id}.ts`,
            thumbnailId: id % 2 === 0 ? id : null,
            seriesId: id % 3 === 0 ? 7 : null,
            channelId: id % 2 === 0 ? 1001 : 1002,
        });
    }
    const series = options.series ?? [{ seriesId: 7, title: 'シリーズ七', count: items.filter(i => i.seriesId === 7).length }];
    const channels = options.channels ?? [
        { channelId: 1001, name: '局A', count: items.filter(i => i.channelId === 1001).length },
        { channelId: 1002, name: null, count: items.filter(i => i.channelId === 1002).length },
    ];
    const newestFirst = [...items].sort((a, b) => b.startAt - a.startAt);
    const matches = filter =>
        newestFirst.filter(
            item =>
                (filter.seriesId === undefined || item.seriesId === filter.seriesId) &&
                (filter.channelId === undefined || item.channelId === filter.channelId),
        );
    const calls = { itemPages: 0 };
    const library = {
        calls,
        async findItemPage(filter, offset, limit) {
            calls.itemPages++;
            return matches(filter).slice(offset, offset + limit);
        },
        async countItems(filter) {
            return matches(filter).length;
        },
        async findItem(id) {
            return items.find(item => item.videoFileId === id) ?? null;
        },
        async findSeriesFolderPage(offset, limit) {
            return series.slice(offset, offset + limit);
        },
        async countSeriesFolders() {
            return series.length;
        },
        async findSeriesTitle(id) {
            return series.find(item => item.seriesId === id)?.title ?? null;
        },
        async findChannelFolderPage(offset, limit) {
            return channels.slice(offset, offset + limit);
        },
        async countChannelFolders() {
            return channels.length;
        },
        async findChannelName(id) {
            const found = channels.find(item => item.channelId === id);
            return found === undefined ? undefined : found.name;
        },
        async findThumbnail() {
            return null;
        },
    };
    return library;
};

const browse = (cd, objectId, flag = 'BrowseDirectChildren', start = 0, count = 0) =>
    cd.browse({ objectId, browseFlag: flag, startingIndex: start, requestedCount: count, baseUrl: BASE });

const countTag = (xml, tag) => (xml.match(new RegExp(`<${tag}[ >]`, 'g')) ?? []).length;

test('ルート直下はライブ・録画の2件、従来IDは録画下に維持', async () => {
    const cd = new DlnaContentDirectory(makeLibrary(3));
    const root = await browse(cd, '0');
    assert.equal(root.numberReturned, 2);
    assert.equal(root.totalMatches, 2);
    assert.match(root.result, /<container id="live"[^>]*childCount="0"/);
    assert.match(root.result, /<container id="recorded"[^>]*childCount="4"/);
    const recorded = await browse(cd, 'recorded');
    assert.equal(recorded.numberReturned, 4);
    assert.match(recorded.result, /<container id="all"[^>]*childCount="3"/);
    assert.match(recorded.result, /<container id="series" parentID="recorded"/);
    assert.match(recorded.result, /<container id="channel" parentID="recorded"/);
    assert.match(recorded.result, /<container id="recorded-regions" parentID="recorded"/);
});

test('all は startAt 降順で、ページング (StartingIndex / RequestedCount) で続きを取れる', async () => {
    const library = makeLibrary(5);
    const cd = new DlnaContentDirectory(library);
    const first = await browse(cd, 'all', 'BrowseDirectChildren', 0, 2);
    assert.equal(first.numberReturned, 2);
    assert.equal(first.totalMatches, 5);
    assert.ok(first.result.indexOf('id="5"') < first.result.indexOf('id="4"'));
    const second = await browse(cd, 'all', 'BrowseDirectChildren', 2, 2);
    assert.match(second.result, /id="3"/);
    assert.doesNotMatch(second.result, /id="5"/);
    const last = await browse(cd, 'all', 'BrowseDirectChildren', 4, 10);
    assert.equal(last.numberReturned, 1);
    const beyond = await browse(cd, 'all', 'BrowseDirectChildren', 50, 10);
    assert.equal(beyond.numberReturned, 0);
    assert.equal(beyond.totalMatches, 5);
});

test('RequestedCount 0 と 200 超えは 200 件に丸め、録画は 1 ページ分だけ読む', async () => {
    const library = makeLibrary(250);
    const cd = new DlnaContentDirectory(library);
    const zero = await browse(cd, 'all', 'BrowseDirectChildren', 0, 0);
    assert.equal(zero.numberReturned, DLNA_BROWSE_MAX_COUNT);
    assert.equal(zero.totalMatches, 250);
    const huge = await browse(cd, 'all', 'BrowseDirectChildren', 0, 100000);
    assert.equal(huge.numberReturned, 200);
    assert.equal(library.calls.itemPages, 2);
});

test('録画の res は Host 由来の URL を使い、サムネイルがあれば albumArtURI を付け、タイトルはエスケープする', async () => {
    const cd = new DlnaContentDirectory(makeLibrary(2));
    const result = await browse(cd, 'all', 'BrowseDirectChildren', 0, 2);
    assert.match(result.result, new RegExp(`<res [^>]*>${BASE}/media/2\\.m2ts</res>`));
    assert.match(result.result, new RegExp(`<upnp:albumArtURI>${BASE}/thumb/2</upnp:albumArtURI>`));
    assert.match(result.result, /<dc:title>番組 2 &amp; &lt;x&gt;<\/dc:title>/);
    assert.match(result.result, /<res protocolInfo="http-get:\*:video\/vnd\.dlna\.mpeg-tts:DLNA\.ORG_PN=MPEG_TS_JP_T;[^"]*" size="960"/);
});

test('シリーズ別・局別は件数付きのフォルダを返し、中の録画だけを並べる', async () => {
    const library = makeLibrary(6);
    const cd = new DlnaContentDirectory(library);
    const seriesRoot = await browse(cd, 'series');
    assert.match(seriesRoot.result, /<container id="series-7" parentID="series" restricted="1" childCount="2"><dc:title>シリーズ七<\/dc:title>/);
    const seriesItems = await browse(cd, 'series-7');
    assert.equal(seriesItems.totalMatches, 2);
    assert.equal(countTag(seriesItems.result, 'item'), 2);
    assert.match(seriesItems.result, /parentID="series-7"/);

    const channelRoot = await browse(cd, 'channel');
    assert.match(channelRoot.result, /<dc:title>局A<\/dc:title>/);
    // 名前の無い局は局 ID で表す
    assert.match(channelRoot.result, /<dc:title>局 1002<\/dc:title>/);
    const channelItems = await browse(cd, 'channel-1001');
    assert.equal(channelItems.totalMatches, 3);
});

test('BrowseMetadata は 1 件だけを返し、存在しない ID・不正な ID は 701', async () => {
    const cd = new DlnaContentDirectory(makeLibrary(2));
    const meta = await browse(cd, '1', 'BrowseMetadata');
    assert.equal(meta.numberReturned, 1);
    assert.match(meta.result, /<item id="1"/);
    const container = await browse(cd, 'series-7', 'BrowseMetadata');
    assert.match(container.result, /<container id="series-7"/);

    for (const id of ['999', 'series-999', 'channel-999', 'abc', '01', 'series-x']) {
        await assert.rejects(browse(cd, id), err => err.errorCode === 701, id);
        await assert.rejects(browse(cd, id, 'BrowseMetadata'), err => err.errorCode === 701, id);
    }
});

test('不正な BrowseFlag は 402、録画の子は空の一覧', async () => {
    const cd = new DlnaContentDirectory(makeLibrary(2));
    await assert.rejects(browse(cd, '0', 'Search'), err => err.errorCode === 402);
    const children = await browse(cd, '1', 'BrowseDirectChildren');
    assert.equal(children.numberReturned, 0);
});

test('SOAP: 読み取りの応答は SOAP で包まれ、書き込み系のアクションは 401 の fault', async () => {
    const controller = new DlnaSoapController(new DlnaContentDirectory(makeLibrary(1)), 42);
    const envelope = (action, args = '', ns = CD) =>
        `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>` +
        `<u:${action} xmlns:u="${ns}">${args}</u:${action}></s:Body></s:Envelope>`;
    const call = (service, action, body, header) =>
        controller.handle({
            service,
            soapActionHeader: header ?? `"${service === 'cd' ? CD : CM}#${action}"`,
            contentType: 'text/xml; charset="utf-8"',
            body,
            baseUrl: BASE,
        });

    const update = await call('cd', 'GetSystemUpdateID', envelope('GetSystemUpdateID'));
    assert.equal(update.status, 200);
    assert.match(update.body, /<Id>42<\/Id>/);

    const browsed = await call(
        'cd',
        'Browse',
        envelope('Browse', '<ObjectID>0</ObjectID><BrowseFlag>BrowseDirectChildren</BrowseFlag><Filter>*</Filter><StartingIndex>0</StartingIndex><RequestedCount>0</RequestedCount><SortCriteria></SortCriteria>'),
    );
    assert.equal(browsed.status, 200);
    assert.match(browsed.body, /<u:BrowseResponse xmlns:u="urn:schemas-upnp-org:service:ContentDirectory:1">/);
    assert.match(browsed.body, /<NumberReturned>2<\/NumberReturned>/);
    assert.match(browsed.body, /&lt;DIDL-Lite/);

    // 並べ替え指定 (REGZA 等が付ける) はエラーにせず無視して通常どおり返す
    const sorted = await call(
        'cd',
        'Browse',
        envelope('Browse', '<ObjectID>0</ObjectID><BrowseFlag>BrowseDirectChildren</BrowseFlag><Filter>dc:title,res</Filter><StartingIndex>0</StartingIndex><RequestedCount>0</RequestedCount><SortCriteria>+dc:title</SortCriteria>'),
    );
    assert.equal(sorted.status, 200);
    assert.match(sorted.body, /<NumberReturned>2<\/NumberReturned>/);
    assert.doesNotMatch(sorted.body, /<errorCode>709<\/errorCode>/);

    const write = await call('cd', 'CreateObject', envelope('CreateObject', '<ContainerID>0</ContainerID>'));
    assert.equal(write.status, 500);
    assert.match(write.body, /<errorCode>401<\/errorCode>/);

    const missing = await call('cd', 'Browse', envelope('Browse', '<ObjectID>0</ObjectID>'));
    assert.match(missing.body, /<errorCode>402<\/errorCode>/);

    const noSuch = await call(
        'cd',
        'Browse',
        envelope('Browse', '<ObjectID>999</ObjectID><BrowseFlag>BrowseMetadata</BrowseFlag><StartingIndex>0</StartingIndex><RequestedCount>0</RequestedCount>'),
    );
    assert.match(noSuch.body, /<errorCode>701<\/errorCode>/);
});

test('SOAP: 形式の不備は 400、DOCTYPE は拒否、CM の接続 ID 違いは 706', async () => {
    const controller = new DlnaSoapController(new DlnaContentDirectory(makeLibrary(1)), 1);
    const goodBody = `<s:Envelope xmlns:s="x"><s:Body><u:GetProtocolInfo xmlns:u="${CM}"></u:GetProtocolInfo></s:Body></s:Envelope>`;
    const base = { service: 'cm', soapActionHeader: `"${CM}#GetProtocolInfo"`, contentType: 'text/xml', body: goodBody, baseUrl: BASE };

    assert.equal((await controller.handle(base)).status, 200);
    assert.equal((await controller.handle({ ...base, contentType: 'application/json' })).status, 400);
    assert.equal((await controller.handle({ ...base, soapActionHeader: undefined })).status, 400);
    assert.equal((await controller.handle({ ...base, body: '<!DOCTYPE s [<!ENTITY e "x">]>' + goodBody })).status, 400);
    assert.equal((await controller.handle({ ...base, body: '<s:Envelope><s:Body><u:X xmlns:u="x"' })).status, 400);
    // SOAPAction と本文のアクションが食い違う、サービスが違う → 401
    assert.match((await controller.handle({ ...base, soapActionHeader: `"${CM}#GetCurrentConnectionIDs"` })).body, /<errorCode>401<\/errorCode>/);
    assert.match((await controller.handle({ ...base, soapActionHeader: `"${CD}#GetProtocolInfo"` })).body, /<errorCode>401<\/errorCode>/);

    const info = await controller.handle({
        service: 'cm',
        soapActionHeader: `"${CM}#GetCurrentConnectionInfo"`,
        contentType: 'text/xml',
        body: `<s:Envelope xmlns:s="x"><s:Body><u:GetCurrentConnectionInfo xmlns:u="${CM}"><ConnectionID>5</ConnectionID></u:GetCurrentConnectionInfo></s:Body></s:Envelope>`,
        baseUrl: BASE,
    });
    assert.match(info.body, /<errorCode>706<\/errorCode>/);
});

test('DlnaLibrary の一覧は DB の件数と揃え、再生は実ファイルがあるものだけ許す', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlna-library-'));
    try {
        fs.writeFileSync(path.join(dir, 'exists.ts'), 'x');
        const rows = [
            { videoFileId: 1, parentDirectoryName: 'recorded', filePath: 'exists.ts', size: 1, videoCodec: null, width: null, height: null, recordedId: 1, name: 'a', startAt: 1, durationMs: 1, channelId: 1, channelName: null, thumbnailId: null },
            { videoFileId: 2, parentDirectoryName: 'recorded', filePath: 'gone.ts', size: 1, videoCodec: null, width: null, height: null, recordedId: 2, name: 'b', startAt: 2, durationMs: 1, channelId: 1, channelName: null, thumbnailId: null },
            { videoFileId: 3, parentDirectoryName: 'unknown-dir', filePath: 'x.ts', size: 1, videoCodec: null, width: null, height: null, recordedId: 3, name: 'c', startAt: 3, durationMs: 1, channelId: 1, channelName: null, thumbnailId: null },
        ];
        const recordedDB = {
            findDlnaVideoFilePage: async () => rows,
            findDlnaVideoFile: async id => rows.find(row => row.videoFileId === id) ?? null,
            countDlnaVideoFiles: async () => rows.length,
        };
        const videoUtil = { getParentDirPath: name => (name === 'recorded' ? dir : null) };
        const config = { getConfig: () => ({ recorded: [{ name: 'recorded', path: dir }], thumbnailStorageRoot: '', thumbnail: path.join(dir, 'thumb') }) };
        const library = new DlnaLibrary(recordedDB, videoUtil, config);

        const page = await library.findItemPage({}, 0, 10);
        assert.deepEqual(page.map(item => item.videoFileId), [1, 2, 3]);
        assert.equal(page.length, await library.countItems({}));
        assert.equal(page[0].filePath, path.join(dir, 'exists.ts'));
        assert.equal(await library.findItem(2), null);
        assert.equal(await library.findItem(3), null);
        assert.equal(await library.findItem(99), null);
        assert.equal(await library.countItems({}), 3);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('ライブは放送波・地上波地域・放送局の順。番組表地域を使用し、不明地上波は地域未設定', async () => {
    const library = makeLibrary(6);
    library.findLiveChannels = async () => [
        { id: 1001, name: '宮城 A & B', type: 'GR', region: '宮城' },
        { id: 1002, name: '福島 B', type: 'NW12', region: '福島' },
        { id: 1003, name: 'BS A', type: 'BS4K', region: '全国' },
        { id: 1004, name: 'CS A', type: 'CS4K', region: '全国' },
        { id: 1005, name: '不明局', type: 'GR', region: 'その他 (CATV 等)' },
        { id: 1001, name: '宮城 A & B', type: 'GR', region: '宮城' },
    ];
    const cd = new DlnaContentDirectory(library);
    const live = await browse(cd, 'live');
    assert.equal(live.totalMatches, 3);
    assert.match(live.result, /id="live-type-gr"[^>]*childCount="3"/);
    assert.match(live.result, /id="live-type-bs"[^>]*childCount="1"/);
    assert.match(live.result, /id="live-type-cs"[^>]*childCount="1"/);
    const regions = await browse(cd, 'live-type-gr');
    assert.equal(regions.totalMatches, 3);
    assert.ok(regions.result.indexOf('live-region-miyagi') < regions.result.indexOf('live-region-fukushima'));
    assert.match(regions.result, /地域未設定/);
    const miyagi = await browse(cd, 'live-region-miyagi');
    assert.equal(miyagi.totalMatches, 1);
    assert.match(miyagi.result, /id="live-item-1001" parentID="live-region-miyagi"/);
    assert.match(miyagi.result, /宮城 A &amp; B/);
    // Panasonic / REGZA のレコーダーに合わせた放送番組の形 (videoBroadcast、ARIB の種別)。長さ・サイズは持たない
    assert.match(miyagi.result, /<upnp:class name="videoBroadcast">object\.item\.videoItem\.videoBroadcast<\/upnp:class>/);
    assert.match(miyagi.result, /<arib:objectType>ARIB_TB<\/arib:objectType>/);
    // チャンネル ID 1001 = ネットワーク ID 0 + サービス ID 1001 (16 進で 3e9)。REGZA は局を識別するために要求する
    assert.match(miyagi.result, /<regza:network_id>0<\/regza:network_id><regza:service_id>3e9<\/regza:service_id>/);
    assert.doesNotMatch(miyagi.result, /duration=|size=/);
    assert.match(miyagi.result, /\/live\/\d+\.m2ts<\/res>/);
    assert.match(miyagi.result, /protocolInfo="http-get:\*:video\/vnd\.dlna\.mpeg-tts:DLNA\.ORG_PN=MPEG_TS_JP_T;[^"]*">http:\/\/192.168.1.10:8200\/live\/1001/);
    assert.doesNotMatch(miyagi.result, /duration=|size=/);
    assert.match((await browse(cd, 'live-item-1001', 'BrowseMetadata')).result, /parentID="live-region-miyagi"/);
    assert.equal((await browse(cd, 'live-item-1001')).numberReturned, 0);
    assert.match((await browse(cd, 'live-type-bs')).result, /id="live-item-1003" parentID="live-type-bs"/);
    for (const id of ['live-type-sky', 'live-item-999', 'live-item-01', 'live-region-no_such', 'live-region-bs', 'live-type-../gr']) {
        await assert.rejects(browse(cd, id), err => err.errorCode === 701, id);
    }
});

test('録画の地域別は局のIDで照合し、局の録画だけ既存ページングを使う', async () => {
    const library = makeLibrary(6);
    library.findLiveChannels = async () => [
        { id: 1001, name: '局A', type: 'NW12', region: '宮城' },
    ];
    const cd = new DlnaContentDirectory(library);
    const regionList = await browse(cd, 'recorded-regions');
    assert.equal(regionList.totalMatches, 2);
    assert.match(regionList.result, /id="recorded-region-miyagi"[^>]*childCount="1"/);
    assert.match(regionList.result, /id="recorded-region-unknown"[^>]*childCount="1"/);
    const region = await browse(cd, 'recorded-region-miyagi');
    assert.equal(region.numberReturned, 1);
    assert.match(region.result, /id="recorded-region-channel-miyagi-1001"[^>]*childCount="3"/);
    const page = await browse(cd, 'recorded-region-channel-miyagi-1001', 'BrowseDirectChildren', 1, 1);
    assert.equal(page.totalMatches, 3);
    assert.equal(page.numberReturned, 1);
    assert.match(page.result, /id="recorded-region-item-miyagi-1001-4" parentID="recorded-region-channel-miyagi-1001" restricted="1" refID="4"/);
    assert.match(page.result, /\/media\/4\.m2ts<\/res>/);
    assert.match((await browse(cd, 'recorded-region-item-miyagi-1001-4', 'BrowseMetadata')).result, /parentID="recorded-region-channel-miyagi-1001"/);
    assert.equal((await browse(cd, 'recorded-region-item-miyagi-1001-4')).numberReturned, 0);
    await assert.rejects(browse(cd, 'recorded-region-item-miyagi-1001-3', 'BrowseMetadata'), err => err.errorCode === 701);
    assert.equal(library.calls.itemPages, 1);
    assert.match((await browse(cd, 'recorded-region-channel-miyagi-1001', 'BrowseMetadata')).result, /parentID="recorded-region-miyagi"/);
    await assert.rejects(browse(cd, 'recorded-region-channel-unknown-1001'), err => err.errorCode === 701);
});

test('地域別局一覧が200局を超えても DB の件数とページングが一致する', async () => {
    const channels = Array.from({ length: 251 }, (_, i) => ({ channelId: i + 10001, name: `局 ${i + 1}`, count: 1 }));
    const library = makeLibrary(0, { channels });
    const original = library.findChannelFolderPage;
    const pages = [];
    library.findChannelFolderPage = (...args) => {
        pages.push(args);
        return original(...args);
    };
    const cd = new DlnaContentDirectory(library);
    const second = await browse(cd, 'recorded-region-unknown', 'BrowseDirectChildren', 200, 200);
    assert.deepEqual(pages, [[0, 200], [200, 200]]);
    assert.equal(second.totalMatches, 251);
    assert.equal(second.numberReturned, 51);
    assert.match(second.result, /id="recorded-region-channel-unknown-10201"/);
    assert.doesNotMatch(second.result, /id="recorded-region-channel-unknown-10001"/);
    assert.equal(library.calls.itemPages, 0);
});

test('録画もFilterを反映。res@sizeはURLとprotocolInfo、他の任意属性を選んだときだけ返す', async () => {
    const cd = new DlnaContentDirectory(makeLibrary(2));
    const request = filter => cd.browse({
        objectId: 'all', browseFlag: 'BrowseDirectChildren', startingIndex: 0, requestedCount: 1, baseUrl: BASE, filter,
    });
    const title = await request('dc:title');
    assert.match(title.result, /<item id="2" parentID="all" restricted="1">/);
    assert.match(title.result, /<dc:title>/);
    assert.match(title.result, /<upnp:class>object.item.videoItem<\/upnp:class>/);
    assert.doesNotMatch(title.result, /<res |<dc:date>|<upnp:channelName>|<upnp:albumArtURI>/);
    const subset = await request('res@size,upnp:albumArtURI');
    assert.match(subset.result, /<res protocolInfo="http-get:\*:video\/vnd\.dlna\.mpeg-tts:DLNA\.ORG_PN=MPEG_TS_JP_T;[^"]*" size="960">/);
    assert.match(subset.result, /<upnp:albumArtURI>http:\/\/192.168.1.10:8200\/thumb\/2<\/upnp:albumArtURI>/);
    assert.doesNotMatch(subset.result, /duration=|resolution=|<dc:date>|<upnp:channelName>/);
    const unknown = await request('res@unsupported');
    assert.doesNotMatch(unknown.result, /<res /);
    const full = await request('*');
    assert.match(full.result, /size="960" duration="0:01:00" resolution="1920x1080"/);
});

const DTCP_LIVE_INFO = 'http-get:*:application/x-dtcp1;DTCP1HOST=192.168.1.10;DTCP1PORT=8300;CONTENTFORMAT="video/vnd.dlna.mpeg-tts":DLNA.ORG_PN=DTCP_MPEG_TS_JP_T;DLNA.ORG_CI=1;DLNA.ORG_FLAGS=85110000000000000000000000000000';
const DTCP_REC_INFO = 'http-get:*:application/x-dtcp1;DTCP1HOST=192.168.1.10;DTCP1PORT=8300;CONTENTFORMAT="video/vnd.dlna.mpeg-tts":DLNA.ORG_PN=DTCP_MPEG_TS_JP_T;DLNA.ORG_OP=01;DLNA.ORG_CI=1;DLNA.ORG_FLAGS=01710000000000000000000000000000';
const DTCP_INFO = 'http-get:*:application/x-dtcp1;DTCP1HOST=192.168.1.10;DTCP1PORT=8300;CONTENTFORMAT=video/mpeg:*';
const makeDtcp = (ready = true) => {
    const tracked = new Map();
    let flushed = 0;
    return {
        tracked,
        get flushed() {
            return flushed;
        },
        getProtocolInfo: () => (ready ? DTCP_INFO : null),
        getLiveProtocolInfo: () => (ready ? DTCP_LIVE_INFO : null),
        getRecordedProtocolInfo: () => (ready ? DTCP_REC_INFO : null),
        trackMedia: (id, url) => tracked.set(id, url),
        contentUrl: id => `http://192.168.1.10:8301/dtcp/${id}`,
        track: (id, filePath) => tracked.set(id, filePath),
        trackLive: (id, url) => tracked.set(id, url),
        flush: async () => {
            flushed += 1;
        },
    };
};

test('DTCP-IP 準備済みなら TS の録画は PN 付きの暗号化 res を先頭に出し、通常 res は既定で隠す (size は暗号化 res に載せない)', async () => {
    const dtcp = makeDtcp();
    const cd = new DlnaContentDirectory(makeLibrary(2), dtcp);
    const page = await browse(cd, 'all', 'BrowseDirectChildren', 0, 2);
    const result = page.result;
    assert.match(result, /<res protocolInfo="http-get:\*:application\/x-dtcp1;DTCP1HOST=192\.168\.1\.10;DTCP1PORT=8300;CONTENTFORMAT=&quot;video\/vnd\.dlna\.mpeg-tts&quot;:DLNA\.ORG_PN=DTCP_MPEG_TS_JP_T;[^"]*"[^>]*>http:\/\/192\.168\.1\.10:8301\/dtcp\/\d+<\/res>/);
    assert.doesNotMatch(result, /\/media\//);
    assert.doesNotMatch(result.match(/<res protocolInfo="http-get:\*:application\/x-dtcp1[^>]*>/)[0], /size=/);
    assert.equal(dtcp.tracked.size, 2);
    assert.match([...dtcp.tracked.values()][0], /\/media\/\d+\.m2ts$/);
    assert.equal(dtcp.flushed, 1);
});

test('showUnencrypted なら TS の録画の通常 res も、保護付きの後ろに出す', async () => {
    const cd = new DlnaContentDirectory(makeLibrary(2), makeDtcp(), false, true);
    const result = (await browse(cd, 'all', 'BrowseDirectChildren', 0, 2)).result;
    assert.ok(result.indexOf('x-dtcp1') < result.indexOf('/media/'));
    assert.match(result, /\/media\/\d+\.m2ts<\/res>/);
});

test('MP4 の録画は従来どおり (通常 res、.mp4、サイズは実サイズ、PN なし)', async () => {
    const library = makeLibrary(1);
    const base = await library.findItem(1);
    const mp4 = { ...base, filePath: '/rec/1.mp4', size: 5000 };
    const cd = new DlnaContentDirectory({ ...library, findItem: async () => mp4 });
    const result = (await browse(cd, '1', 'BrowseMetadata')).result;
    assert.match(result, /<res protocolInfo="http-get:\*:video\/mp4:\*" size="5000"[^>]*>[^<]*\/media\/1\.mp4<\/res>/);
    assert.doesNotMatch(result, /DLNA\.ORG_PN/);
});

test('DTCP-IP が未準備なら通常の res だけで、登録もしない', async () => {
    const dtcp = makeDtcp(false);
    const cd = new DlnaContentDirectory(makeLibrary(2), dtcp);
    const page = await browse(cd, 'all', 'BrowseDirectChildren', 0, 2);
    assert.doesNotMatch(page.result, /x-dtcp1/);
    assert.equal(dtcp.tracked.size, 0);
});

test('GetProtocolInfo の Source に DTCP-IP の protocolInfo を足す (準備済みのときだけ)', async () => {
    const protocolInfo = async dtcp => {
        const controller = new DlnaSoapController(new DlnaContentDirectory(makeLibrary(1)), 1, dtcp);
        const response = await controller.handle({
            service: 'cm',
            soapActionHeader: `"${CM}#GetProtocolInfo"`,
            contentType: 'text/xml; charset="utf-8"',
            body:
                `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>` +
                `<u:GetProtocolInfo xmlns:u="${CM}"></u:GetProtocolInfo></s:Body></s:Envelope>`,
            baseUrl: BASE,
        });
        return response.body;
    };
    assert.match(await protocolInfo(makeDtcp()), /<Source>http-get:\*:video\/mpeg:\*,http-get:\*:video\/mp4:\*,[^<]*http-get:\*:application\/x-dtcp1;DTCP1HOST=192\.168\.1\.10/);
    assert.doesNotMatch(await protocolInfo(makeDtcp(false)), /x-dtcp1/);
    assert.doesNotMatch(await protocolInfo(undefined), /x-dtcp1/);
});

test('ライブは PN 付きの TTS (.m2ts) の通常 res と、DTCP-IP 準備済みなら TTS の暗号化 res (livet-) を出す', async () => {
    const dtcp = makeDtcp();
    const library = { ...makeLibrary(0), findLiveChannels: async () => [{ id: 3248017408, name: 'テスト局', type: 'GR', channelId: 1, remoteControlKeyId: 1, regionId: 'miyagi' }] };
    const page = await browse(new DlnaContentDirectory(library, dtcp), 'live-item-3248017408', 'BrowseMetadata');
    assert.ok(page.result.includes('/dtcp/livet-3248017408</res>'));
    // DTCP-IP が使えるときは、既定で暗号化なしの res を出さない。showUnencrypted で両方出す
    assert.doesNotMatch(page.result, /\/live\/3248017408\.m2ts/);
    const both = await browse(new DlnaContentDirectory(library, makeDtcp(), false, true), 'live-item-3248017408', 'BrowseMetadata');
    assert.ok(both.result.indexOf('/dtcp/livet-3248017408') < both.result.indexOf('/live/3248017408.m2ts'));
    // 未準備なら暗号化 res は出さず、通常の res だけ
    const plain = await browse(new DlnaContentDirectory(library, makeDtcp(false)), 'live-item-3248017408', 'BrowseMetadata');
    assert.doesNotMatch(plain.result, /x-dtcp1/);
    assert.match(plain.result, /DLNA\.ORG_PN=MPEG_TS_JP_T/);
});

test('地上波の仮想チャンネル番号は「リモコン番号 + 枝番 (1 から)」を 10 倍した値 (REGZA は「地デジ0XY」と表示する)', () => {
    // NHK 総合1・仙台 (リモコン 3、サービス ID 17408 の下位 3 bit = 0) → 031
    assert.equal(terrestrialChannelNr({ id: 3248017408, remoteControlKeyId: 3 }), 310);
    // 総合2 (サービス ID 17409) → 032、TBC テレビ1 (リモコン 1、17424 = 下位 3 bit 0) → 011、TBC テレビ2 → 012
    assert.equal(terrestrialChannelNr({ id: 3248017409, remoteControlKeyId: 3 }), 320);
    assert.equal(terrestrialChannelNr({ id: 3248217424, remoteControlKeyId: 1 }), 110);
    assert.equal(terrestrialChannelNr({ id: 3248217425, remoteControlKeyId: 1 }), 120);
    // リモコン番号が無い・0 以下は付けない
    assert.equal(terrestrialChannelNr({ id: 3248017408, remoteControlKeyId: null }), undefined);
    assert.equal(terrestrialChannelNr({ id: 3248017408 }), undefined);
    assert.equal(terrestrialChannelNr({ id: 3248017408, remoteControlKeyId: 0 }), undefined);
});

test('録画の item に番組情報 (説明・ジャンル・日時・放送の種別とサービス ID) を Panasonic のレコーダーに合わせて付ける', async () => {
    const library = makeLibrary(1);
    const base = await library.findItem(1);
    const item = { ...base, channelId: 400101, description: '概要', extended: '詳細', genre1: 7 };
    const cd = new DlnaContentDirectory({ ...library, findItem: async () => item });
    const result = (await browse(cd, '1', 'BrowseMetadata')).result;
    assert.match(result, /<dc:description>概要\n詳細<\/dc:description>/);
    assert.match(result, /<dc:date>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}<\/dc:date>/);
    assert.match(result, /<upnp:genre>アニメ／特撮<\/upnp:genre>/);
    assert.match(result, /<arib:objectType>ARIB_BS<\/arib:objectType>/);
    assert.match(result, /<regza:network_id>4<\/regza:network_id><regza:service_id>65<\/regza:service_id>/);
    assert.match(result, /<upnp:writeStatus>NOT_WRITABLE<\/upnp:writeStatus>/);
});

test('番組情報が無い録画は、説明・ジャンルを出さない', async () => {
    const result = (await browse(new DlnaContentDirectory(makeLibrary(1)), '1', 'BrowseMetadata')).result;
    assert.doesNotMatch(result, /<dc:description>|<upnp:genre>/);
});
