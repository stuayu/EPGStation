'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
    selectServedAddresses,
    pickLocationAddress,
    netmaskPrefixLength,
    isPrivateIpv4,
    isDlnaPeer,
} = require('../../dist/model/dlna/server/DlnaNetworkAddress');
const { escapeXmlText, escapeXmlAttribute, stripInvalidXmlChars } = require('../../dist/model/dlna/server/DlnaXml');
const { parseDlnaObjectId } = require('../../dist/model/dlna/server/DlnaObjectId');
const { formatDlnaDuration, formatDlnaDate, buildDidlItem } = require('../../dist/model/dlna/server/DlnaDidl');
const { parseDlnaSoapRequest, parseSoapActionHeader, decodeXmlEntities, DLNA_SOAP_BODY_LIMIT } = require('../../dist/model/dlna/server/DlnaSoapRequest');
const { parseSsdpSearch, clampMxSeconds, selectSsdpResponses, buildSsdpAnnouncements } = require('../../dist/model/dlna/server/DlnaSsdpMessage');
const DlnaSsdpRateLimiter = require('../../dist/model/dlna/server/DlnaSsdpRateLimiter').default;
const { resolveDlnaRoute } = require('../../dist/model/dlna/server/DlnaRoute');
const { parseDlnaUdnFile, loadOrCreateDlnaUdn } = require('../../dist/model/dlna/server/DlnaMediaServerIdentity');
const DlnaStreamLimiter = require('../../dist/model/dlna/server/DlnaStreamLimiter').default;
const { dlnaMimeTypeForPath } = require('../../dist/model/dlna/server/DlnaMediaType');

const iface = (address, netmask, extra = {}) => ({ address, netmask, family: 'IPv4', internal: false, ...extra });

test('LOCATION の IP は送信元と同じサブネットの自分のアドレスを最長一致で選び、無ければ null', () => {
    const served = [
        { address: '192.168.1.10', netmask: '255.255.255.0' },
        { address: '10.0.0.5', netmask: '255.0.0.0' },
        { address: '172.16.9.9', netmask: '255.255.0.0' },
    ];
    assert.equal(pickLocationAddress('192.168.1.77', served), '192.168.1.10');
    assert.equal(pickLocationAddress('10.200.3.4', served), '10.0.0.5');
    assert.equal(pickLocationAddress('172.16.200.1', served), '172.16.9.9');
    assert.equal(pickLocationAddress('192.168.2.1', served), null);
    assert.equal(pickLocationAddress('not-an-ip', served), null);
    // netmask が不明なアドレスは判定に使わない
    assert.equal(pickLocationAddress('192.168.1.5', [{ address: '192.168.1.10', netmask: null }]), null);
    // 最長一致: /16 より /24 を優先
    const nested = [
        { address: '10.1.0.1', netmask: '255.255.0.0' },
        { address: '10.1.2.1', netmask: '255.255.255.0' },
    ];
    assert.equal(pickLocationAddress('10.1.2.99', nested), '10.1.2.1');
    assert.equal(pickLocationAddress('10.1.9.99', nested), '10.1.0.1');
});

test('netmask の prefix 長は連続した 1 だけを受け付ける', () => {
    assert.equal(netmaskPrefixLength('255.255.255.0'), 24);
    assert.equal(netmaskPrefixLength('255.255.0.0'), 16);
    assert.equal(netmaskPrefixLength('0.0.0.0'), 0);
    assert.equal(netmaskPrefixLength('255.0.255.0'), null);
    assert.equal(netmaskPrefixLength('bogus'), null);
});

