'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const dns = require('node:dns/promises');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { PassThrough, Readable, Writable } = require('node:stream');
const test = require('node:test');
const DlnaPlaybackProxy = require('../../dist/model/dlna/playback/DlnaPlaybackProxy').default;

/**
 * 上流への接続 (http.request) を偽物に差し替え、中継の応答処理だけを検査する。
 * ソケットは開かない。接続先の固定は options.hostname / options.family で確認する。
 */
const LOCATION = 'http://device.test/device.xml';
const RESOURCE = 'http://recorder.test/file.mpg?token=secret-value';

function makeRes(onWrite) {
    const chunks = [];
    const res = new Writable({
        write(chunk, _encoding, callback) {
            chunks.push(Buffer.from(chunk));
            if (onWrite) onWrite(res);
            callback();
        },
    });
    res.headers = {};
    res.statusCode = 200;
    res.setHeader = (name, value) => {
        res.headers[name.toLowerCase()] = String(value);
    };
    res.bodyText = () => Buffer.concat(chunks).toString();
    res.chunkCount = () => chunks.length;
    return res;
}

function makeReq(method, range) {
    const req = new EventEmitter();
    req.method = method;
    req.headers = range === undefined ? {} : { range };
    req.aborted = false;
    return req;
}

/** 上流の 1 回分の応答。scenario の内容で接続・応答・エラーを再現する */
function fakeUpstream(scenario, options, upstreams) {
    const upstream = new EventEmitter();
    upstream.options = options;
    upstream.destroyed = false;
    let incoming;
    upstream.destroy = err => {
        if (upstream.destroyed) return;
        upstream.destroyed = true;
        if (incoming) incoming.destroy();
        process.nextTick(() => {
            if (err) upstream.emit('error', err);
            upstream.emit('close');
        });
    };
    upstream.end = () => {
        process.nextTick(() => {
            const socket = new EventEmitter();
            upstream.emit('socket', socket);
            process.nextTick(() => socket.emit('connect'));
            if (scenario.error) {
                process.nextTick(() => {
                    upstream.emit('error', new Error('ECONNRESET'));
                    upstream.emit('close');
                });
                return;
            }
            incoming = scenario.hang ? new PassThrough() : Readable.from(scenario.body ?? []);
            incoming.statusCode = scenario.status ?? 200;
            incoming.headers = scenario.headers ?? {};
            incoming.once('close', () => upstream.emit('close'));
            upstreams.push({ upstream, incoming: () => incoming });
            upstream.emit('response', incoming);
            if (scenario.hang) incoming.write('x');
        });
    };
    return upstream;
}

async function forward(scenario, { method = 'GET', range, onWrite } = {}) {
    const originalLookup = dns.lookup;
    const originalRequest = http.request;
    const upstreams = [];
    const requests = [];
    dns.lookup = async () => [{ address: '10.0.0.1', family: 4 }];
    http.request = options => {
        requests.push(options);
        return fakeUpstream(scenario, options, upstreams);
    };
    try {
        const res = makeRes(onWrite);
        await new DlnaPlaybackProxy().stream(makeReq(method, range), res, RESOURCE, LOCATION);
        return { res, requests, upstreams };
    } finally {
        dns.lookup = originalLookup;
        http.request = originalRequest;
    }
}

test('GET の Range を上流へ渡し、206 と必要なヘッダーだけ返す (接続先は検査済み IP)', async () => {
    const { res, requests } = await forward(
        {
            status: 206,
            headers: {
                'content-type': 'video/mp2t',
                'content-length': '2',
                'content-range': 'bytes 1-2/3',
                'accept-ranges': 'bytes',
                'set-cookie': 'session=leak',
            },
            body: ['bc'],
        },
        { range: 'bytes=1-2' },
    );
    assert.equal(requests.length, 1);
    assert.equal(requests[0].hostname, '10.0.0.1');
    assert.equal(requests[0].family, 4);
    assert.equal(requests[0].path, '/file.mpg?token=secret-value');
    assert.equal(requests[0].method, 'GET');
    assert.equal(requests[0].headers.range, 'bytes=1-2');
    assert.equal(requests[0].headers.cookie, undefined);
    assert.equal(res.statusCode, 206);
    assert.equal(res.bodyText(), 'bc');
    assert.equal(res.headers['content-range'], 'bytes 1-2/3');
    assert.equal(res.headers['accept-ranges'], 'bytes');
    assert.equal(res.headers['set-cookie'], undefined);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
});

test('HEAD は本文を取らず、上流の HEAD と同じヘッダーを返す', async () => {
    const { res, requests } = await forward(
        { status: 200, headers: { 'content-type': 'video/mp2t', 'content-length': '3' }, body: [] },
        { method: 'HEAD' },
    );
    assert.equal(requests[0].method, 'HEAD');
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-length'], '3');
    assert.equal(res.bodyText(), '');
});

test('416 は Content-Type が無くても通し、Content-Range を返す', async () => {
    const { res } = await forward(
        { status: 416, headers: { 'content-range': 'bytes */3' }, body: [] },
        { range: 'bytes=100-' },
    );
    assert.equal(res.statusCode, 416);
    assert.equal(res.headers['content-range'], 'bytes */3');
});

test('200 / 206 / 416 以外の状態、圧縮、許可されない MIME は 502 で上流を閉じる', async () => {
    const cases = [
        { status: 500, headers: { 'content-type': 'video/mp2t' } },
        { status: 302, headers: { location: 'http://example.com/', 'content-type': 'video/mp2t' } },
        { status: 200, headers: { 'content-type': 'video/mp2t', 'content-encoding': 'gzip' } },
        { status: 200, headers: { 'content-type': 'text/html' } },
        { status: 200, headers: {} },
    ];
    for (const scenario of cases) {
        const { res, upstreams } = await forward({ ...scenario, body: ['x'] });
        assert.equal(res.statusCode, 502, JSON.stringify(scenario));
        assert.equal(res.bodyText(), '', 'body must not leak');
        assert.equal(upstreams.length, 1);
        assert.equal(upstreams[0].incoming().destroyed, true, '不正な応答は本文ごと閉じる');
    }
});

test('上流がエラーで終わったら 502 を返す', async () => {
    const { res } = await forward({ error: true });
    assert.equal(res.statusCode, 502);
});

test('クライアント切断で上流の応答と接続を閉じる', async () => {
    const { res, upstreams } = await forward(
        { status: 200, headers: { 'content-type': 'video/mp2t' }, hang: true },
        {
            onWrite: client => {
                client.destroy();
            },
        },
    );
    assert.equal(res.destroyed, true);
    assert.equal(upstreams[0].upstream.destroyed, true, '上流を閉じる');
    assert.equal(upstreams[0].incoming().destroyed, true, '上流の応答も閉じる');
});
