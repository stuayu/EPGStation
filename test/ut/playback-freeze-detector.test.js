'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { classifyPlaybackFreeze, getPlaybackBufferedAhead, appendPlaybackFreezeSample } = require('../../dist/util/PlaybackStallDetector');

const T0 = 100_000;

/**
 * 観測 1 点を作る。既定は「再生中・表示中・データあり・映像あり・フレーム数は取得不可」。
 * @param {number} offsetMs 開始時刻からの経過 (ms)
 * @param {object} overrides 上書きする項目
 */
const point = (offsetMs, overrides = {}) => ({
    at: T0 + offsetMs,
    currentTime: 10,
    bufferedAhead: 4,
    paused: false,
    seeking: false,
    readyState: 4,
    hidden: false,
    hasVideoTrack: true,
    totalVideoFrames: null,
    presentedFrames: null,
    event: 'poll',
    ...overrides,
});

/**
 * 1 秒周期の観測列を作る。
 * @param {number} count 点の数 (0 秒から count-1 秒まで)
 * @param {(sec: number) => object} make 秒ごとの観測を返す
 */
const series = (count, make) => Array.from({ length: count }, (_, sec) => point(sec * 1000, make(sec)));

test('バッファが 4 秒あるのに currentTime が 5 秒進まないと buffered-freeze になる', () => {
    const samples = series(6, () => ({ currentTime: 10, bufferedAhead: 4 }));

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 5000), {
        kind: 'buffered-freeze',
        reason: 'buffered-freeze',
    });
});

test('buffered-freeze は 4 秒未満の観測では判定しない (検知は窓の 4〜5 秒)', () => {
    const samples = series(4, () => ({ currentTime: 10, bufferedAhead: 4 }));

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 3000), { kind: 'none', reason: null });
});

test('前方バッファが 1 秒以下で止まるのは buffer-underrun (従来の判定) になる', () => {
    const samples = series(6, () => ({ currentTime: 10, bufferedAhead: 0.5 }));

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 5000), { kind: 'buffer-underrun', reason: 'no-progress' });
});

test('バッファ 1.0〜1.5 秒の無進行は buffer-underrun にも buffered-freeze にもしない', () => {
    const samples = series(6, () => ({ currentTime: 10, bufferedAhead: 1.2 }));

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 5000), { kind: 'none', reason: null });
});

test('低バッファの waiting が 3 回なら従来どおり buffer-underrun (repeated-waiting) になる', () => {
    const samples = [
        point(1000, { currentTime: 10, bufferedAhead: 0.4, event: 'waiting' }),
        point(11000, { currentTime: 10.1, bufferedAhead: 0.3, event: 'waiting' }),
        point(21000, { currentTime: 10.2, bufferedAhead: 0.2, event: 'waiting' }),
    ];

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 21000), {
        kind: 'buffer-underrun',
        reason: 'repeated-waiting',
    });
});

test('連続した映像の後 currentTime は進むが表示フレーム数が 5 秒増えないと video-frozen になる', () => {
    const samples = series(11, sec => ({ currentTime: 10 + sec, presentedFrames: 800 + Math.min(sec, 5) * 30 }));

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 10000), { kind: 'video-frozen', reason: 'video-frozen' });
});

test('復号フレーム数だけ止まっている場合も video-frozen になる', () => {
    const samples = series(11, sec => ({ currentTime: 10 + sec, totalVideoFrames: 1000 + Math.min(sec, 5) * 30 }));

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 10000), { kind: 'video-frozen', reason: 'video-frozen' });
});

test('静止フレームや直前の fps が 5 以下なら映像停止にしない', () => {
    for (const fps of [0, 5]) {
        const samples = series(11, sec => ({ currentTime: 10 + sec, presentedFrames: 800 + Math.min(sec, 5) * fps }));
        assert.equal(classifyPlaybackFreeze(samples, T0 + 10000).kind, 'none');
    }
});

test('直前の観測が不足、または停止窓と別の計数器しか進んでいなければ判定しない', () => {
    const insufficient = series(6, sec => ({ currentTime: 10 + sec, presentedFrames: 800 }));
    assert.equal(classifyPlaybackFreeze(insufficient, T0 + 5000).kind, 'none');
    const differentCounters = series(11, sec => ({
        currentTime: 10 + sec,
        presentedFrames: sec < 5 ? null : 800,
        totalVideoFrames: sec < 5 ? 1000 + sec * 30 : null,
    }));
    assert.equal(classifyPlaybackFreeze(differentCounters, T0 + 10000).kind, 'none');
});

test('不連続バッファは現在位置を含む範囲だけを前方バッファとし、穴なら 0 秒', () => {
    const ranges = { length: 2, start: i => [0, 20][i], end: i => [5, 30][i] };
    assert.equal(getPlaybackBufferedAhead(ranges, 4), 1);
    assert.equal(getPlaybackBufferedAhead(ranges, 10), 0);
    assert.equal(getPlaybackBufferedAhead(ranges, 20), 10);
    assert.equal(getPlaybackBufferedAhead({ length: 0 }, 0), 0);
    assert.equal(getPlaybackBufferedAhead({ length: 1, start() { throw new Error(); } }, 0), null);
});

