'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const dns = require('node:dns/promises');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const DlnaPlaybackProxy = require('../../dist/model/dlna/playback/DlnaPlaybackProxy').default;

/** 接続前の検査だけを見るため、ソケットを開く関数は呼ばれたら失敗させる。 */
async function withPatched(lookup, run) {
    const originalLookup = dns.lookup;
    const originalRequest = http.request;
    const connected = [];
    dns.lookup = lookup;
    http.request = (...args) => {
        connected.push(args);
        throw new Error('接続してはいけない');
    };
    try {
        return await run(connected);
    } finally {
        dns.lookup = originalLookup;
        http.request = originalRequest;
    }
}

function fakeReq(method = 'GET') {
    const req = new EventEmitter();
    req.method = method;
    req.headers = {};
    req.aborted = false;
    return req;
}

function fakeRes() {
    const res = new EventEmitter();
    res.headers = {};
    res.statusCode = 200;
    res.headersSent = false;
    res.destroyed = false;
    res.setHeader = (name, value) => {
        res.headers[name] = value;
    };
    res.end = () => {
        res.ended = true;
    };
    res.destroy = () => {
        res.destroyed = true;
    };
    return res;
}

// 名前解決を通すためホスト名にする (IP 直指定は lookup を通らない)
const LOCATION = 'http://device.test/device.xml';
const RESOURCE = 'http://recorder.test/file.mpg?token=secret-value';
const allow = address => async () => [{ address, family: address.includes(':') ? 6 : 4 }];

async function expectRejected(resourceUrl, lookup, location = LOCATION) {
    return withPatched(lookup, async connected => {
        const res = fakeRes();
        await new DlnaPlaybackProxy().stream(fakeReq(), res, resourceUrl, location);
        assert.equal(res.statusCode, 502, resourceUrl);
        assert.equal(res.destroyed, false);
        assert.equal(JSON.stringify(res.headers).includes('secret-value'), false);
        assert.deepEqual(connected, [], '接続してはいけない');
    });
}

test('許可と不許可の DNS 結果が混ざるなら接続せず 502 を返す (機器側は正常、録画 URL 側だけ混在)', async () => {
    await expectRejected(RESOURCE, async host =>
        host === 'recorder.test'
            ? [
                  { address: '10.0.0.1', family: 4 },
                  { address: '8.8.8.8', family: 4 },
              ]
            : [{ address: '10.0.0.1', family: 4 }],
    );
});

test('メタデータ IP・ループバック・公開 IP は接続せず 502 を返す', async () => {
    for (const host of ['169.254.169.254', '127.0.0.1', '[::1]', '[::ffff:127.0.0.1]', '8.8.8.8']) {
        await expectRejected(`http://${host}/file.mpg`, allow('127.0.0.1'), 'http://10.0.0.1/device.xml');
    }
});

test('機器の location と IP が一致しない接続先は接続せず 502 を返す', async () => {
    // 録画 URL のホストは 10.0.0.2、機器の location のホストは 10.0.0.1 へ解決される
    const lookup = async host => [{ address: host === 'recorder.test' ? '10.0.0.2' : '10.0.0.1', family: 4 }];
    await expectRejected('http://recorder.test/file.mpg', lookup, 'http://device.test/device.xml');
    // IP 直指定でも location と異なれば拒否する
    await expectRejected('http://10.0.0.2/file.mpg', allow('10.0.0.1'), 'http://10.0.0.1/device.xml');
});

test('http 以外・資格情報付き・空の host は接続せず 502 を返す', async () => {
    await expectRejected('https://10.0.0.1/file.mpg', allow('10.0.0.1'));
    await expectRejected('http://user:pass@10.0.0.1/file.mpg', allow('10.0.0.1'));
    await expectRejected('not a url', allow('10.0.0.1'));
});

test('DNS の解決結果が空なら接続せず 502 を返す', async () => {
    await expectRejected(RESOURCE, async () => []);
});

test('同時に 4 本を超える中継は 503 を返し、接続しない', async () => {
    await withPatched(allow('10.0.0.1'), async connected => {
        const proxy = new DlnaPlaybackProxy();
        proxy.active = 4;
        const res = fakeRes();
        await proxy.stream(fakeReq(), res, RESOURCE, LOCATION);
        assert.equal(res.statusCode, 503);
        assert.equal(res.ended, true);
        assert.deepEqual(connected, []);
        assert.equal(res.headers['Cache-Control'], 'no-store');
        assert.equal(res.headers['X-Content-Type-Options'], 'nosniff');
    });
});
