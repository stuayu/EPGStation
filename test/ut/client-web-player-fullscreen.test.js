'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { loadClientTs } = require('../support/clientTsLoader');

const clientSrc = path.resolve(__dirname, '../../client/src');
const { createWebPlayerFullscreenSync } = loadClientTs(path.join(clientSrc, 'platform/WebPlayerFullscreenSync.ts'));

test('Android と iOS では全画面の出入りが変わったときだけ伝え、iOS は余白の色だけを切り替える', () => {
    for (const [os, backgroundOnly] of [
        ['android', false],
        ['ios', true],
    ]) {
        const calls = [];
        const sync = createWebPlayerFullscreenSync(os, (...args) => calls.push(args));
        sync(false);
        sync(true);
        sync(true);
        sync(false);
        sync(false);
        assert.deepEqual(calls, [
            [true, backgroundOnly],
            [false, backgroundOnly],
        ]);
    }
});

test('ブラウザではネイティブへ何も伝えない', () => {
    const calls = [];
    const sync = createWebPlayerFullscreenSync('web', (...args) => calls.push(args));
    sync(true);
    sync(false);
    assert.deepEqual(calls, []);
});

test('Web プレイヤーの全画面変化と画面の破棄が端末への反映につながっている', () => {
    const source = fs.readFileSync(path.join(clientSrc, 'components/video/VideoContainer.vue'), 'utf8');
    assert.match(source, /this\.syncNativeFullscreen\(this\.checkFullscreen\(\)\)/);
    assert.match(source, /this\.syncNativeFullscreen\(false\)/);
});
