'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const DlnaContentDirectory = require('../../dist/model/dlna/server/DlnaContentDirectory').default;
const DlnaSoapController = require('../../dist/model/dlna/server/DlnaSoapController').default;
const DlnaMediaStreamer = require('../../dist/model/dlna/server/DlnaMediaStreamer').default;
const DlnaStreamLimiter = require('../../dist/model/dlna/server/DlnaStreamLimiter').default;
const { createDlnaHttpHandler } = require('../../dist/model/dlna/server/DlnaHttpHandler');
const DlnaMediaServer = require('../../dist/model/dlna/server/DlnaMediaServer').default;
const DlnaMediaServerManageModel = require('../../dist/model/dlna/server/DlnaMediaServerManageModel').default;

const UDN = 'uuid:11111111-2222-3333-4444-555555555555';
const CD = 'urn:schemas-upnp-org:service:ContentDirectory:1';

/** 1 本の録画 (id=1, 1000 byte) とサムネイル (id=2) を返す偽のライブラリ */
const makeLibrary = (mediaPath, thumbPath) => ({
    async findItem(id) {
        return id === 1
            ? {
                  videoFileId: 1,
                  name: '番組',
                  startAt: 0,
                  durationMs: 1000,
                  channelName: null,
                  size: 1000,
                  width: null,
                  height: null,
                  filePath: mediaPath,
                  thumbnailId: 2,
              }
            : null;
    },
    async findThumbnail(id) {
        return id === 2 ? { filePath: thumbPath, contentType: 'image/jpeg' } : null;
    },
    async findItemPage() {
        const item = await this.findItem(1);
        return [item];
    },
    async countItems() {
        return 1;
    },
    async findSeriesFolderPage() {
        return [];
    },
    async countSeriesFolders() {
        return 0;
    },
    async findSeriesTitle() {
        return null;
    },
    async findChannelFolderPage() {
        return [];
    },
    async countChannelFolders() {
        return 0;
    },
    async findChannelName() {
        return undefined;
    },
});

/** 実ファイルを流す代わりに、読み出しの状況を記録する偽のファイルシステム */
const recordingFileSystem = () => {
    const streams = [];
    return {
        streams,
        async stat(filePath) {
            return { size: 1000, isFile: () => true, filePath };
        },
        createReadStream(filePath, range) {
            const size = range ? range.end - range.start + 1 : 1000;
            const stream = new Readable({
                read() {
                    this.push(Buffer.alloc(Math.min(256, size)));
                    this.push(null);
                },
            });
            stream.destroyed_by_test = false;
            const destroy = stream.destroy.bind(stream);
            stream.destroy = err => {
                stream.destroyed_by_test = true;
                return destroy(err);
            };
            streams.push(stream);
            return stream;
        },
    };
};

/** ステータスだけ取って接続を切る (本文が終わらない応答向け) */
const statusOnly = (port, pathname) =>
    new Promise(resolve => {
        const req = http.request(
            { host: '127.0.0.1', port, path: pathname, agent: false, headers: { host: `127.0.0.1:${port}` } },
            res => {
                resolve(res.statusCode);
                req.destroy();
            },
        );
        req.on('error', () => resolve(-1));
        req.end();
    });