test('高頻度 timeupdate でも必要な 10 秒の履歴を保ち waiting は失わない', () => {
    let samples = [];
    for (let ms = 0; ms <= 10_000; ms += 25) {
        samples = appendPlaybackFreezeSample(samples, point(ms, {
            currentTime: 10 + ms / 1000,
            presentedFrames: 800 + Math.min(ms / 1000, 5) * 30,
            event: ms === 2500 ? 'waiting' : 'timeupdate',
        }));
    }
    assert.ok(samples.length < 90);
    assert.ok(samples.some(sample => sample.event === 'waiting'));
    assert.equal(classifyPlaybackFreeze(samples, T0 + 10000).kind, 'video-frozen');
});

test('表示フレーム数が増えていれば video-frozen にしない (通常再生)', () => {
    const samples = series(6, sec => ({
        currentTime: 10 + sec,
        presentedFrames: 800 + sec * 30,
        totalVideoFrames: 1000 + sec * 30,
    }));

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 5000), { kind: 'none', reason: null });
});

test('表示が止まっても復号フレーム数が増えていれば判定しない (画面外描画の停止と区別できないため)', () => {
    const samples = series(6, sec => ({
        currentTime: 10 + sec,
        presentedFrames: 800,
        totalVideoFrames: 1000 + sec * 30,
    }));

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 5000), { kind: 'none', reason: null });
});

test('フレーム数を取得できない (両方 null) ときは video-frozen を判定しない', () => {
    const samples = series(6, sec => ({ currentTime: 10 + sec, presentedFrames: null, totalVideoFrames: null }));

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 5000), { kind: 'none', reason: null });
});

test('音声のみ再生 (映像トラック無し) は、フレーム数が止まっていても video-frozen にしない', () => {
    const samples = series(6, sec => ({
        currentTime: 10 + sec,
        hasVideoTrack: false,
        presentedFrames: 0,
        totalVideoFrames: 0,
    }));

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 5000), { kind: 'none', reason: null });
});

test('currentTime の進みが窓の半分に届かないときは video-frozen にしない', () => {
    const samples = series(6, () => ({ currentTime: 10.1, presentedFrames: 800 }));

    // 進んでいないので buffered-freeze の判定になる (video-frozen ではない)
    assert.equal(classifyPlaybackFreeze(samples, T0 + 5000).kind, 'buffered-freeze');

    const slow = series(6, sec => ({ currentTime: 10 + sec * 0.4, presentedFrames: 800 }));
    assert.deepEqual(classifyPlaybackFreeze(slow, T0 + 5000), { kind: 'none', reason: null });
});

test('一時停止中は、currentTime が止まっていても停止と判定しない', () => {
    const samples = series(6, sec => ({ currentTime: 10, paused: sec === 3 }));

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 5000), { kind: 'none', reason: null });
});

test('シーク中の観測があれば停止と判定しない', () => {
    const samples = series(6, sec => ({ currentTime: 10, seeking: sec === 2 }));

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 5000), { kind: 'none', reason: null });
});

test('タブ非表示中の観測があれば停止と判定しない', () => {
    const samples = series(6, sec => ({ currentTime: 10, hidden: sec >= 1 }));

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 5000), { kind: 'none', reason: null });
});

test('readyState が 2 未満 (データ準備中) なら停止と判定しない', () => {
    const samples = series(6, () => ({ currentTime: 10, readyState: 1 }));

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 5000), { kind: 'none', reason: null });
});

test('正常に進んでいる再生は停止と判定しない', () => {
    const samples = series(6, sec => ({
        currentTime: 10 + sec,
        presentedFrames: 800 + sec * 30,
        totalVideoFrames: 800 + sec * 30,
    }));

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 5000), { kind: 'none', reason: null });
});

test('観測が 5 秒の窓を覆っていない (先頭が古すぎる / 末尾が古すぎる) ときは判定しない', () => {
    const late = [point(3000, { currentTime: 10 }), point(4000, { currentTime: 10 }), point(5000, { currentTime: 10 })];
    assert.deepEqual(classifyPlaybackFreeze(late, T0 + 5000), { kind: 'none', reason: null });

    const stale = series(3, () => ({ currentTime: 10 }));
    assert.deepEqual(classifyPlaybackFreeze(stale, T0 + 8000), { kind: 'none', reason: null });
});

test('未来の観測は判定に使わない', () => {
    const samples = [
        ...series(3, () => ({ currentTime: 10 })),
        point(9000, { currentTime: 10 }),
        point(10000, { currentTime: 10 }),
    ];

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 3000), { kind: 'none', reason: null });
});

test('窓の長さは options で変えられる', () => {
    const samples = series(4, () => ({ currentTime: 10 }));

    assert.deepEqual(classifyPlaybackFreeze(samples, T0 + 3000, { freezeWindowMs: 3000 }), {
        kind: 'buffered-freeze',
        reason: 'buffered-freeze',
    });
});
