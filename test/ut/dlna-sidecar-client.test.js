'use strict';

require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const util = require('node:util');
const DlnaSidecarClient = require('../../dist/model/dlna/sidecar/DlnaSidecarClient').default;

const FAKE_SIDECAR = path.join(__dirname, '..', 'fixtures', 'dlna-fake-sidecar.js');

/**
 * ログを配列へ溜めるロガー。stub にするため、出力された全文を後から検査できる。
 * @return { lines: string[], logger: object }
 */
function createLogger() {
    const lines = [];
    const record = (level) => (...args) => {
        lines.push(`${level}: ${util.format(...args)}`);
    };
    const system = { info: record('info'), warn: record('warn'), error: record('error'), debug: record('debug') };
    const logger = { getLogger: () => ({ system, access: system, stream: system, encode: system }) };

    return { lines, logger };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 条件が真になるまで待つ
 * @param check: () => boolean | Promise<boolean>
 * @param timeoutMs: number
 */
async function waitFor(check, timeoutMs = 5000) {
    const start = Date.now();
    while ((await check()) === false) {
        if (Date.now() - start > timeoutMs) {
            throw new Error('waitFor timeout');
        }
        await sleep(20);
    }
}

/**
 * テスト用の sidecar クライアントを作る。再起動待ちを短くして、後始末を t.after へ登録する。
 * @param t: node:test のコンテキスト
 * @param options: 起動オプションの上書き
 * @return { client, lines }
 */
function createClient(t, options = {}) {
    const { lines, logger } = createLogger();
    const client = new DlnaSidecarClient(logger);
    t.after(() => client.stop());
    client.start({
        executable: process.execPath,
        args: [FAKE_SIDECAR],
        restartBaseDelayMs: 10,
        restartMaxDelayMs: 50,
        stopTimeoutMs: 2000,
        ...options,
    });

    return { client, lines };
}

/**
 * 指定した code のエラーで reject されることを検査する
 * @param promise: Promise
 * @param code: string
 */
async function assertRejectsWithCode(promise, code) {
    await assert.rejects(promise, (error) => {
        assert.equal(error.code, code);

        return true;
    });
}

/**
 * fake sidecar が受け取った要求を status で取得する
 * @param client: DlnaSidecarClient
 */
async function fetchStatus(client) {
    return client.call('status', {});
}

test('ping / discover / browse の往復で応答が id ごとに返る', async (t) => {
    const { client } = createClient(t);

    const ping = await client.call('ping', {});
    assert.equal(ping.protocolVersion, 1);

    const discovered = await client.call('discover', { timeoutMs: 100, interface: null, port: 0, includeAnnouncements: false });
    assert.equal(discovered.devices.length, 1);
    assert.equal(discovered.devices[0].udn, 'uuid:fake-recorder');

    const browsed = await client.call('browse', { location: discovered.devices[0].location, objectId: '0', start: 0, count: 0 });
    assert.deepEqual(browsed.objects, []);
    assert.equal(browsed.numberReturned, 0);
});

test('並行して送った呼び出しは id で対応づいて各自の応答を受け取る', async (t) => {
    const { client } = createClient(t);

    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => client.call('echoLength', { pad: 'x'.repeat(n * 100) })));
    assert.deepEqual(
        results.map((r) => r.length),
        [100, 200, 300, 400, 500]
    );
});

test('エラーコード表に載った sidecar のエラー応答は code と data を保ったまま reject される', async (t) => {
    const { client } = createClient(t);

    await assert.rejects(client.call('failKnown', {}), (error) => {
        assert.equal(error.name, 'DlnaSidecarError');
        assert.equal(error.code, 'OUTPUT_IN_USE');
        assert.deepEqual(error.data, { reason: 'fixture', n: 3 });

        return true;
    });
});

test('エラーコード表に無い sidecar のコードは INTERNAL_ERROR に寄せ、元のコードを data.rawCode に残す', async (t) => {
    const { client } = createClient(t);

    await assert.rejects(client.call('fail', {}), (error) => {
        assert.equal(error.name, 'DlnaSidecarError');
        assert.equal(error.code, 'INTERNAL_ERROR');
        assert.deepEqual(error.data, { reason: 'fixture', n: 3, rawCode: 'FAKE_FAILURE' });

        return true;
    });
});