test('宅内 LAN を一意に選択できる場合だけ自動起動し、無効な指定を拒否する', () => {
    const lan = iface('192.168.1.10', '255.255.255.0', { name: 'en0' });
    const other = iface('10.0.0.2', '255.255.255.0', { name: 'en1' });
    const vpn = iface('172.16.1.2', '255.255.255.0', { name: 'utun2' });
    const wan = iface('203.0.113.5', '255.255.255.0', { name: 'en2' });
    const badMask = iface('192.168.0.1', '255.0.0.0', { name: 'en3' });
    const loopback = iface('127.0.0.1', '255.0.0.0', { name: 'lo0', internal: true });
    const interfaces = [lan, other, vpn, wan, badMask, loopback];
    assert.deepEqual(selectServedAddresses(interfaces, null), []);
    assert.deepEqual(selectServedAddresses(interfaces, lan.address), [{ address: lan.address, netmask: lan.netmask }]);
    assert.deepEqual(selectServedAddresses([lan, vpn, wan, badMask, loopback], null), [{ address: lan.address, netmask: lan.netmask }]);
    for (const address of ['203.0.113.5', '198.51.100.1', '172.16.1.2', '192.168.0.1', '0.0.0.0']) {
        assert.deepEqual(selectServedAddresses(interfaces, address), [], address);
    }
    assert.equal(isPrivateIpv4('172.32.0.1'), false);
    assert.equal(isPrivateIpv4('172.31.255.1'), true);
    assert.equal(selectServedAddresses([iface('192.168.1.2', '255.255.255.255', { name: 'en0' })], null).length, 0);
    assert.equal(selectServedAddresses([iface('192.168.1.2', '255.255.0.255', { name: 'en0' })], null).length, 0);
});

test('実 TCP peer と SSDP の送信元は同一の宅内サブネットの通常ホストに限定する', () => {
    const own = { address: '192.168.5.10', netmask: '255.255.255.0' };
    for (const peer of ['192.168.5.99', '::ffff:192.168.5.1']) assert.equal(isDlnaPeer(peer, own), true, peer);
    for (const peer of [undefined, '127.0.0.1', '192.168.6.1', '192.168.5.0', '192.168.5.255', '8.8.8.8', '100.64.0.1']) {
        assert.equal(isDlnaPeer(peer, own), false, peer);
        assert.equal(pickLocationAddress(peer ?? '', [own]), null);
    }
});

test('XML のエスケープは & < > " ' + "'" + ' と制御文字を扱う', () => {
    assert.equal(escapeXmlText('A & B <C> "D"'), 'A &amp; B &lt;C&gt; "D"');
    assert.equal(escapeXmlAttribute(`a"b'c<&`), 'a&quot;b&apos;c&lt;&amp;');
    assert.equal(stripInvalidXmlChars('x\u0001y\tz\n'), 'xy\tz\n');
    assert.equal(escapeXmlText('\u0000\u001f番組'), '番組');
});

test('ObjectID は書式だけを受け付け、不正な値は null', () => {
    assert.deepEqual(parseDlnaObjectId('0'), { kind: 'root' });
    assert.deepEqual(parseDlnaObjectId('series-12'), { kind: 'series-items', seriesId: 12 });
    assert.deepEqual(parseDlnaObjectId('channel-1000000001'), { kind: 'channel-items', channelId: 1000000001 });
    assert.deepEqual(parseDlnaObjectId('345'), { kind: 'item', videoFileId: 345 });
    for (const bad of ['', '01', '-1', '1.5', 'abc', 'series-', 'series-0', 'series-1x', '../x', '99999999999999999999', 'channel-']) {
        assert.equal(parseDlnaObjectId(bad), null, bad);
    }
});

test('duration と dc:date の書式', () => {
    assert.equal(formatDlnaDuration(0), '0:00:00');
    assert.equal(formatDlnaDuration(3661_500), '1:01:01');
    assert.equal(formatDlnaDuration(-5), '0:00:00');
    const date = new Date(2026, 10, 3, 23, 30);
    assert.equal(formatDlnaDate(date.getTime()), '2026-11-03');
});

