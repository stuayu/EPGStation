'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const streamStartup = require('../../tools/playback-harness/lib/stream-startup');

test('stream-startup は外部 base URL を拒否してから子プロセスを起動する', async () => {
    await assert.rejects(streamStartup({ baseUrl: 'http://127.0.0.1:8888' }), /--base-url/);
});

test('stream-startup は環境変数の本番 URL を拒否する', async () => {
    const previous = process.env.EPGSTATION_BASE_URL;
    process.env.EPGSTATION_BASE_URL = 'http://localhost:8888';
    try {
        await assert.rejects(streamStartup({}), /EPGSTATION_BASE_URL/);
    } finally {
        if (previous === undefined) delete process.env.EPGSTATION_BASE_URL;
        else process.env.EPGSTATION_BASE_URL = previous;
    }
});

test('stream-startup は小さい計測範囲だけを受け付ける', async () => {
    await assert.rejects(streamStartup({ duration: 2 }), /3〜15 秒/);
    await assert.rejects(streamStartup({ duration: 16 }), /3〜15 秒/);
});
