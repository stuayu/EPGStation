const test = require('node:test');
const assert = require('node:assert/strict');
const {
    computeLShapeCropTrim,
    computeLShapeCropGeometry,
    buildLShapeCropTransform,
    resolveLShapeCropTransform,
    isLShapeCropRatio,
    isLShapeCropDirection,
    nextLShapeCropRatio,
    nextLShapeCropDirection,
    L_SHAPE_CROP_RATIOS,
    DEFAULT_L_SHAPE_CROP_RATIO,
    DEFAULT_L_SHAPE_CROP_DIRECTION,
} = require('../../dist/util/LShapeCropUtil');

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('左と下の向きは左と下だけに割合を当てる', () => {
    assert.deepEqual(computeLShapeCropTrim(0.1, 'left-bottom'), { left: 0.1, right: 0, top: 0, bottom: 0.1 });
});

test('右と上の向きは右と上だけに割合を当てる', () => {
    assert.deepEqual(computeLShapeCropTrim(0.15, 'right-top'), { left: 0, right: 0.15, top: 0.15, bottom: 0 });
});

test('左と上・右と下の向きも対応する辺だけを切る', () => {
    assert.deepEqual(computeLShapeCropTrim(0.2, 'left-top'), { left: 0.2, right: 0, top: 0.2, bottom: 0 });
    assert.deepEqual(computeLShapeCropTrim(0.2, 'right-bottom'), { left: 0, right: 0.2, top: 0, bottom: 0.2 });
});

test('切り取り後の領域は要素いっぱいに拡大され、縦横比は保たれる', () => {
    const geometry = computeLShapeCropGeometry(0.1, 'left-bottom');
    near(geometry.scale, 1 / 0.9);
    near(geometry.offsetX, 0);
    near(geometry.offsetY, 0);
    near(geometry.trimLeft, 0.1);
    near(geometry.trimTop, 0);
});

test('残した領域の左上は拡大後も要素の左上へ来て、右下は要素の右下へ来る', () => {
    const ratio = 0.25;
    for (const direction of ['left-bottom', 'left-top', 'right-bottom', 'right-top']) {
        const g = computeLShapeCropGeometry(ratio, direction);
        const trim = computeLShapeCropTrim(ratio, direction);
        // 要素座標の点 p を変換後の座標へ写す: (p - trim) * scale + offset
        const map = (p, trimStart) => (p - trimStart) * g.scale + (trimStart === g.trimLeft ? g.offsetX : g.offsetY);
        near(map(g.trimLeft, g.trimLeft), g.offsetX);
        near(map(1 - trim.right, g.trimLeft), 1 - g.offsetX);
    }
});

test('割合が 0 以下、0.5 以上、有限でない値は計算しない', () => {
    assert.equal(computeLShapeCropGeometry(0, 'left-bottom'), null);
    assert.equal(computeLShapeCropGeometry(-0.1, 'left-bottom'), null);
    assert.equal(computeLShapeCropGeometry(0.5, 'left-bottom'), null);
    assert.equal(computeLShapeCropGeometry(Number.NaN, 'left-bottom'), null);
});

test('変換文字列は translate → scale → translate の順で、単位は要素の幅・高さに対する %', () => {
    const g = computeLShapeCropGeometry(0.1, 'left-bottom');
    assert.equal(buildLShapeCropTransform(g), 'translate(0%, 0%) scale(1.111111) translate(-10%, 0%)');
});

test('右と上の変換文字列は右と上の切り落としを反映する', () => {
    const g = computeLShapeCropGeometry(0.2, 'right-top');
    assert.equal(buildLShapeCropTransform(g), 'translate(0%, 0%) scale(1.25) translate(0%, -20%)');
});

test('無効のときは何も当てない (null)', () => {
    assert.equal(resolveLShapeCropTransform({ enabled: false, ratio: 0.1, direction: 'left-bottom' }), null);
});

test('有効で計算できるときは変換文字列を返す', () => {
    assert.equal(
        resolveLShapeCropTransform({ enabled: true, ratio: 0.1, direction: 'left-bottom' }),
        'translate(0%, 0%) scale(1.111111) translate(-10%, 0%)',
    );
});

test('保存値の検証: 選択肢の割合・向きだけを受け付ける', () => {
    assert.equal(isLShapeCropRatio(0.1), true);
    assert.equal(isLShapeCropRatio(0.12), false);
    assert.equal(isLShapeCropRatio('0.1'), false);
    assert.equal(isLShapeCropDirection('right-top'), true);
    assert.equal(isLShapeCropDirection('top'), false);
});

test('割合は選択肢を順に送り、最後は最初へ戻る。選択肢外は既定から送る', () => {
    assert.equal(nextLShapeCropRatio(L_SHAPE_CROP_RATIOS[0]), L_SHAPE_CROP_RATIOS[1]);
    assert.equal(nextLShapeCropRatio(L_SHAPE_CROP_RATIOS[L_SHAPE_CROP_RATIOS.length - 1]), L_SHAPE_CROP_RATIOS[0]);
    assert.equal(nextLShapeCropRatio(0.12), nextLShapeCropRatio(DEFAULT_L_SHAPE_CROP_RATIO));
});

test('向きは 4 通りを順に送り、最後は最初へ戻る', () => {
    assert.equal(nextLShapeCropDirection('left-bottom'), 'left-top');
    assert.equal(nextLShapeCropDirection('right-top'), 'left-bottom');
    assert.equal(nextLShapeCropDirection('bogus'), nextLShapeCropDirection(DEFAULT_L_SHAPE_CROP_DIRECTION));
});
