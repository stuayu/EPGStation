'use strict';
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dns = require('node:dns/promises');
const DlnaPlaybackProxy = require('../../dist/model/dlna/playback/DlnaPlaybackProxy').default;

// 接続は検証済みアドレスを記録してからローカルスタブへ振り向ける。
async function withServers(handler, run, lookup = async () => [{ address: '10.0.0.1', family: 4 }]) {
    const origin = http.createServer(handler);
    await new Promise(resolve => origin.listen(0, '127.0.0.1', resolve));
    const originalRequest = http.request;
    const originalLookup = dns.lookup;
    const destinations = [];
    dns.lookup = lookup;
    http.request = function (options, ...args) {
        if (options.hostname === '10.0.0.1') {
            destinations.push(options.hostname);
            options = { ...options, hostname: '127.0.0.1', port: origin.address().port };
        }
        return originalRequest.call(this, options, ...args);
    };
    const proxy = new DlnaPlaybackProxy();
    const gateway = http.createServer(
        (req, res) =>
            void proxy.stream(req, res, 'http://recorder.test/file?secret=private', 'http://recorder.test/device'),
    );
    await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve));
    const request = (method = 'GET', headers = {}) =>
        new Promise((resolve, reject) => {
            const req = originalRequest(
                { hostname: '127.0.0.1', port: gateway.address().port, method, headers },
                res => {
                    const chunks = [];
                    res.on('data', chunk => chunks.push(chunk));
                    res.on('end', () =>
                        resolve({
                            status: res.statusCode,
                            headers: res.headers,
                            body: Buffer.concat(chunks).toString(),
                        }),
                    );
                },
            );
            req.on('error', reject);
            req.end();
        });
    try {
        await run({ request, destinations, gateway, originalRequest, proxy });
    } finally {
        http.request = originalRequest;
        dns.lookup = originalLookup;
        gateway.closeAllConnections();
        origin.closeAllConnections();
        await Promise.all([
            new Promise(resolve => gateway.close(resolve)),
            new Promise(resolve => origin.close(resolve)),
        ]);
    }
}

test('Range と HEAD のみを転送し 206 と 416 の必要なヘッダーだけ返す', async () => {
    await withServers(
        (req, res) => {
            assert.equal(req.headers.cookie, undefined);
            assert.equal(req.headers.range, 'bytes=1-2');
            res.writeHead(req.method === 'HEAD' ? 416 : 206, {
                'content-type': 'video/mp2t',
                'content-length': req.method === 'HEAD' ? '0' : '2',
                'content-range': req.method === 'HEAD' ? 'bytes */3' : 'bytes 1-2/3',
                'accept-ranges': 'bytes',
                'set-cookie': 'secret=x',
            });
            res.end(req.method === 'HEAD' ? '' : 'bc');
        },
        async ({ request, destinations }) => {
            const get = await request('GET', { range: 'bytes=1-2', cookie: 'secret=x' });
            assert.equal(get.status, 206);
            assert.equal(get.body, 'bc');
            assert.equal(get.headers['set-cookie'], undefined);
            assert.equal(get.headers['cache-control'], 'no-store');
            assert.equal(get.headers['x-content-type-options'], 'nosniff');
            const head = await request('HEAD', { range: 'bytes=1-2' });
            assert.equal(head.status, 416);
            assert.equal(head.headers['content-range'], 'bytes */3');
            assert.deepEqual(destinations, ['10.0.0.1', '10.0.0.1']);
        },
    );
});

test('不正な DNS 混在は接続前に拒否し URL を返さない', async () => {
    await withServers(
        () => assert.fail('接続してはいけない'),
        async ({ request, destinations }) => {
            const result = await request();
            assert.equal(result.status, 502);
            assert.equal(result.body.includes('secret'), false);
            assert.deepEqual(destinations, []);
        },
        async () => [
            { address: '10.0.0.1', family: 4 },
            { address: '8.8.8.8', family: 4 },
        ],
    );
});

test('リダイレクト、圧縮と不正な MIME は 502', async () => {
    for (const [status, headers] of [
        [302, { location: 'http://example.com/' }],
        [200, { 'content-type': 'video/mp2t', 'content-encoding': 'gzip' }],
        [200, { 'content-type': 'text/html' }],
    ]) {
        await withServers(
            (req, res) => {
                res.writeHead(status, headers);
                res.end();
            },
            async ({ request }) => assert.equal((await request()).status, 502),
        );
    }
});