test('DIDL の item はタイトルを必ずエスケープし、制御文字を含めない', () => {
    const xml = buildDidlItem({
        id: '5',
        parentId: 'all',
        title: '<番組> & "A" \u0007',
        startAt: 0,
        channelName: null,
        albumArtUri: null,
        resourceUrl: 'http://192.168.1.10:8200/media/5',
        mimeType: 'video/mpeg',
        size: 188,
        durationMs: 61000,
        width: 1920,
        height: 1080,
    });
    assert.match(xml, /<dc:title>&lt;番組&gt; &amp; "A" <\/dc:title>/);
    assert.doesNotMatch(xml, /\u0007/);
    assert.match(xml, /resolution="1920x1080"/);
    assert.match(xml, /duration="0:01:01"/);
    assert.match(xml, /protocolInfo="http-get:\*:video\/mpeg:\*"/);
    assert.doesNotMatch(xml, /DLNA\.ORG_PN/);
});

test('SOAP 本文はアクション・名前空間・引数を取り出し、DOCTYPE / ENTITY / 不正な実体参照を拒否する', () => {
    const body =
        '<?xml version="1.0"?>\n<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>' +
        '<u:Browse xmlns:u="urn:schemas-upnp-org:service:ContentDirectory:1">' +
        '<ObjectID>0</ObjectID><BrowseFlag>BrowseDirectChildren</BrowseFlag>' +
        '<Filter>*</Filter><StartingIndex>0</StartingIndex><RequestedCount>&lt;3&gt;</RequestedCount><SortCriteria></SortCriteria>' +
        '</u:Browse></s:Body></s:Envelope>';
    const ok = parseDlnaSoapRequest(body);
    assert.equal(ok.ok, true);
    assert.equal(ok.request.action, 'Browse');
    assert.equal(ok.request.namespace, 'urn:schemas-upnp-org:service:ContentDirectory:1');
    assert.equal(ok.request.args.ObjectID, '0');
    assert.equal(ok.request.args.RequestedCount, '<3>');

    const doctype = '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><s:Envelope/>';
    assert.deepEqual(parseDlnaSoapRequest(doctype), { ok: false, reason: 'forbidden-declaration' });
    assert.deepEqual(parseDlnaSoapRequest('<!doctype html><x/>'), { ok: false, reason: 'forbidden-declaration' });
    assert.deepEqual(parseDlnaSoapRequest('<s:Envelope><s:Body><u:Browse xmlns:u="x">&foo;</u:Browse></s:Body></s:Envelope>').reason, 'malformed');
    assert.deepEqual(parseDlnaSoapRequest('<s:Envelope><s:Body></s:Body></s:Envelope>'), { ok: false, reason: 'no-action' });
    assert.deepEqual(parseDlnaSoapRequest('<s:Envelope><s:Body><u:A xmlns:u="x"><b>1</c></u:A>'), { ok: false, reason: 'malformed' });
    assert.equal(DLNA_SOAP_BODY_LIMIT, 64 * 1024);
});

test('実体参照の展開と SOAPAction の解釈', () => {
    assert.equal(decodeXmlEntities('&amp;&lt;&gt;&quot;&apos;&#65;&#x42;'), `&<>"'AB`);
    assert.equal(decodeXmlEntities('a & b'), null);
    assert.equal(decodeXmlEntities('&#0;'), null);
    assert.deepEqual(parseSoapActionHeader('"urn:schemas-upnp-org:service:ContentDirectory:1#Browse"'), {
        namespace: 'urn:schemas-upnp-org:service:ContentDirectory:1',
        action: 'Browse',
    });
    assert.equal(parseSoapActionHeader('no-hash'), null);
    assert.equal(parseSoapActionHeader(undefined), null);
});

test('SSDP の M-SEARCH を解析し、MX は 1〜5 秒へ丸める', () => {
    const search = 'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 9\r\nST: ssdp:all\r\n\r\n';
    assert.deepEqual(parseSsdpSearch(search), { st: 'ssdp:all', mxSec: 5 });
    assert.equal(parseSsdpSearch(search.replace('M-SEARCH', 'NOTIFY')), null);
    assert.equal(parseSsdpSearch(search.replace('"ssdp:discover"', 'ssdp:other')), null);
    assert.equal(parseSsdpSearch(search.replace('ST: ssdp:all\r\n', '')), null);
    assert.equal(clampMxSeconds(undefined), 1);
    assert.equal(clampMxSeconds('0'), 1);
    assert.equal(clampMxSeconds('3'), 3);
    assert.equal(clampMxSeconds('abc'), 1);
});