test('応答が来ない呼び出しはタイムアウトで reject され、cancel RPC が対象の id へ送られる', async (t) => {
    const { client } = createClient(t);

    await assertRejectsWithCode(client.call('slow', {}, { timeoutMs: 100 }), 'SIDECAR_TIMEOUT');

    const status = await fetchStatus(client);
    const slow = status.received.find((request) => request.method === 'slow');
    assert.ok(slow, 'slow の要求が sidecar に届いている');
    assert.deepEqual(status.cancels, [slow.id]);
});

test('Abort された呼び出しは CANCELLED で reject され、cancel RPC が対象の id へ送られる', async (t) => {
    const { client } = createClient(t);
    const controller = new AbortController();
    const pending = client.call('slow', {}, { signal: controller.signal });
    await sleep(50);
    controller.abort();

    await assertRejectsWithCode(pending, 'SIDECAR_CANCELLED');

    const status = await fetchStatus(client);
    const slow = status.received.find((request) => request.method === 'slow');
    assert.deepEqual(status.cancels, [slow.id]);
});

test('開始前に Abort 済みの呼び出しは要求を送らず CANCELLED で reject される', async (t) => {
    const { client } = createClient(t);
    const controller = new AbortController();
    controller.abort();

    await assertRejectsWithCode(client.call('slow', {}, { signal: controller.signal }), 'SIDECAR_CANCELLED');

    const status = await fetchStatus(client);
    assert.equal(
        status.received.some((request) => request.method === 'slow'),
        false
    );
    assert.deepEqual(status.cancels, []);
});

test('異常終了で実行中の呼び出しは SIDECAR_EXITED で reject され、sidecar は再起動する', async (t) => {
    const { client } = createClient(t);
    await client.call('ping', {});

    await assertRejectsWithCode(client.call('crash', {}), 'SIDECAR_EXITED');

    await waitFor(async () => {
        if (client.isRunning() === false) {
            return false;
        }
        try {
            const ping = await client.call('ping', {});

            return ping.protocolVersion === 1;
        } catch {
            return false;
        }
    });
    assert.equal(client.restartCount, 1);
    assert.equal(client.isRunning(), true);
});

test('再起動の待ちは 1 回目が初期値で、連続失敗では 2 倍ずつ伸びて上限で止まる', async (t) => {
    const delays = [];
    const originalSetTimeout = global.setTimeout;
    global.setTimeout = (callback, ms, ...args) => {
        delays.push(ms);

        return originalSetTimeout(callback, ms, ...args);
    };
    t.after(() => {
        global.setTimeout = originalSetTimeout;
    });

    // 待機ループの sleep(20) と衝突しない値 (7ms) を基準にして、再起動の待ちだけを拾う
    const { client } = createClient(t, {
        env: { DLNA_FAKE_EXIT_ON_START: '1' },
        restartBaseDelayMs: 7,
        restartMaxDelayMs: 50,
    });

    await waitFor(() => client.restartCount >= 4);
    global.setTimeout = originalSetTimeout;
    await client.stop();

    const restartDelays = delays.filter((ms) => [7, 14, 28, 50].includes(ms));
    assert.deepEqual(restartDelays.slice(0, 4), [7, 14, 28, 50]);
});

test('起動に失敗する実行ファイルは例外にせず、再起動の対象として扱う', async (t) => {
    const { lines, logger } = createLogger();
    const client = new DlnaSidecarClient(logger);
    t.after(() => client.stop());

    client.start({
        executable: path.join(os.tmpdir(), 'epgstation-dlna-sidecar-missing-binary'),
        args: [],
        restartBaseDelayMs: 10,
        restartMaxDelayMs: 20,
    });

    await waitFor(() => client.restartCount >= 2);
    assert.equal(client.isRunning(), false);
    await assertRejectsWithCode(client.call('ping', {}), 'SIDECAR_NOT_RUNNING');
    assert.ok(lines.some((line) => line.startsWith('error: DLNA sidecar でエラーが発生した')));
});

