'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');

function loadSession() {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/native/NativeHlsSession.ts'), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
    const module = { exports: {} };
    const fakeRequire = id => {
        if (id === '@/platform/nativePlayerSourceUtils') return { countHlsSegments: text => text.split(/\r?\n/).filter(line => line.startsWith('#EXTINF')).length };
        throw new Error(`unexpected require: ${id}`);
    };
    new Function('require', 'module', 'exports', outputText)(fakeRequire, module, module.exports);
    return module.exports.default;
}

const playlist = count => ['#EXTM3U', ...Array.from({ length: count }, (_, i) => `#EXTINF:1.0,\nseg-${i}.m4s`)].join('\n');

function install(responses) {
    const requested = [];
    global.window = { setTimeout, setInterval, clearInterval };
    global.fetch = async url => {
        requested.push(String(url));
        const body = responses[String(url)];
        return body === undefined ? { ok: false, text: async () => '' } : { ok: true, text: async () => body };
    };
    return requested;
}

test('録画の HLS は映像と音声を 1 本にした stream{id}.m3u8 を待ち、v 付きの URL は見に行かない', async () => {
    const Session = loadSession();
    const requested = install({ './streamfiles/stream7.m3u8': playlist(3) });
    await new Session({ keep: async () => {} }).waitForVariantPlaylist(7, () => false, 'recorded');
    assert.deepEqual(requested, ['./streamfiles/stream7.m3u8']);
});

test('ライブの HLS は映像の変種プレイリスト stream{id}v.m3u8 を待つ', async () => {
    const Session = loadSession();
    const requested = install({ './streamfiles/stream7v.m3u8': playlist(2) });
    await new Session({ keep: async () => {} }).waitForVariantPlaylist(7, () => false);
    assert.deepEqual(requested, ['./streamfiles/stream7v.m3u8']);
});

test('セグメントが 2 本に満たない間は待ち、揃ったら終える', async () => {
    const Session = loadSession();
    Session.READY_POLL_INTERVAL_MS = 5;
    const responses = { './streamfiles/stream7.m3u8': playlist(1) };
    const requested = install(responses);
    setTimeout(() => { responses['./streamfiles/stream7.m3u8'] = playlist(2); }, 30);
    await new Session({ keep: async () => {} }).waitForVariantPlaylist(7, () => false, 'recorded');
    assert.ok(requested.length >= 2);
});

test('制限時間内に揃わなければタイムアウトで失敗し、世代が古くなれば待ちをやめる', async () => {
    const Session = loadSession();
    Session.READY_TIMEOUT_MS = 40;
    Session.READY_POLL_INTERVAL_MS = 5;
    install({});
    await assert.rejects(new Session({ keep: async () => {} }).waitForVariantPlaylist(7, () => false, 'recorded'), /タイムアウト/);
    await new Session({ keep: async () => {} }).waitForVariantPlaylist(7, () => true, 'recorded');
});

for (const hung of ['headers', 'body']) {
    test('deadline aborts hung ' + hung, async () => {
        const Session = loadSession();
        Session.READY_TIMEOUT_MS = 25;
        install({});
        let signal;
        global.fetch = async (_url, options) => {
            signal = options.signal;
            const stuck = new Promise(() => {});
            return hung === 'headers' ? stuck : { ok: true, text: () => stuck };
        };
        await assert.rejects(new Session({}).waitForVariantPlaylist(1, () => false), /タイムアウト/);
        assert.equal(signal.aborted, true);
    });
}

test('stop aborts a pending response; only one keep per session can be in flight', async () => {
    const Session = loadSession();
    install({});
    let signal, tick, clears = 0, calls = 0, allow;
    global.window.setInterval = fn => { tick = fn; return 42; };
    global.window.clearInterval = () => { clears++; };
    global.fetch = async (_url, opts) => { signal = opts.signal; return new Promise(() => {}); };
    const session = new Session({ keep: async () => { calls++; await new Promise(resolve => { allow = resolve; }); } });
    session.startKeep(() => 7);
    const wait = session.waitForVariantPlaylist(7, () => false);
    tick(); tick(); tick();
    assert.equal(calls, 1);
    session.stopKeep();
    await wait;
    assert.equal(signal.aborted, true);
    assert.equal(clears, 1);
    allow();
});

test('failed native loads stop only still-owned streams; stale failures leave the next player alone', async () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/components/video/NativeVideo.vue'), 'utf8');
    const start = source.indexOf('    private async withOwnedHls(');
    const end = source.indexOf('    private async reloadRecordedHls(', start);
    assert.ok(start > 0 && end > start);
    const js = ts.transpileModule('class Owner { ' + source.slice(start, end) + ' }', {compilerOptions:{ target: ts.ScriptTarget.ES2020 }}).outputText;
    const Owner = new Function(js + '; return Owner;')();
    let gen = 1, timersStopped = 0, failOld;
    const calls = [];
    const owner = Object.assign(new Owner(), {
        isStale: id => id !== gen,
        hlsSession: { startKeep() {}, stopKeep() { timersStopped++; }, waitForVariantPlaylist: async () => {} },
        streamApi: { stop: async id => calls.push(id) },
    });
    await assert.rejects(owner.withOwnedHls(9, gen, 'live', async () => { throw Error('native load'); }), /native load/);
    assert.equal(owner.streamId, null);
    assert.deepEqual(calls, [9]);
    assert.equal(timersStopped, 1);
    const old = owner.withOwnedHls(7, gen, 'recorded', () => new Promise((_resolve, reject) => { failOld = reject; }));
    await new Promise(r => setImmediate(r));
    gen++;
    await owner.withOwnedHls(7, gen, 'recorded', async () => {});
    failOld(Error('stale'));
    await old;
    assert.equal(owner.streamId, 7);
    assert.deepEqual(calls, [9]);
    assert.equal(timersStopped, 1);
});
