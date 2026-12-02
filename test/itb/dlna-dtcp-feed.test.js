'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const test = require('node:test');
const DlnaDtcpFeed = require('../../dist/model/dlna/playback/DlnaDtcpFeed').default;

const TOKEN_LENGTH = 64;
const originalTokenTimeout = DlnaDtcpFeed.TOKEN_TIMEOUT_MS;
const originalIdleTimeout = DlnaDtcpFeed.IDLE_TIMEOUT_MS;

/**
 * 偽の sidecar。IPC の startDtcpPlayback を受けたら、受け口へ接続してトークンと本文を送る。
 * @param {object} behavior 'send' | 'silent' | 'wrongToken' | 'nothing' | 'reject'
 */
function setup(behavior, { payload = Buffer.from('payload'), rejectWith = null, timeRange } = {}) {
    const starts = [];
    const stops = [];
    const sidecarSockets = [];
    const ipc = {
        dlna: {
            async startDtcpPlayback(option) {
                starts.push(option);
                if (rejectWith !== null) throw new Error(rejectWith);
                if (behavior === 'nothing') return;
                const socket = net.connect(option.feedPort, '127.0.0.1');
                sidecarSockets.push(socket);
                socket.on('error', () => {});
                await new Promise(resolve => socket.once('connect', resolve));
                const token = behavior === 'wrongToken' ? 'c'.repeat(TOKEN_LENGTH) : option.feedToken;
                socket.write(token);
                if (behavior === 'silent') return;
                // 実際の sidecar と同じく、接続とトークンの送信で応答し、本文は後から流す
                const chunks = Array.isArray(payload) ? payload : [payload];
                void (async () => {
                    for (const chunk of chunks) {
                        if (socket.destroyed) return;
                        if (!socket.write(chunk)) await new Promise(resolve => socket.once('drain', resolve));
                    }
                    socket.end();
                })();
            },
            async stopDtcpPlayback(playbackId) {
                stops.push(playbackId);
                return true;
            },
        },
    };
    const logs = [];
    const logger = { getLogger: () => ({ system: { warn: message => logs.push(message) } }) };
    const feed = new DlnaDtcpFeed(ipc, logger);
    const server = http.createServer((req, res) =>
        feed.serve(req, res, { deviceId: 1, itemId: 2, resourceIndex: 1, mimeType: 'video/mpeg', timeRange }),
    );
    return { feed, server, starts, stops, sidecarSockets, logs };
}

function listen(server) {
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function request(port, method = 'GET') {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method, path: '/' }, res => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
            res.on('error', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
            res.on('aborted', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        });
        req.on('error', reject);
        req.end();
    });
}

async function withServer(s, run) {
    const port = await listen(s.server);
    try {
        return await run(port);
    } finally {
        s.server.close();
        s.server.closeAllConnections?.();
    }
}

test.afterEach(() => {
    DlnaDtcpFeed.TOKEN_TIMEOUT_MS = originalTokenTimeout;
    DlnaDtcpFeed.IDLE_TIMEOUT_MS = originalIdleTimeout;
});

test('トークンが一致した接続の本文を 200 で流し、機器 URL は含まれず no-store を付ける', async () => {
    const s = setup('send', { payload: [Buffer.from('abc'), Buffer.from('def')] });
    await withServer(s, async port => {
        const result = await request(port);
        assert.equal(result.status, 200);
        assert.equal(result.body.toString(), 'abcdef');
        assert.equal(result.headers['cache-control'], 'no-store');
        assert.equal(result.headers['x-content-type-options'], 'nosniff');
        assert.equal(result.headers['accept-ranges'], 'none');
        assert.equal(result.headers['content-type'], 'video/mpeg');
        assert.equal(s.starts.length, 1);
        assert.match(s.starts[0].playbackId, /^[0-9a-f-]{36}$/);
        assert.match(s.starts[0].feedToken, /^[0-9a-f]{64}$/);
        // 受け口は 127.0.0.1 の 1 つだけ
        assert.equal(s.starts[0].deviceId, 1);
        assert.equal(s.starts[0].resourceIndex, 1);
    });
});

test('時間範囲は IPC の startDtcpPlayback へ渡し、HTTP の Range とは別に扱う (指定なしは null)', async () => {
    const ranged = setup('send', { timeRange: { startMs: 60000, endMs: 120000 } });
    await withServer(ranged, async port => {
        const result = await request(port);
        assert.equal(result.status, 200);
        assert.deepEqual(ranged.starts[0].timeRange, { startMs: 60000, endMs: 120000 });
        // 応答は常に Range を扱わない
        assert.equal(result.headers['accept-ranges'], 'none');
    });
    const whole = setup('send');
    await withServer(whole, async port => {
        await request(port);
        assert.equal(whole.starts[0].timeRange, null);
    });
});

test('HEAD は再生を始めず、ヘッダーだけ 200 で返す', async () => {
    const s = setup('send');
    await withServer(s, async port => {
        const result = await request(port, 'HEAD');
        assert.equal(result.status, 200);
        assert.equal(result.body.length, 0);
        assert.equal(s.starts.length, 0);
    });
});

