'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const DlnaSsdpResponder = require('../../dist/model/dlna/server/DlnaSsdpResponder').default;

const UDN = 'uuid:11111111-2222-3333-4444-555555555555';

/** 実際の 1900 番に bind しない偽の UDP ソケット。送信内容と閉じ方を記録する */
const fakeSocket = (options = {}) => {
    const socket = {
        sent: [],
        memberships: [],
        interfaces: [],
        closed: 0,
        bindCalls: 0,
        messageListener: null,
        errorListener: null,
        onMessage(listener) {
            this.messageListener = listener;
        },
        onError(listener) {
            this.errorListener = listener;
        },
        bind(port, onListening) {
            this.bindCalls++;
            this.boundPort = port;
            if (options.bindError) {
                setImmediate(() => this.errorListener(new Error(options.bindError)));
                return;
            }
            setImmediate(onListening);
        },
        addMembership(group, address) {
            this.memberships.push([group, address]);
        },
        setMulticastTtl() {},
        setMulticastInterface(address) {
            this.interfaces.push(address);
        },
        send(text, port, address, onDone) {
            this.sent.push({ text, port, address });
            setImmediate(() => onDone(null));
        },
        close(onClosed) {
            this.closed++;
            setImmediate(onClosed);
        },
    };
    return socket;
};

/** 時間を進めずに発火させる偽のスケジューラ。未解除のタイマーを数える */
const fakeScheduler = () => {
    const timers = new Map();
    let nextId = 1;
    return {
        timers,
        setTimeout(callback, ms) {
            const id = nextId++;
            timers.set(id, { callback, ms, kind: 'timeout' });
            return id;
        },
        clearTimeout(id) {
            timers.delete(id);
        },
        setInterval(callback, ms) {
            const id = nextId++;
            timers.set(id, { callback, ms, kind: 'interval' });
            return id;
        },
        clearInterval(id) {
            timers.delete(id);
        },
        runAll() {
            for (const [id, timer] of [...timers]) {
                if (timer.kind === 'timeout') {
                    timers.delete(id);
                    timer.callback();
                }
            }
        },
    };
};

/** 非同期の送信 (setImmediate で完了する偽ソケット) を流し切る */
const flush = async () => {
    for (let i = 0; i < 40; i++) await new Promise(resolve => setImmediate(resolve));
};

const logs = () => {
    const entries = [];
    return { entries, log: (level, message) => entries.push({ level, message }) };
};

const searchText = (st, mx = '1') =>
    `M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: ${mx}\r\nST: ${st}\r\n\r\n`;

const makeResponder = (socket, scheduler, extra = {}) => {
    const { log } = logs();
    return new DlnaSsdpResponder({
        createSocket: () => socket,
        httpPort: 8200,
        udn: UDN,
        bootId: 7,
        nowMs: () => 1_700_000_000_000,
        random: () => 0.5,
        scheduler,
        log: extra.log ?? log,
    });
};

const served = [
    { address: '192.168.1.10', netmask: '255.255.255.0' },
    { address: '10.0.0.5', netmask: '255.0.0.0' },
];

test('bind は 1900 番だけで行い、各待受 IP で multicast membership を張る (LAN へ送らない)', async () => {
    const socket = fakeSocket();
    const scheduler = fakeScheduler();
    const responder = makeResponder(socket, scheduler);
    assert.equal(await responder.start(served), true);
    assert.equal(socket.boundPort, 1900);
    assert.deepEqual(socket.memberships, [
        ['239.255.255.250', '192.168.1.10'],
        ['239.255.255.250', '10.0.0.5'],
    ]);
    // 起動時の alive は各 IP から 5 種類ずつ、LOCATION はその IP
    const alive = socket.sent.filter(item => item.text.includes('ssdp:alive'));
    assert.equal(alive.length, 10);
    assert.ok(alive.some(item => item.text.includes('LOCATION: http://10.0.0.5:8200/description.xml')));
    assert.deepEqual(socket.interfaces.slice(0, 2), ['192.168.1.10', '10.0.0.5']);
    await responder.stop();
});

test('M-SEARCH は送信元と同じサブネットの LOCATION で unicast 応答し、他サブネットには応答しない', async () => {
    const socket = fakeSocket();
    const scheduler = fakeScheduler();
    const responder = makeResponder(socket, scheduler);
    await responder.start(served);
    socket.sent.length = 0;

    socket.messageListener(searchText('urn:schemas-upnp-org:device:MediaServer:1'), { address: '192.168.1.77', port: 50000 });
    scheduler.runAll();
    assert.equal(socket.sent.length, 1);
    assert.equal(socket.sent[0].address, '192.168.1.77');
    assert.equal(socket.sent[0].port, 50000);
    assert.match(socket.sent[0].text, /^HTTP\/1\.1 200 OK/);
    assert.match(socket.sent[0].text, /LOCATION: http:\/\/192\.168\.1\.10:8200\/description\.xml/);
    assert.match(socket.sent[0].text, /ST: urn:schemas-upnp-org:device:MediaServer:1/);

    socket.sent.length = 0;
    socket.messageListener(searchText('ssdp:all'), { address: '203.0.113.9', port: 50001 });
    scheduler.runAll();
    assert.equal(socket.sent.length, 0);
    await responder.stop();
});

