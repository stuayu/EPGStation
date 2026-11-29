'use strict';

// DLNA sidecar の偽物 (テスト用)。実機・ネットワーク・DTCP 認証情報には一切触れない。
// 1 行 1 JSON の要求を読み、固定の応答を返す。テストの都合で次の挙動を持つ。
//   crash            : 応答せずに exit(1)
//   slow             : 応答しない (タイムアウト・Abort の検証用)
//   event            : 転送通知を 1 行出してから応答する
//   huge             : 1 MiB を超える行を出してから応答する
//   garbage          : 不正な JSON 行を出してから応答する
//   stderr           : stderr へ PYDTCPIP_ を含む行と注入値を含む行を出す
//   argv / env       : 引数と注入した環境変数の有無を返す
//   echoLength       : params.pad の長さを返す (大きな要求の書き込みを検証する)
//   status           : 受け取った要求と、届いた cancel の targetId を返す
// 環境変数 DLNA_FAKE_EXIT_ON_START=1 のときは要求を待たずに exit(1) する (再起動間隔の検証用)。

const readline = require('node:readline');

const NO_RESPONSE = Symbol('no-response');
const received = [];
const cancels = [];

const writeLine = (value) => {
    process.stdout.write(JSON.stringify(value) + '\n');
};

const handlers = {
    ping: () => ({ protocolVersion: 1, pydtcpipVersion: 'fake' }),
    discover: () => ({
        devices: [
            {
                location: 'http://192.0.2.10:8080/device.xml',
                udn: 'uuid:fake-recorder',
                friendlyName: 'Fake Recorder',
                manufacturer: null,
                modelName: null,
                modelNumber: null,
                profile: { name: 'fake', unverified: true },
            },
        ],
    }),
    browse: () => ({ objects: [], numberReturned: 0, totalMatches: 0, updateId: null }),
    cancel: (params) => {
        cancels.push(params.targetId);

        return { accepted: true, reason: null };
    },
    status: () => ({ received: received.slice(), cancels: cancels.slice() }),
    echoLength: (params) => ({ length: String(params.pad ?? '').length }),
    argv: () => ({ argv: process.argv.slice(2) }),
    env: () => ({ present: process.env.PYDTCPIP_PRIVATE_KEY !== undefined }),
    stderr: () => {
        const secret = process.env.PYDTCPIP_PRIVATE_KEY ?? '';
        process.stderr.write(`debug PYDTCPIP_PRIVATE_KEY=${secret}\n`);
        process.stderr.write(`plain value ${secret}\n`);
        process.stderr.write('hello stderr\n');

        return { ok: true };
    },
    event: () => {
        writeLine({
            event: 'transfer',
            transferId: 't-1',
            state: 'TRANSFERRING',
            bytes: 10,
            total: 100,
            finalizeSent: false,
        });

        return { ok: true };
    },
    huge: () => {
        process.stdout.write(`{"event":"padding","pad":"${'x'.repeat(1024 * 1024 + 1024)}"}\n`);

        return { ok: true };
    },
    garbage: () => {
        process.stdout.write('{not json\n');

        return { ok: true };
    },
    crash: () => {
        process.exit(1);
    },
    slow: () => NO_RESPONSE,
    failKnown: () => {
        throw Object.assign(new Error('fake known failure'), {
            code: 'OUTPUT_IN_USE',
            data: { reason: 'fixture', n: 3 },
        });
    },
    fail: () => {
        throw Object.assign(new Error('fake failure'), {
            code: 'FAKE_FAILURE',
            data: { reason: 'fixture', n: 3 },
        });
    },
};

const handleRequest = (request) => {
    if (typeof request.id !== 'number' || typeof request.method !== 'string') {
        return;
    }
    received.push({ id: request.id, method: request.method });
    const handler = handlers[request.method];
    if (handler === undefined) {
        writeLine({ id: request.id, error: { code: 'UNKNOWN_METHOD', message: `unknown method: ${request.method}` } });

        return;
    }
    try {
        const value = handler(request.params ?? {});
        if (value === NO_RESPONSE) {
            return;
        }
        writeLine({ id: request.id, result: value });
    } catch (error) {
        const body = { code: error.code ?? 'FAKE_ERROR', message: error.message };
        if (error.data !== undefined) {
            body.data = error.data;
        }
        writeLine({ id: request.id, error: body });
    }
};

if (process.env.DLNA_FAKE_EXIT_ON_START === '1') {
    process.exit(1);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
    let request;
    try {
        request = JSON.parse(line);
    } catch {
        return;
    }
    handleRequest(request);
});
// 標準入力が閉じられたら (EPGStation 側の stop) 正常終了する
rl.on('close', () => process.exit(0));
