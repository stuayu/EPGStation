'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const ts = require('typescript');
function load(file, dependencies = {}) {
    const source = fs.readFileSync(file, 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const module = { exports: {} };
    new Function('require', 'module', 'exports', outputText)(
        name => dependencies[name] ?? require(name),
        module,
        module.exports,
    );
    return module.exports;
}
test('状態遷移は接続手順に従い閉じた後のイベントを無視する', () => {
    const { transitionJikkyoState: next } = load('client/src/util/JikkyoConnectionState.ts');
    let state = 'idle';
    for (const [event, expected] of [
        ['start', 'connecting-watch'],
        ['watch-open', 'fetching-room'],
        ['room', 'connecting-comment'],
        ['comment-open', 'syncing'],
        ['synced', 'live'],
        ['failure', 'reconnecting'],
        ['retry', 'connecting-watch'],
        ['close', 'closed'],
        ['retry', 'closed'],
    ]) {
        state = next(state, event);
        assert.equal(state, expected);
    }
});
test('バックオフはジッターを持ち上限後も有限値を返す', () => {
    const { jikkyoRetryDelay } = load('client/src/util/JikkyoConnectionState.ts');
    assert.equal(jikkyoRetryDelay(1, 0), 2500);
    assert.equal(jikkyoRetryDelay(2, 1), 15000);
    assert.equal(jikkyoRetryDelay(100, 0.5), 60000);
});
test('同期完了とタイムアウト、再接続、重複を接続全体で扱う', () => {
    const state = load('client/src/util/JikkyoConnectionState.ts');
    const post = load('src/util/JikkyoPostUtil.ts');
    const Client = load('client/src/util/JikkyoCommentClient.ts', {
        './JikkyoConnectionState': state,
        '../../../src/util/JikkyoPostUtil': post,
    }).default;
    const original = {
        WebSocket: global.WebSocket,
        window: global.window,
        setTimeout: global.setTimeout,
        clearTimeout: global.clearTimeout,
        setInterval: global.setInterval,
        clearInterval: global.clearInterval,
    };
    let now = 0,
        id = 0;
    const timers = new Map(),
        sockets = [],
        listeners = new Map(),
        comments = [],
        errors = [];
    global.setTimeout = (fn, delay) => {
        const key = ++id;
        timers.set(key, { fn, at: now + delay });
        return key;
    };
    global.clearTimeout = key => timers.delete(key);
    global.setInterval = () => ++id;
    global.clearInterval = () => {};
    global.window = {
        addEventListener: (name, fn) => listeners.set(name, fn),
        removeEventListener: name => listeners.delete(name),
    };
    global.WebSocket = class {
        static OPEN = 1;
        static CONNECTING = 0;
        constructor() {
            this.readyState = 0;
            sockets.push(this);
        }
        send() {}
        close() {
            this.readyState = 3;
        }
        open() {
            this.readyState = 1;
            this.onopen?.();
        }
        message(data) {
            this.onmessage?.({ data: JSON.stringify(data) });
        }
        fail() {
            this.readyState = 3;
            this.onclose?.();
        }
        addEventListener() {}
        removeEventListener() {}
    };
    const tick = ms => {
        const end = now + ms;
        while (true) {
            const due = [...timers].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
            if (!due) break;
            now = due[1].at;
            timers.delete(due[0]);
            due[1].fn();
        }
        now = end;
    };
    try {
        const client = new Client({
            serverUrl: 'https://example.test',
            jikkyoChannelId: 'jk1',
            onComment: c => comments.push(c),
            onError: e => errors.push(e),
        });
        const connect = () => {
            const watch = sockets.at(-1);
            watch.open();
            watch.message({ type: 'room', data: { uri: 'wss://example.test', threadId: '1' } });
            const comment = sockets.at(-1);
            comment.open();
            return comment;
        };
        client.start();
        for (let attempt = 1; attempt <= 7; attempt++) {
            const watch = sockets.at(-1);
            watch.open();
            assert.equal(client.reconnectCount, attempt - 1);
            watch.fail();
            assert.equal(client.reconnectCount, attempt);
            listeners.get('online')();
        }
        assert.equal(errors.length, 1);
        let comment = connect();
        assert.equal(client.reconnectCount, 7);
        comment.message({ chat: { no: 1, content: '過去' } });
        tick(10000);
        assert.equal(client.getState(), 'live');
        assert.equal(client.reconnectCount, 0);
        comment.message({ chat: { no: 2, content: '新着' } });
        comment.fail();
        assert.equal(client.getState(), 'reconnecting');
        listeners.get('online')();
        comment = connect();
        comment.message({ ping: { content: 'rf:0' } });
        comment.message({ chat: { no: 2, content: '新着' } });
        comment.message({ chat: { no: 3, content: '次' } });
        assert.deepEqual(
            comments.map(c => c.text),
            ['新着', '次'],
        );
        tick(80000);
        sockets.at(-2).message({ type: 'ping' });
        tick(40000);
        assert.equal(client.getState(), 'live');
        tick(50000);
        assert.equal(client.getState(), 'reconnecting');
        listeners.get('online')();
        let watch = sockets.at(-1);
        watch.open();
        tick(10000);
        assert.equal(client.getState(), 'reconnecting');
        listeners.get('online')();
        watch = sockets.at(-1);
        watch.open();
        watch.message({ type: 'room', data: { uri: 'wss://example.test' } });
        assert.equal(client.getState(), 'reconnecting');
        assert.equal(client.vposBaseTime, null);
        assert.equal(client.yourPostKey, null);
        listeners.get('online')();
        watch = sockets.at(-1);
        watch.open();
        watch.message({ type: 'room', data: { threadId: '1' } });
        assert.equal(client.getState(), 'reconnecting');
        listeners.get('online')();
        watch = sockets.at(-1);
        watch.open();
        watch.message({ type: 'room', data: { uri: 'wss://example.test', threadId: '2', vposBaseTime: '2026-01-01T00:00:00Z', yourPostKey: 'key' } });
        comment = sockets.at(-1);
        comment.open();
        comment.message({ ping: { content: 'rf:0' } });
        assert.equal(client.seenComments.size, 0);
        comment.fail();
        assert.equal(client.vposBaseTime, null);
        assert.equal(client.yourPostKey, null);
        for (let attempt = 0; attempt < 5; attempt++) {
            listeners.get('online')();
            sockets.at(-1).fail();
        }
        assert.equal(errors.length, 2);
        client.destroy();
        assert.equal(client.getState(), 'closed');
        assert.equal(listeners.size, 0);
        assert.equal(timers.size, 0);
    } finally {
        Object.assign(global, original);
    }
});