test('ST の選択: ssdp:all は全種類、個別の ST は完全一致だけ', () => {
    const udn = 'uuid:11111111-2222-3333-4444-555555555555';
    const all = buildSsdpAnnouncements(udn);
    assert.equal(selectSsdpResponses('ssdp:all', all).length, 5);
    assert.deepEqual(selectSsdpResponses('upnp:rootdevice', all).map(item => item.usn), [`${udn}::upnp:rootdevice`]);
    assert.equal(selectSsdpResponses(udn, all)[0].usn, udn);
    assert.equal(selectSsdpResponses('urn:schemas-upnp-org:device:MediaServer:1', all).length, 1);
    assert.equal(selectSsdpResponses('urn:schemas-upnp-org:device:MediaRenderer:1', all).length, 0);
});

test('送信元ごとの応答は 1 秒あたり 10 件まで、窓が過ぎると戻る', () => {
    const limiter = new DlnaSsdpRateLimiter();
    let allowed = 0;
    for (let i = 0; i < 25; i++) if (limiter.tryAcquire('192.168.1.20', 1000)) allowed++;
    assert.equal(allowed, 10);
    assert.equal(limiter.tryAcquire('192.168.1.21', 1000), true);
    assert.equal(limiter.tryAcquire('192.168.1.20', 2000), true);
});

test('経路の解決は表どおり (未定義は null、ID は数字だけ)', () => {
    assert.deepEqual(resolveDlnaRoute('/description.xml'), { kind: 'description' });
    assert.deepEqual(resolveDlnaRoute('/control/cm'), { kind: 'control', service: 'cm' });
    assert.deepEqual(resolveDlnaRoute('/event/cd'), { kind: 'event' });
    assert.deepEqual(resolveDlnaRoute('/media/12'), { kind: 'media', videoFileId: 12, tts: false });
    assert.deepEqual(resolveDlnaRoute('/media/12.m2ts'), { kind: 'media', videoFileId: 12, tts: true });
    for (const extension of ['.ts', '.mp4', '.m4v']) {
        assert.deepEqual(resolveDlnaRoute(`/media/12${extension}`), { kind: 'media', videoFileId: 12, tts: false });
    }
    for (const bad of ['/media/12.', '/media/12.exe', '/media/12.ts.ts', '/media/.ts', '/media/012.ts']) {
        assert.equal(resolveDlnaRoute(bad), null, bad);
    }
    assert.deepEqual(resolveDlnaRoute('/thumb/3'), { kind: 'thumb', thumbnailId: 3 });
    for (const bad of ['/media/abc', '/media/0', '/media/1/2', '/thumb/', '/x.xml', '/cm.xml/', '/api/status']) {
        assert.equal(resolveDlnaRoute(bad), null, bad);
    }
});