test('トークンが違う接続は本文を渡さず 502 にし、受け口を閉じる', async () => {
    const s = setup('wrongToken');
    await withServer(s, async port => {
        const result = await request(port);
        assert.equal(result.status, 502);
        assert.equal(result.body.length, 0);
        assert.doesNotMatch(JSON.stringify(result.headers), /c{64}/);
    });
});

test('sidecar が接続しなければ上流の待ち時間で 502 にする', async () => {
    DlnaDtcpFeed.TOKEN_TIMEOUT_MS = 200;
    const s = setup('nothing');
    await withServer(s, async port => {
        const result = await request(port);
        assert.equal(result.status, 502);
    });
});

test('トークンを送ったまま本文が来なければ、無通信の上限で 502 にする', async () => {
    DlnaDtcpFeed.IDLE_TIMEOUT_MS = 200;
    const s = setup('silent');
    await withServer(s, async port => {
        const result = await request(port);
        assert.equal(result.status, 502);
    });
});

test('IPC の失敗は理由を外へ出さず、busy は 503・重複は 409・それ以外は 502', async () => {
    for (const [message, expected] of [
        ['DlnaPlaybackBusy', 503],
        ['DlnaPlaybackDuplicate', 409],
        ['DlnaPlaybackUnavailable', 409],
        ['http://10.0.0.1/secret', 502],
    ]) {
        const s = setup('send', { rejectWith: message });
        await withServer(s, async port => {
            const result = await request(port);
            assert.equal(result.status, expected, message);
            assert.doesNotMatch(result.body.toString(), /secret|10\.0\.0\.1/);
        });
    }
});

test('利用者が切断したら再生を止め (stopDtcpPlayback)、sidecar 側の接続も閉じる', async () => {
    const s = setup('send', { payload: Array.from({ length: 64 }, () => Buffer.alloc(64 * 1024, 1)) });
    await withServer(s, async port => {
        await new Promise((resolve, reject) => {
            const req = http.request({ host: '127.0.0.1', port, path: '/' }, res => {
                res.once('data', () => {
                    req.destroy();
                    resolve();
                });
            });
            req.on('error', () => {});
            req.on('close', () => {});
            req.on('socket', () => {});
            req.on('error', reject);
            req.end();
        });
        const deadline = Date.now() + 3000;
        while (s.stops.length === 0 && Date.now() < deadline) await new Promise(r => setTimeout(r, 10));
        assert.equal(s.stops.length, 1);
        assert.equal(s.stops[0], s.starts[0].playbackId);
        const closed = Date.now() + 3000;
        while (!s.sidecarSockets[0].destroyed && Date.now() < closed) await new Promise(r => setTimeout(r, 10));
        assert.equal(s.sidecarSockets[0].destroyed, true);
    });
});

test('大きな本文でも欠けず・順序を保って届く (背圧で読みを止めても取りこぼさない)', async () => {
    const data = crypto.randomBytes(4 * 1024 * 1024);
    const chunks = [];
    for (let offset = 0; offset < data.length; offset += 188 * 1000) {
        chunks.push(data.subarray(offset, Math.min(offset + 188 * 1000, data.length)));
    }
    const s = setup('send', { payload: chunks });
    await withServer(s, async port => {
        const result = await request(port);
        assert.equal(result.status, 200);
        assert.equal(result.body.length, data.length);
        assert.equal(crypto.createHash('sha256').update(result.body).digest('hex'), crypto.createHash('sha256').update(data).digest('hex'));
    });
});

test('開始に失敗した理由を固定の語だけでログへ残し、URL・トークンは出さない', async () => {
    const cases = [
        ['wrongToken', {}, 'FEED_REJECTED', 502],
        ['nothing', {}, 'FEED_NOT_CONNECTED', 502],
        ['silent', {}, 'NO_DATA', 502],
        ['send', { rejectWith: 'DlnaPlaybackBusy' }, 'DlnaPlaybackBusy', 503],
        ['send', { rejectWith: 'IPC request timeout' }, 'IPC_TIMEOUT', 502],
        ['send', { rejectWith: 'http://10.0.0.1/secret' }, 'IPC_ERROR', 502],
    ];
    for (const [behavior, options, reason, status] of cases) {
        DlnaDtcpFeed.TOKEN_TIMEOUT_MS = 200;
        DlnaDtcpFeed.IDLE_TIMEOUT_MS = 200;
        const s = setup(behavior, options);
        await withServer(s, async port => {
            const result = await request(port);
            assert.equal(result.status, status, reason);
        });
        assert.equal(s.logs.length, 1, reason);
        assert.equal(s.logs[0], `DLNA の DTCP 再生を開始できなかった (${reason}, HTTP ${status})`);
        assert.doesNotMatch(s.logs[0], /secret|10\.0\.0\.1|[0-9a-f]{32}/);
    }
});

test('成功した再生では失敗のログを出さない', async () => {
    const s = setup('send');
    await withServer(s, async port => {
        assert.equal((await request(port)).status, 200);
    });
    assert.deepEqual(s.logs, []);
});