test('機器の host と異なる接続先を拒否する', async () => {
    let count = 0;
    await withServers(
        () => assert.fail('接続してはいけない'),
        async ({ request }) => assert.equal((await request()).status, 502),
        async () => [{ address: ++count === 1 ? '10.0.0.1' : '10.0.0.2', family: 4 }],
    );
});

test('切断は上流を閉じ、同時接続は 4 本まで', async () => {
    let closed;
    const closeObserved = new Promise(resolve => {
        closed = resolve;
    });
    await withServers(
        (req, res) => {
            res.writeHead(200, { 'content-type': 'video/mp2t' });
            res.write('data');
            res.on('close', closed);
        },
        async ({ gateway, originalRequest, request }) => {
            const clients = await Promise.all(
                Array.from(
                    { length: 4 },
                    () =>
                        new Promise(resolve => {
                            const client = originalRequest(
                                { hostname: '127.0.0.1', port: gateway.address().port },
                                res => {
                                    res.once('data', () => resolve({ client, res }));
                                },
                            );
                            client.end();
                        }),
                ),
            );
            assert.equal((await request()).status, 503);
            clients[0].res.destroy();
            await closeObserved;
            clients.forEach(({ client }) => client.destroy());
        },
    );
});

test('検査後の DNS 再解決を行わず検査済み IP に接続する', async () => {
    let calls = 0;
    await withServers(
        (req, res) => {
            res.writeHead(200, { 'content-type': 'video/mp2t' });
            res.end('ok');
        },
        async ({ request, destinations }) => {
            const result = await request();
            assert.equal(result.status, 200);
            assert.equal(result.body, 'ok');
            assert.equal(calls, 2);
            assert.deepEqual(destinations, ['10.0.0.1']);
        },
        async () => [{ address: ++calls <= 2 ? '10.0.0.1' : '8.8.8.8', family: 4 }],
    );
});

test('データが途絶すると上流を閉じる', { timeout: 40000 }, async () => {
    let close;
    const closed = new Promise(resolve => {
        close = resolve;
    });
    await withServers(
        (req, res) => {
            res.writeHead(200, { 'content-type': 'video/mp2t' });
            res.write('x');
            res.on('close', close);
        },
        async ({ gateway, originalRequest }) => {
            const client = originalRequest({ hostname: '127.0.0.1', port: gateway.address().port }, res =>
                res.resume(),
            );
            client.on('error', () => {});
            client.end();
            await closed;
        },
    );
});

test('GET の 416 は Content-Length と本文を一緒に返す', async () => {
    await withServers(
        (req, res) => {
            res.writeHead(416, {
                'content-type': 'application/octet-stream',
                'content-length': '3',
                'content-range': 'bytes */3',
            });
            res.end('bad');
        },
        async ({ request }) => {
            const result = await request('GET', { range: 'bytes=100-' });
            assert.equal(result.status, 416);
            assert.equal(result.headers['content-range'], 'bytes */3');
            assert.equal(result.body, 'bad');
        },
    );
});

test('視聴側の一時停止では切らず、再開後に全量を読める', async () => {
    const size = 32 * 1024 * 1024;
    const chunk = Buffer.alloc(1024 * 1024, 7);
    await withServers(
        (req, res) => {
            res.writeHead(200, { 'content-type': 'video/mp2t', 'content-length': size });
            let sent = 0;
            const write = () => {
                while (sent < size) {
                    sent += chunk.length;
                    if (res.write(chunk) === false) return void res.once('drain', write);
                }
                res.end();
            };
            write();
        },
        async ({ gateway, originalRequest, proxy }) => {
            proxy.idleTimeoutMs = 200;
            const received = await new Promise((resolve, reject) => {
                originalRequest({ hostname: '127.0.0.1', port: gateway.address().port }, res => {
                    let total = 0;
                    let paused = false;
                    res.on('data', data => {
                        total += data.length;
                        if (paused === false) {
                            paused = true;
                            res.pause();
                            setTimeout(() => res.resume(), 1500);
                        }
                    });
                    res.on('end', () => resolve(total));
                    res.on('error', reject);
                })
                    .on('error', reject)
                    .end();
            });
            assert.equal(received, size);
        },
    );
});
