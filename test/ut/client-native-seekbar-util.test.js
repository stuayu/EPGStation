'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const load = relativePath => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util', relativePath), 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const loaded = { exports: {} };
    new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
    return loaded.exports;
};
const {
    isSeekable,
    resolveSeekTarget,
    resolveSeekInputMax,
    resolveDisplayPosition,
    computeProgressRatio,
    computeBufferedRatio,
    computeChapterPositions,
    computeRangeSegments,
} = load('NativeSeekBarUtil.ts');

test('総時間は有限で正の値のときだけシークできる', () => {
    assert.equal(isSeekable(0), false);
    assert.equal(isSeekable(-1), false);
    assert.equal(isSeekable(Number.NaN), false);
    assert.equal(isSeekable(Number.POSITIVE_INFINITY), false);
    assert.equal(isSeekable(3600), true);
    assert.equal(resolveSeekInputMax(0), 1);
    assert.equal(resolveSeekInputMax(Number.NaN), 1);
    assert.equal(resolveSeekInputMax(3600), 3600);
});

test('duration が 0 / NaN / Infinity / 負のときはシーク無効で、確定位置も作らない', () => {
    for (const duration of [0, Number.NaN, Number.POSITIVE_INFINITY, -5]) {
        assert.equal(resolveSeekTarget(10, duration), null, `duration=${duration}`);
        assert.equal(computeProgressRatio(10, duration), 0, `duration=${duration}`);
        assert.equal(computeBufferedRatio(10, duration), 0, `duration=${duration}`);
        assert.deepEqual(
            computeChapterPositions([{ id: 1, startAt: 10, title: null }], duration),
            [],
            `duration=${duration}`,
        );
        assert.deepEqual(computeRangeSegments([{ start: 0, end: 10 }], duration), [], `duration=${duration}`);
    }
});

test('確定位置は 0〜duration へ収め、有限でない値は送らない', () => {
    assert.equal(resolveSeekTarget(120, 100), 100);
    assert.equal(resolveSeekTarget(-3, 100), 0);
    assert.equal(resolveSeekTarget(42.5, 100), 42.5);
    assert.equal(resolveSeekTarget(Number.NaN, 100), null);
    assert.equal(resolveSeekTarget(Number.POSITIVE_INFINITY, 100), null);
});

test('ドラッグ中は保持した位置を出し、ネイティブ時計が進んでもつまみは戻らない', () => {
    // 利用者が 50 秒へドラッグしている間に、ネイティブ時計は 70 秒、71 秒と進む
    const dragging = resolveSeekTarget(50, 100);
    assert.equal(resolveDisplayPosition(dragging, 70, 100), 50);
    assert.equal(resolveDisplayPosition(dragging, 71, 100), 50);
});

test('ドラッグを離した後は確定位置を保持し、保持が無くなると親の再生位置へ戻る', () => {
    // 離した時点で 50 秒へ確定。親の再生位置がまだ古い (30 秒) 間は確定位置を出す
    const settled = resolveSeekTarget(50, 100);
    assert.equal(resolveDisplayPosition(settled, 30, 100), 50);
    // 親の位置が追いついたら保持を外し、親の値をそのまま出す
    assert.equal(resolveDisplayPosition(null, 51, 100), 51);
});

test('表示位置は保持が無いとき親の再生位置を使い、NaN は 0 として扱う', () => {
    assert.equal(resolveDisplayPosition(null, 70, 100), 70);
    assert.equal(resolveDisplayPosition(null, Number.NaN, 100), 0);
    assert.equal(resolveDisplayPosition(null, -4, 100), 0);
    assert.equal(resolveDisplayPosition(null, 130, 100), 100);
    // シークできない総時間では上限で縮めない (負だけ 0 へ)
    assert.equal(resolveDisplayPosition(null, 130, 0), 130);
    assert.equal(resolveDisplayPosition(null, -1, 0), 0);
});

test('再生済みの割合は 0〜1 に収まる', () => {
    assert.equal(computeProgressRatio(50, 100), 0.5);
    assert.equal(computeProgressRatio(-10, 100), 0);
    assert.equal(computeProgressRatio(150, 100), 1);
    assert.equal(computeProgressRatio(Number.NaN, 100), 0);
});

test('バッファ位置の割合は NaN・負・総時間超えを 0〜1 へ収める', () => {
    assert.equal(computeBufferedRatio(25, 100), 0.25);
    assert.equal(computeBufferedRatio(150, 100), 1);
    assert.equal(computeBufferedRatio(-5, 100), 0);
    assert.equal(computeBufferedRatio(Number.NaN, 100), 0);
    assert.equal(computeBufferedRatio(Number.POSITIVE_INFINITY, 100), 0);
});

test('チャプターの位置は総時間に対する割合で、先頭 0 と末尾 duration を含む', () => {
    const marks = computeChapterPositions(
        [
            { id: 1, startAt: 0, title: '本編' },
            { id: 2, startAt: 50, title: null },
            { id: 3, startAt: 100, title: 'エンディング' },
        ],
        100,
    );
    assert.deepEqual(marks, [
        { key: 1, left: 0, title: '本編' },
        { key: 2, left: 50, title: null },
        { key: 3, left: 100, title: 'エンディング' },
    ]);
});

test('チャプターは範囲外・NaN・有限でない開始位置を描かない', () => {
    const marks = computeChapterPositions(
        [
            { id: 1, startAt: -1, title: null },
            { id: 2, startAt: Number.NaN, title: null },
            { id: 3, startAt: Number.POSITIVE_INFINITY, title: null },
            { id: 4, startAt: 100.5, title: null },
            { id: 5, startAt: 20, title: 'OK' },
        ],
        100,
    );
    assert.deepEqual(marks, [{ key: 5, left: 20, title: 'OK' }]);
});

test('CM 区間は総時間の外を切り詰め、空になる区間は描かない', () => {
    const segments = computeRangeSegments(
        [
            { start: 10, end: 20 },
            { start: 90, end: 130 },
            { start: 120, end: 140 },
            { start: 30, end: 30 },
            { start: 50, end: 40 },
            { start: Number.NaN, end: 60 },
        ],
        100,
    );
    assert.equal(segments.length, 2);
    assert.equal(segments[0].left, 10);
    assert.ok(Math.abs(segments[0].width - 10) < 1e-9);
    assert.equal(segments[1].left, 90);
    assert.ok(Math.abs(segments[1].width - 10) < 1e-9);
});