test('ssdp:all は 5 件、upnp:rootdevice と uuid は 1 件、未知の ST は無応答', async () => {
    const socket = fakeSocket();
    const scheduler = fakeScheduler();
    const responder = makeResponder(socket, scheduler);
    await responder.start(served);
    socket.sent.length = 0;
    const sender = { address: '192.168.1.20', port: 40000 };

    socket.messageListener(searchText('ssdp:all'), sender);
    scheduler.runAll();
    assert.equal(socket.sent.length, 5);

    socket.sent.length = 0;
    socket.messageListener(searchText('upnp:rootdevice'), { address: '192.168.1.21', port: 40001 });
    socket.messageListener(searchText(UDN), { address: '192.168.1.22', port: 40002 });
    socket.messageListener(searchText('urn:schemas-upnp-org:device:MediaRenderer:1'), { address: '192.168.1.23', port: 40003 });
    scheduler.runAll();
    assert.equal(socket.sent.length, 2);
    assert.ok(socket.sent.some(item => item.text.includes(`USN: ${UDN}\r\n`)));
    await responder.stop();
});

test('応答は MX 以内の遅延に散らし、送信元あたり毎秒 10 件で打ち切る', async () => {
    const socket = fakeSocket();
    const scheduler = fakeScheduler();
    const responder = makeResponder(socket, scheduler);
    await responder.start(served);
    socket.sent.length = 0;
    const pendingBefore = [...scheduler.timers.values()].filter(timer => timer.kind === 'timeout').length;

    for (let i = 0; i < 20; i++) socket.messageListener(searchText('ssdp:all', '3'), { address: '192.168.1.30', port: 41000 });
    const pending = [...scheduler.timers.values()].filter(timer => timer.kind === 'timeout');
    assert.equal(pending.length - pendingBefore, 10);
    for (const timer of pending) assert.ok(timer.ms >= 0 && timer.ms <= 3000, String(timer.ms));
    scheduler.runAll();
    assert.equal(socket.sent.length, 10);
    await responder.stop();
});

test('壊れた M-SEARCH・M-SEARCH 以外・過大な datagram には応答しない', async () => {
    const socket = fakeSocket();
    const scheduler = fakeScheduler();
    const responder = makeResponder(socket, scheduler);
    await responder.start(served);
    socket.sent.length = 0;
    const sender = { address: '192.168.1.40', port: 42000 };
    socket.messageListener('NOTIFY * HTTP/1.1\r\nMAN: "ssdp:discover"\r\nST: ssdp:all\r\n\r\n', sender);
    socket.messageListener('garbage', sender);
    socket.messageListener('M-SEARCH * HTTP/1.1\r\nST: ssdp:all\r\n\r\n', sender);
    socket.messageListener('x'.repeat(3000), sender);
    scheduler.runAll();
    assert.equal(socket.sent.length, 0);
    await responder.stop();
});

test('bind に失敗しても例外にせず、エラーをログして停止状態で返る', async () => {
    const socket = fakeSocket({ bindError: 'EADDRINUSE' });
    const scheduler = fakeScheduler();
    const { entries, log } = logs();
    const responder = makeResponder(socket, scheduler, { log });
    assert.equal(await responder.start(served), false);
    assert.ok(entries.some(entry => entry.level === 'error' && /EADDRINUSE/.test(entry.message)));
    assert.equal(socket.closed, 1);
    // 停止済みでも落ちない
    await responder.stop();
});

test('stop は byebye を告知し、保留の応答と alive の周期タイマーを解除してソケットを閉じる', async () => {
    const socket = fakeSocket();
    const scheduler = fakeScheduler();
    const responder = makeResponder(socket, scheduler);
    await responder.start(served);
    socket.messageListener(searchText('ssdp:all', '5'), { address: '192.168.1.50', port: 43000 });
    assert.ok(scheduler.timers.size >= 2, 'alive の周期 + 保留の応答がある');

    socket.sent.length = 0;
    await responder.stop();
    const byebye = socket.sent.filter(item => item.text.includes('ssdp:byebye'));
    assert.equal(byebye.length, 10);
    assert.ok(byebye.every(item => !item.text.includes('LOCATION:')));
    assert.equal(scheduler.timers.size, 0, 'タイマーが残らない');
    assert.equal(socket.closed, 1);
    // 2 回目の stop は何もしない
    await responder.stop();
    assert.equal(socket.closed, 1);
});

test('alive の周期 (15 分) は interval で再送し、停止後は再送しない', async () => {
    const socket = fakeSocket();
    const scheduler = fakeScheduler();
    const responder = makeResponder(socket, scheduler);
    await responder.start(served);
    const interval = [...scheduler.timers.values()].find(timer => timer.kind === 'interval');
    assert.equal(interval.ms, 15 * 60 * 1000);
    socket.sent.length = 0;
    interval.callback();
    await flush();
    assert.equal(socket.sent.filter(item => item.text.includes('ssdp:alive')).length, 10);
    await responder.stop();
});