/** 指定の host で待ち受ける最小のサーバ (createDlnaHttpHandler の結果を載せる) */
const startServer = async (handlerOptions) => {
    const server = http.createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const soap = new DlnaSoapController(new DlnaContentDirectory(handlerOptions.library), 1);
    server.on(
        'request',
        createDlnaHttpHandler({
            host: `127.0.0.1:${port}`,
            servedAddress: { address: '127.0.0.1', netmask: '255.0.0.0' },
            udn: UDN,
            friendlyName: 'EPG <テスト>',
            soap,
            streamer: handlerOptions.streamer,
        }),
    );
    return { server, port, close: () => new Promise(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
};

/** 生の HTTP 要求。Host など任意のヘッダーを付けられる */
const request = (port, { method = 'GET', pathname = '/', headers = {}, body = null } = {}) =>
    new Promise((resolve, reject) => {
        const req = http.request(
            { host: '127.0.0.1', port, method, path: pathname, agent: false, headers: { host: `127.0.0.1:${port}`, ...headers } },
            res => {
                const chunks = [];
                res.on('data', chunk => chunks.push(chunk));
                res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
                res.on('error', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
            },
        );
        req.on('error', reject);
        if (body !== null) req.write(body);
        req.end();
    });

const soapBody = (action, args = '') =>
    `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>` +
    `<u:${action} xmlns:u="${CD}">${args}</u:${action}></s:Body></s:Envelope>`;

const withTempMedia = (fn) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlna-http-'));
    const mediaPath = path.join(dir, 'rec.ts');
    const thumbPath = path.join(dir, 'thumb.jpg');
    fs.writeFileSync(mediaPath, Buffer.alloc(1000, 0x47));
    fs.writeFileSync(thumbPath, Buffer.from([0xff, 0xd8, 0xff]));
    return Promise.resolve(fn({ mediaPath, thumbPath })).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
};

test('Host が待受の IP:port と違う要求は 403 (CORS ヘッダーは出さない)', async () => {
    const streamer = new DlnaMediaStreamer({ library: makeLibrary('/x', '/y'), limiter: new DlnaStreamLimiter(8) });
    const srv = await startServer({ library: makeLibrary('/x', '/y'), streamer });
    try {
        const bad = await request(srv.port, { pathname: '/description.xml', headers: { host: 'evil.example:80' } });
        assert.equal(bad.status, 403);
        assert.equal(bad.headers['access-control-allow-origin'], undefined);
        const good = await request(srv.port, { pathname: '/description.xml' });
        assert.equal(good.status, 200);
        assert.equal(good.headers['access-control-allow-origin'], undefined);
    } finally {
        await srv.close();
    }
});

test('description.xml は UDN と (エスケープ済みの) 名前を返し、SCPD を配る。SUBSCRIBE は 501、未知の経路は 404', async () => {
    const streamer = new DlnaMediaStreamer({ library: makeLibrary('/x', '/y'), limiter: new DlnaStreamLimiter(8) });
    const srv = await startServer({ library: makeLibrary('/x', '/y'), streamer });
    try {
        const description = await request(srv.port, { pathname: '/description.xml' });
        assert.equal(description.status, 200);
        assert.match(description.headers['content-type'], /text\/xml/);
        assert.match(description.body, new RegExp(`<UDN>${UDN}</UDN>`));
        assert.match(description.body, /<friendlyName>EPG &lt;テスト&gt;<\/friendlyName>/);
        assert.equal((await request(srv.port, { pathname: '/cd.xml' })).status, 200);
        assert.equal((await request(srv.port, { pathname: '/cm.xml' })).status, 200);
        assert.equal((await request(srv.port, { method: 'SUBSCRIBE', pathname: '/event/cd' })).status, 501);
        assert.equal((await request(srv.port, { method: 'UNSUBSCRIBE', pathname: '/event/cm' })).status, 501);
        assert.equal((await request(srv.port, { pathname: '/nope' })).status, 404);
        assert.equal((await request(srv.port, { pathname: '/media/abc' })).status, 404);
        assert.equal((await request(srv.port, { method: 'POST', pathname: '/description.xml' })).status, 404);
    } finally {
        await srv.close();
    }
});

test('SOAP: 正しい要求は 200、SOAPAction なし・Content-Type 違い・DOCTYPE は 400、64KiB 超は 413', async () => {
    const streamer = new DlnaMediaStreamer({ library: makeLibrary('/x', '/y'), limiter: new DlnaStreamLimiter(8) });
    const srv = await startServer({ library: makeLibrary('/x', '/y'), streamer });
    const headers = { 'content-type': 'text/xml; charset="utf-8"', soapaction: `"${CD}#GetSystemUpdateID"` };
    try {
        const ok = await request(srv.port, { method: 'POST', pathname: '/control/cd', headers, body: soapBody('GetSystemUpdateID') });
        assert.equal(ok.status, 200);
        assert.match(ok.body, /<Id>1<\/Id>/);
        // UPnP 1.0: 制御応答には EXT ヘッダー (値なし) と SERVER を付ける
        assert.ok('ext' in ok.headers && ok.headers.ext === '');
        assert.match(ok.headers.server, /UPnP\/1\.0/);

        const noAction = await request(srv.port, { method: 'POST', pathname: '/control/cd', headers: { 'content-type': 'text/xml' }, body: soapBody('GetSystemUpdateID') });
        assert.equal(noAction.status, 400);

        const wrongType = await request(srv.port, { method: 'POST', pathname: '/control/cd', headers: { ...headers, 'content-type': 'application/json' }, body: soapBody('GetSystemUpdateID') });
        assert.equal(wrongType.status, 400);

        const dtd = '<!DOCTYPE s [<!ENTITY x SYSTEM "file:///etc/passwd">]>' + soapBody('GetSystemUpdateID');
        assert.equal((await request(srv.port, { method: 'POST', pathname: '/control/cd', headers, body: dtd })).status, 400);

        const big = soapBody('Browse', '<ObjectID>0</ObjectID>' + 'x'.repeat(70 * 1024));
        const tooBig = await request(srv.port, { method: 'POST', pathname: '/control/cd', headers, body: big });
        assert.equal(tooBig.status, 413);

        assert.equal((await request(srv.port, { method: 'GET', pathname: '/control/cd' })).status, 404);
    } finally {
        await srv.close();
    }
});

test('SOAP の本文が Content-Length なしで 64KiB を超えても 413 で止まる', async () => {
    const streamer = new DlnaMediaStreamer({ library: makeLibrary('/x', '/y'), limiter: new DlnaStreamLimiter(8) });
    const srv = await startServer({ library: makeLibrary('/x', '/y'), streamer });
    try {
        const big = 'x'.repeat(100 * 1024);
        const reply = await new Promise((resolve, reject) => {
            const req = http.request(
                {
                    host: '127.0.0.1',
                    port: srv.port,
                    method: 'POST',
                    path: '/control/cd',
                    agent: false,
                    headers: { host: `127.0.0.1:${srv.port}`, 'content-type': 'text/xml', soapaction: `"${CD}#Browse"`, 'transfer-encoding': 'chunked' },
                },
                res => {
                    res.resume();
                    res.on('end', () => resolve(res.statusCode));
                },
            );
            req.on('error', () => resolve(-1));
            req.end(big);
        });
        assert.equal(reply, 413);
    } finally {
        await srv.close();
    }
});

test('録画は Range を 200 / 206 / 416 で返し、HEAD は本文を送らない', async () => {
    await withTempMedia(async ({ mediaPath, thumbPath }) => {
        const library = makeLibrary(mediaPath, thumbPath);
        const streamer = new DlnaMediaStreamer({ library, limiter: new DlnaStreamLimiter(8) });
        const srv = await startServer({ library, streamer });
        try {
            const full = await request(srv.port, { pathname: '/media/1' });
            // 拡張子付きの URI でも同じ録画を返す (旧 URI も有効)
            assert.equal((await request(srv.port, { pathname: '/media/1.ts' })).body.length, 1000);
            assert.equal(full.status, 200);
            assert.equal(full.body.length, 1000);
            assert.equal(full.headers['content-type'], 'video/mpeg');
            assert.equal(full.headers['accept-ranges'], 'bytes');
            assert.equal(full.headers['transfermode.dlna.org'], 'Streaming');
            assert.equal(full.headers['contentfeatures.dlna.org'], 'DLNA.ORG_OP=01;DLNA.ORG_CI=0');
            assert.equal(full.headers['dlna.org_pn'], undefined);

            const part = await request(srv.port, { pathname: '/media/1', headers: { range: 'bytes=0-99' } });
            assert.equal(part.status, 206);
            assert.equal(part.headers['content-range'], 'bytes 0-99/1000');
            assert.equal(part.body.length, 100);

            const suffix = await request(srv.port, { pathname: '/media/1', headers: { range: 'bytes=-10' } });
            assert.equal(suffix.status, 206);
            assert.equal(suffix.headers['content-range'], 'bytes 990-999/1000');

            const open = await request(srv.port, { pathname: '/media/1', headers: { range: 'bytes=990-' } });
            assert.equal(open.body.length, 10);

            const unsatisfiable = await request(srv.port, { pathname: '/media/1', headers: { range: 'bytes=2000-' } });
            assert.equal(unsatisfiable.status, 416);
            assert.equal(unsatisfiable.headers['content-range'], 'bytes */1000');

            const head = await request(srv.port, { method: 'HEAD', pathname: '/media/1', headers: { range: 'bytes=0-99' } });
            assert.equal(head.status, 200);
            assert.equal(head.headers['content-length'], '1000');
            assert.equal(head.body, '');

            assert.equal((await request(srv.port, { pathname: '/media/9' })).status, 404);

            const thumb = await request(srv.port, { pathname: '/thumb/2' });
            assert.equal(thumb.status, 200);
            assert.equal(thumb.headers['content-type'], 'image/jpeg');
            assert.equal((await request(srv.port, { pathname: '/thumb/3' })).status, 404);
        } finally {
            await srv.close();
        }
    });
});

test('同時配信の上限を超えたら 503 で、枠が空けば再び配れる', async () => {
    const library = makeLibrary('/rec/1.ts', '/thumb/2.jpg');
    // 読み出しが終わらないストリーム (枠を占有し続ける)
    const hanging = {
        async stat() {
            return { size: 1000, isFile: () => true };
        },
        createReadStream() {
            // 先頭の 1 チャンクだけ流して応答ヘッダーを送り、その後は止まったままにする
            let sent = false;
            return new Readable({
                read() {
                    if (sent) return;
                    sent = true;
                    this.push(Buffer.alloc(16));
                },
            });
        },
    };
    const streamer = new DlnaMediaStreamer({ library, limiter: new DlnaStreamLimiter(1), fileSystem: hanging });
    const srv = await startServer({ library, streamer });
    try {
        const first = await new Promise((resolve, reject) => {
            const req = http.request({ host: '127.0.0.1', port: srv.port, path: '/media/1', agent: false, headers: { host: `127.0.0.1:${srv.port}` } }, res => {
                resolve({ req, res });
            });
            req.on('error', reject);
            req.end();
        });
        assert.equal(first.res.statusCode, 200);

        const busy = await request(srv.port, { pathname: '/media/1' });
        assert.equal(busy.status, 503);

        first.req.destroy();
        // 読み出しが終わらないので本文は待たず、ステータスだけ見て切る
        await waitFor(async () => (await statusOnly(srv.port, '/media/1')) === 200);
    } finally {
        await srv.close();
    }
});

test('途中で切断された録画は読み出しを destroy し、枠を返す', async () => {
    const library = makeLibrary('/rec/1.ts', '/thumb/2.jpg');
    const fileSystem = recordingFileSystem();
    const limiter = new DlnaStreamLimiter(8);
    const streamer = new DlnaMediaStreamer({ library, limiter, fileSystem });
    const srv = await startServer({ library, streamer });
    try {
        await new Promise((resolve, reject) => {
            const req = http.request({ host: '127.0.0.1', port: srv.port, path: '/media/1', agent: false, headers: { host: `127.0.0.1:${srv.port}` } }, res => {
                res.once('data', () => {
                    req.destroy();
                    resolve();
                });
            });
            req.on('error', () => {});
            req.on('error', reject);
            req.end();
        });
        await waitFor(() => fileSystem.streams.length === 1 && fileSystem.streams[0].destroyed === true);
        await waitFor(() => limiter.getActiveCount() === 0);
    } finally {
        await srv.close();
    }
});

test('DlnaMediaServer は待受と SSDP を開始し、停止で全 socket を閉じる (process の資源で確認)', async () => {
    await withTempMedia(async ({ mediaPath, thumbPath }) => {
        const library = makeLibrary(mediaPath, thumbPath);
        const sockets = [];
        const logs = [];
        // 前のテストで閉じたサーバの handle が消えるのを待ってから基準を取る
        await waitFor(() => countResources('TCPServerWrap') === 0);
        const before = countResources('TCPServerWrap');
        const server = new DlnaMediaServer({
            library,
            createHttpServer: () => http.createServer(),
            createSsdpSocket: () => {
                const socket = fakeSsdpSocket();
                sockets.push(socket);
                return socket;
            },
            listInterfaces: () => [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true }],
            scheduler: realScheduler(),
            random: () => 0.5,
            nowMs: () => Date.now(),
            systemUpdateId: 1,
            bootId: 1,
            log: (level, message) => logs.push({ level, message }),
        });
        await server.start({ port: 0, friendlyName: 'EPGStation', interface: '127.0.0.1', udn: UDN });
        assert.equal(countResources('TCPServerWrap') - before, 1);
        assert.equal(sockets.length, 1);
        assert.equal(sockets[0].closed, 0);
        assert.ok(logs.some(entry => /listening on 127\.0\.0\.1:\d+/.test(entry.message)));

        await server.stop();
        await waitFor(() => countResources('TCPServerWrap') === before);
        assert.equal(sockets[0].closed, 1);
        // 2 回目の停止は何もしない
        await server.stop();
    });
});

test('待受に失敗しても start は例外を投げず、error ログを残して SSDP は開かない', async () => {
    const blocker = http.createServer();
    await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve));
    const port = blocker.address().port;
    const logs = [];
    let ssdpOpened = 0;
    const server = new DlnaMediaServer({
        library: makeLibrary('/x', '/y'),
        createHttpServer: () => http.createServer(),
        createSsdpSocket: () => {
            ssdpOpened++;
            return fakeSsdpSocket();
        },
        listInterfaces: () => [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true }],
        scheduler: realScheduler(),
        random: () => 0.5,
        nowMs: () => Date.now(),
        systemUpdateId: 1,
        bootId: 1,
        log: (level, message) => logs.push({ level, message }),
    });
    try {
        await server.start({ port, friendlyName: 'EPGStation', interface: '127.0.0.1', udn: UDN });
        assert.ok(logs.some(entry => entry.level === 'error' && /待受できません/.test(entry.message)));
        assert.equal(ssdpOpened, 0);
        await server.stop();
    } finally {
        await new Promise(resolve => blocker.close(resolve));
    }
});