test('UDN は保存ファイルに 1 回だけ作られ、壊れていれば作り直す', () => {
    assert.equal(parseDlnaUdnFile('{"udn":"uuid:11111111-2222-3333-4444-555555555555"}'), 'uuid:11111111-2222-3333-4444-555555555555');
    assert.equal(parseDlnaUdnFile('{"udn":"bogus"}'), null);
    assert.equal(parseDlnaUdnFile('not json'), null);

    const written = [];
    let stored = null;
    const io = {
        read: () => stored,
        write: (_file, text) => {
            written.push(text);
            stored = text;
        },
    };
    const file = path.join(os.tmpdir(), 'dlna-udn-test.json');
    const first = loadOrCreateDlnaUdn(file, io, () => 'uuid:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    const second = loadOrCreateDlnaUdn(file, io, () => 'uuid:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    assert.equal(first, second);
    assert.equal(written.length, 1);

    stored = '{broken';
    const repaired = loadOrCreateDlnaUdn(file, io, () => 'uuid:cccccccc-cccc-4ccc-8ccc-cccccccccccc');
    assert.equal(repaired, 'uuid:cccccccc-cccc-4ccc-8ccc-cccccccccccc');
    assert.equal(written.length, 2);
});

test('UDN の既定の保存先は実ファイルで読み書きできる (一時ディレクトリで確認)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlna-udn-'));
    try {
        const { defaultDlnaIdentityIo } = require('../../dist/model/dlna/server/DlnaMediaServerIdentity');
        const file = path.join(dir, 'nested', 'dlnaMediaServer.json');
        const first = loadOrCreateDlnaUdn(file, defaultDlnaIdentityIo);
        assert.match(first, /^uuid:[0-9a-f-]{36}$/);
        assert.equal(loadOrCreateDlnaUdn(file, defaultDlnaIdentityIo), first);
        assert.equal(fs.existsSync(`${file}.tmp`), false);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('同時配信は上限で断られ、解放は 1 回分だけ効く', () => {
    const limiter = new DlnaStreamLimiter(2);
    const a = limiter.tryAcquire();
    const b = limiter.tryAcquire();
    assert.equal(limiter.tryAcquire(), null);
    a();
    a();
    assert.equal(limiter.getActiveCount(), 1);
    assert.notEqual(limiter.tryAcquire(), null);
    b();
});

test('録画の MIME type は MP4 だけ video/mp4、それ以外は video/mpeg', () => {
    assert.equal(dlnaMimeTypeForPath('/rec/a.mp4'), 'video/mp4');
    assert.equal(dlnaMimeTypeForPath('/rec/a.M4V'), 'video/mp4');
    assert.equal(dlnaMimeTypeForPath('/rec/a.ts'), 'video/mpeg');
});

test('ライブは .ts (188 バイト) と .m2ts (タイムスタンプ付き 192 バイト) を区別し、拡張子なしの旧 URI は .ts と同じ', () => {
    const { resolveDlnaRoute } = require('../../dist/model/dlna/server/DlnaRoute');
    assert.deepEqual(resolveDlnaRoute('/live/12.ts'), { kind: 'live', channelId: 12, tts: false });
    assert.deepEqual(resolveDlnaRoute('/live/12'), { kind: 'live', channelId: 12, tts: false });
    assert.deepEqual(resolveDlnaRoute('/live/12.m2ts'), { kind: 'live', channelId: 12, tts: true });
    assert.equal(resolveDlnaRoute('/live/12.mp4'), null);
    assert.equal(resolveDlnaRoute('/live/012.m2ts'), null);
});

test('機器記述の互換宣言 (compatDeclarations) は既定で出さず、有効にすると配信 (サーバー) の宣言だけを足す', () => {
    const { buildDeviceDescription } = require('../../dist/model/dlna/server/DlnaDescriptionXml');
    const base = { udn: 'uuid:test', friendlyName: 'EPGStation' };
    const off = buildDeviceDescription(base);
    assert.doesNotMatch(off, /X_DLNADOC|X_JLABS/);
    const on = buildDeviceDescription({ ...base, compatDeclarations: true });
    assert.match(on, /xmlns:jlabs="urn:schemas-jlabs-or-jp:device-1-0"/);
    assert.match(on, /<dlna:X_DLNADOC>DMS-1\.50<\/dlna:X_DLNADOC>/);
    assert.match(on, /<jlabs:X_JLABSDOC>SERVER-1\.0<\/jlabs:X_JLABSDOC><jlabs:X_JLABSCAP>serve-1\.0<\/jlabs:X_JLABSCAP>/);
    // 録画・取り込み・Move は提供しないので宣言しない
    assert.doesNotMatch(on, /REC-1|upload|dtcp-move|MOVE/i);
    // UDN の後、serviceList の前に置く (UPnP の機器記述の順序を保つ)
    assert.ok(on.indexOf('<UDN>') < on.indexOf('X_DLNADOC') && on.indexOf('X_JLABSCAP') < on.indexOf('<serviceList>'));
});
