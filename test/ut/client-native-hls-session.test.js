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
