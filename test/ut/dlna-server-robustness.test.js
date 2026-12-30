'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const DlnaMediaServer = require('../../dist/model/dlna/server/DlnaMediaServer').default;
const { isDlnaMediaServerEnabled } = require('../../dist/model/dlna/server/DlnaMediaServerManageModel');
const { selectServedAddresses } = require('../../dist/model/dlna/server/DlnaNetworkAddress');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** UDP を開かない偽 socket と 127.0.0.1 の空きポートで MediaServer を動かす */
async function withServer(socketOverride, library, run, address = '127.0.0.1') {
    const servers = [];
    const server = new DlnaMediaServer({
        library,
        createHttpServer: () => {
            const created = http.createServer();
            servers.push(created);
            return created;
        },
        createSsdpSocket: () => ({
            onMessage() {},
            onError() {},
            bind: (port, done) => setImmediate(done),
            addMembership() {},
            setMulticastTtl() {},
            setMulticastInterface() {},
            send: (text, port, address, done) => done(null),
            close: done => done(),
            ...socketOverride,
        }),
        listInterfaces: () => [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true }],
        scheduler: { setTimeout, clearTimeout, setInterval, clearInterval },
        random: () => 0,
        nowMs: () => Date.now(),
        systemUpdateId: 1,
        bootId: 1,
        log() {},
    });
    try {
        const started = await server.start({ port: 0, friendlyName: 'x', interface: address, udn: 'uuid:1' });
        await run({ server, started, port: servers[0]?.address()?.port, servers });
    } finally {
        await server.stop();
    }
}

test('録画を調べている間に切断されても同時配信の枠が戻る', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dlna-')), 'a.ts');
    fs.writeFileSync(file, Buffer.alloc(100));
    let delay = 60;
    const library = {
        findItem: async () => {
            if (delay > 0) await wait(delay);
            return { videoFileId: 1, filePath: file, name: 'x', size: 100 };
        },
    };
    await withServer({}, library, async ({ port }) => {
        for (let i = 0; i < 10; i++) {
            const socket = net.connect(port, '127.0.0.1');
            socket.write(`GET /media/1 HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
            await wait(15);
            socket.destroy();
        }
        await wait(200);
        delay = 0;
        const status = await new Promise((resolve, reject) => {
            http.get({ host: '127.0.0.1', port, path: '/media/1', agent: false }, res => {
                res.resume();
                resolve(res.statusCode);
            }).on('error', reject);
        });
        assert.equal(status, 200);
    });
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test('SSDP の設定が例外を投げても起動が完了する', async () => {
    const override = {
        setMulticastTtl() {
            throw new Error('EINVAL');
        },
    };
    await withServer(override, {}, async ({ started }) => assert.equal(started, 1));
});

test('SSDP の送信が同期例外を投げても HTTP の待受は閉じる', async () => {
    let broken = false;
    const override = {
        send(text, port, address, done) {
            if (broken) throw new Error('Not running');
            done(null);
        },
    };
    await withServer(override, {}, async ({ server, servers }) => {
        broken = true;
        await server.stop();
        assert.equal(servers[0].listening, false);
    });
});

test('全 IPv4 への待受は不可、OS に存在する一意の LAN IPv4 のみ選択する', async () => {
    const lan = { address: '192.168.1.2', netmask: '255.255.255.0', family: 'IPv4', internal: false, name: 'en0' };
    assert.deepEqual(selectServedAddresses([lan], null), [{ address: lan.address, netmask: lan.netmask }]);
    for (const address of ['0.0.0.0', '0.0.0.1', '224.0.0.1', '255.255.255.255', '192.168.1.3']) {
        assert.deepEqual(selectServedAddresses([lan], address), []);
    }
    await withServer({}, {}, async ({ started, servers }) => {
        assert.equal(started, 0);
        assert.equal(servers.length, 0);
    }, '0.0.0.0');
});

test('Host が一致してもプロキシ・転送ヘッダーのある要求は拒否する', async () => {
    const request = (port, headers) => new Promise((resolve, reject) => {
        const options = { host: '127.0.0.1', port, path: '/description.xml', headers, agent: false };
        http.get(options, res => {
            res.resume();
            resolve(res.statusCode);
        }).on('error', reject);
    });
    await withServer({}, {}, async ({ started, port }) => {
        assert.equal(started, 1);
        assert.equal(await request(port, {}), 200);
        for (const key of ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'cf-connecting-ip', 'cf-access-jwt-assertion', 'via', 'x-real-ip']) {
            assert.equal(await request(port, { [key]: '127.0.0.1' }), 403, key);
        }
        assert.equal(await request(port, { host: '192.168.1.5' }), 403);
    });
});

test('既定は有効で、false を明示したときだけ無効', () => {
    assert.equal(isDlnaMediaServerEnabled(undefined), true);
    assert.equal(isDlnaMediaServerEnabled({ port: 8300 }), true);
    assert.equal(isDlnaMediaServerEnabled({ enabled: true }), true);
    assert.equal(isDlnaMediaServerEnabled({ enabled: false }), false);
});