test('stop() は実行中の呼び出しを STOPPED で reject し、再起動しない', async (t) => {
    const { client } = createClient(t);
    // reject を先に受け取る検査を作ってから stop する (受け取り前に reject すると未処理扱いになる)
    const stopped = assertRejectsWithCode(client.call('slow', {}), 'SIDECAR_STOPPED');
    await sleep(50);

    await client.stop();

    await stopped;
    assert.equal(client.isRunning(), false);
    await sleep(150);
    assert.equal(client.isRunning(), false);
    assert.equal(client.restartCount, 0);
    await assertRejectsWithCode(client.call('ping', {}), 'SIDECAR_NOT_RUNNING');
});

test('上限を超える 1 行は中身を捨てて警告し、後続の応答は届く', async (t) => {
    const { client, lines } = createClient(t);

    const result = await client.call('huge', {});

    assert.deepEqual(result, { ok: true });
    assert.ok(lines.some((line) => line.startsWith('warn: DLNA sidecar の 1 行が上限')));
    assert.equal(
        lines.some((line) => line.includes('xxxxxxxxxx')),
        false
    );
});

test('不正な JSON 行は破棄して警告し、中身はログに出さない', async (t) => {
    const { client, lines } = createClient(t);

    const result = await client.call('garbage', {});

    assert.deepEqual(result, { ok: true });
    assert.ok(lines.some((line) => line.startsWith('warn: DLNA sidecar の不正な JSON 行を破棄した')));
    assert.equal(
        lines.some((line) => line.includes('not json')),
        false
    );
});

test('通知 (転送イベント) は event として購読者へ渡される', async (t) => {
    const { client } = createClient(t);
    const notifications = [];
    const listener = (notification) => {
        notifications.push(notification);
    };
    client.on('event', listener);
    t.after(() => client.off('event', listener));

    await client.call('event', {});

    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].event, 'transfer');
    assert.equal(notifications[0].transferId, 't-1');
    assert.equal(notifications[0].state, 'TRANSFERRING');
    assert.equal(notifications[0].bytes, 10);
    assert.equal(notifications[0].total, 100);
    assert.equal(notifications[0].finalizeSent, false);
});

test('注入した環境変数は子プロセスへ渡り、その値と PYDTCPIP_ を含む行はログに出ない', async (t) => {
    const secret = 'fake-private-key-XYZ-123';
    const { client, lines } = createClient(t, { env: { PYDTCPIP_PRIVATE_KEY: secret } });

    assert.deepEqual(await client.call('env', {}), { present: true });
    await client.call('stderr', {});
    await waitFor(() => lines.some((line) => line.includes('hello stderr')));

    assert.equal(
        lines.some((line) => line.includes(secret)),
        false
    );
    assert.ok(lines.some((line) => line.includes('plain value ***')));
    assert.ok(lines.some((line) => line.includes('PYDTCPIP_ を含む行のため伏字')));
});

test('未設定 (undefined) の環境変数は子プロセスから除かれる', async (t) => {
    const { client } = createClient(t, { env: { PYDTCPIP_PRIVATE_KEY: undefined } });

    assert.deepEqual(await client.call('env', {}), { present: false });
});

test('空白と記号を含むパスと引数を shell を通さずそのまま渡す', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlna sidecar  '));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const copied = path.join(dir, 'dlna-fake-sidecar.js');
    fs.copyFileSync(FAKE_SIDECAR, copied);

    const { client } = createClient(t, { args: [copied, 'a;b', 'c d $HOME'] });

    assert.deepEqual(await client.call('argv', {}), { argv: ['a;b', 'c d $HOME'] });
});

test('1 MiB を超える要求も書き込みの待ちを経て届く', async (t) => {
    const { client } = createClient(t);
    const pad = 'y'.repeat(3 * 1024 * 1024);

    const result = await client.call('echoLength', { pad });

    assert.equal(result.length, pad.length);
});
