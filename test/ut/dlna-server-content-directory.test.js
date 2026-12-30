'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const DlnaContentDirectory = require('../../dist/model/dlna/server/DlnaContentDirectory').default;
const { DLNA_BROWSE_MAX_COUNT } = require('../../dist/model/dlna/server/DlnaContentDirectory');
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
    assert.match(result.result, new RegExp(`<res [^>]*>${BASE}/media/2</res>`));
    assert.match(result.result, new RegExp(`<upnp:albumArtURI>${BASE}/thumb/2</upnp:albumArtURI>`));
    assert.match(result.result, /<dc:title>番組 2 &amp; &lt;x&gt;<\/dc:title>/);
    assert.match(result.result, /<res protocolInfo="http-get:\*:video\/mpeg:\*" size="1002"/);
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
    assert.match(miyagi.result, /<upnp:class>object\.item\.videoItem<\/upnp:class>/);
    assert.doesNotMatch(miyagi.result, /videoBroadcast|duration=|size=/);
    assert.match(miyagi.result, /\/live\/\d+\.ts<\/res>/);
    assert.match(miyagi.result, /protocolInfo="http-get:\*:video\/mpeg:\*">http:\/\/192.168.1.10:8200\/live\/1001/);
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
    assert.match(page.result, /\/media\/4<\/res>/);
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
    assert.match(subset.result, /<res protocolInfo="http-get:\*:video\/mpeg:\*" size="1002">/);
    assert.match(subset.result, /<upnp:albumArtURI>http:\/\/192.168.1.10:8200\/thumb\/2<\/upnp:albumArtURI>/);
    assert.doesNotMatch(subset.result, /duration=|resolution=|<dc:date>|<upnp:channelName>/);
    const unknown = await request('res@unsupported');
    assert.doesNotMatch(unknown.result, /<res /);
    const full = await request('*');
    assert.match(full.result, /size="1002" duration="0:01:00" resolution="1920x1080"/);
});
