'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {
    resolveEpisodePlaybackCarry,
    EPISODE_PLAYBACK_POSITION_UNAVAILABLE_MESSAGE,
} = require('../../dist/util/EpisodePlaybackPositionUtil');

const MIN = 60 * 1000;
const START = 1785000000000;

const carry = (from, to) =>
    resolveEpisodePlaybackCarry({
        from: { broadcastId: 5, startAt: START, position: 600, ...from },
        to: { broadcastId: 5, startAt: START, duration: 1440, ...to },
    });

test('同一放送回の別ファイルは録画開始時刻が同じなら秒数をそのまま引き継ぐ', () => {
    const r = carry({}, {});
    assert.deepEqual(r, { carried: true, position: 600, corrected: true });
});

test('同一放送回でも録画開始時刻がずれていれば番組時刻の差で補正する', () => {
    // 移動先の録画は 12 秒遅く始まっている → 同じ番組の瞬間は 588 秒
    assert.deepEqual(carry({}, { startAt: START + 12 * 1000 }), { carried: true, position: 588, corrected: true });
    // 移動先が 1 分早く始まっていれば 660 秒
    assert.deepEqual(carry({}, { startAt: START - 60 * 1000 }), { carried: true, position: 660, corrected: true });
});

test('補正後の位置は整数秒へ丸める', () => {
    const r = carry({ position: 600.6 }, { startAt: START + 500 });
    assert.equal(r.carried, true);
    assert.equal(r.position, 600);
});

test('別の放送回 (別局・再放送) は引き継がず理由を返す', () => {
    const r = carry({}, { broadcastId: 6 });
    assert.equal(r.carried, false);
    assert.equal(r.reason, 'different-broadcast');
    assert.equal(r.message, EPISODE_PLAYBACK_POSITION_UNAVAILABLE_MESSAGE);
    assert.equal(r.message, '再生位置を引き継げません');
});

test('放送回が特定できていない録画同士は引き継がない', () => {
    assert.equal(carry({ broadcastId: null }, {}).reason, 'broadcast-unknown');
    assert.equal(carry({}, { broadcastId: null }).reason, 'broadcast-unknown');
    assert.equal(carry({ broadcastId: null }, { broadcastId: null }).carried, false);
});

test('再生位置が 0 秒以下、または不正な値なら引き継がない', () => {
    assert.equal(carry({ position: 0 }, {}).reason, 'no-position');
    assert.equal(carry({ position: -3 }, {}).reason, 'no-position');
    assert.equal(carry({ position: NaN }, {}).reason, 'no-position');
});

test('移動先の録画開始より前の位置は引き継がない (移動先に映っていない)', () => {
    // 移動先は 11 分遅く始まっている → 元の 600 秒 (番組時刻 START+600 秒) は移動先の -60 秒
    const r = carry({}, { startAt: START + 11 * MIN });
    assert.equal(r.carried, false);
    assert.equal(r.reason, 'before-start');
});

test('移動先の録画終了以降の位置は引き継がない', () => {
    const r = carry({ position: 1400 }, { startAt: START - 60 * 1000, duration: 1440 });
    assert.equal(r.carried, false);
    assert.equal(r.reason, 'after-end');
});

test('開始時刻が取れない側があれば補正せず秒数をそのまま使う', () => {
    assert.deepEqual(carry({ startAt: null }, { startAt: START + 9999 }), { carried: true, position: 600, corrected: false });
    assert.deepEqual(carry({}, { startAt: null }), { carried: true, position: 600, corrected: false });
});

test('移動先の長さが不明 (0) なら終了判定をせず秒数を返す', () => {
    assert.deepEqual(carry({ position: 9000 }, { duration: 0, startAt: null }), { carried: true, position: 9000, corrected: false });
});
