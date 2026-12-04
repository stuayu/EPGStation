'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/DataBroadcastingClock.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const { shouldDropStreamClock } = loaded.exports;

test('録画で再生位置の放送時刻を送れるとき、サーバーが TS から読んだ currentTime は捨てる', () => {
    assert.equal(shouldDropStreamClock('currentTime', 'epgStationRecorded', 1_796_000_000_000), true);
});

test('ライブは再生位置の時刻を持たないので、サーバーの currentTime をそのまま使う', () => {
    assert.equal(shouldDropStreamClock('currentTime', 'epgStationLive', null), false);
    assert.equal(shouldDropStreamClock('currentTime', 'epgStationLive', 1_796_000_000_000), false);
});

test('録画でも再生位置の時刻が求まらない間は、時計を止めないためサーバーの時刻を使う', () => {
    for (const time of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
        assert.equal(shouldDropStreamClock('currentTime', 'epgStationRecorded', time), false);
    }
});

test('currentTime 以外 (カルーセルのモジュール・pcr など) は捨てない。オフライン接続も対象外', () => {
    for (const type of ['pcr', 'moduleDownloaded', 'programInfo', 'esEventUpdated']) {
        assert.equal(shouldDropStreamClock(type, 'epgStationRecorded', 1_796_000_000_000), false);
    }
    assert.equal(shouldDropStreamClock('currentTime', 'offlineOriginal', 1_796_000_000_000), false);
});