test('enabled が false のとき DlnaMediaServerManageModel は socket を 1 つも開かず、data も作らない', async () => {
    await waitFor(() => countResources('TCPServerWrap') === 0);
    const before = countResources('TCPServerWrap') + countResources('UDPWrap');
    const identityFile = path.join(__dirname, '..', '..', 'data', 'dlnaMediaServer.json');
    const existedBefore = fs.existsSync(identityFile);
    const config = { getConfig: () => ({ dlnaMediaServer: { enabled: false, port: 8200, friendlyName: 'EPGStation', interface: null } }) };
    const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error() {} } }) };
    const model = new DlnaMediaServerManageModel(config, logger, makeLibrary('/x', '/y'));
    await model.start();
    await model.stop();
    assert.equal(countResources('TCPServerWrap') + countResources('UDPWrap'), before);
    assert.equal(fs.existsSync(identityFile), existedBefore);
});

test('port が不正な設定ではログだけ残して起動しない', async () => {
    const errors = [];
    const config = { getConfig: () => ({ dlnaMediaServer: { enabled: true, port: 70000, friendlyName: 'EPGStation', interface: null } }) };
    const logger = { getLogger: () => ({ system: { info() {}, warn() {}, error: msg => errors.push(String(msg)) } }) };
    const model = new DlnaMediaServerManageModel(config, logger, makeLibrary('/x', '/y'));
    await model.start();
    assert.ok(errors.some(message => /port/.test(message)));
});

// --- テスト補助 ---

const countResources = type => process.getActiveResourcesInfo().filter(item => item === type).length;

const realScheduler = () => ({
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: handle => clearTimeout(handle),
    setInterval: (callback, ms) => setInterval(callback, ms),
    clearInterval: handle => clearInterval(handle),
});

const fakeSsdpSocket = () => {
    const socket = {
        closed: 0,
        onMessage() {},
        onError() {},
        bind(_port, onListening) {
            setImmediate(onListening);
        },
        addMembership() {},
        setMulticastTtl() {},
        setMulticastInterface() {},
        send(_text, _port, _address, onDone) {
            setImmediate(() => onDone(null));
        },
        close(onClosed) {
            this.closed++;
            setImmediate(onClosed);
        },
    };
    return socket;
};

const waitFor = async (predicate, timeoutMs = 3000) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        if (await predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('waitFor timed out');
};
