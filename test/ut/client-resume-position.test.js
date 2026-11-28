'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const fs = require('node:fs');

function loadTs(file) {
    const { outputText } = ts.transpileModule(fs.readFileSync(path.resolve(file), 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const mod = { exports: {} };
    new Function('module', 'exports', 'require', outputText)(mod, mod.exports, () => ({}));
    return mod.exports;
}

const M = loadTs(path.resolve(__dirname, '../../client/src/components/video/ResumePositionUtil.ts'));

test('視聴 URL の position を秒として読み、不正な値は指定なしにする', () => {
    assert.equal(M.parseRequestedPlayPosition('90'), 90);
    assert.equal(M.parseRequestedPlayPosition('12.5'), 12.5);
    assert.equal(M.parseRequestedPlayPosition('0'), 0);
    assert.equal(M.parseRequestedPlayPosition(['30', '40']), 30);
    assert.equal(M.parseRequestedPlayPosition(undefined), null);
    assert.equal(M.parseRequestedPlayPosition(null), null);
    assert.equal(M.parseRequestedPlayPosition(''), null);
    assert.equal(M.parseRequestedPlayPosition('  '), null);
    assert.equal(M.parseRequestedPlayPosition('abc'), null);
    assert.equal(M.parseRequestedPlayPosition('-5'), null);
    assert.equal(M.parseRequestedPlayPosition('Infinity'), null);
    assert.equal(M.parseRequestedPlayPosition('NaN'), null);
});

test('要求位置は長さの範囲内だけ使い、長さが不明なら無視する', () => {
    assert.equal(M.isRequestedPlayPositionInRange(0, 1800), true);
    assert.equal(M.isRequestedPlayPositionInRange(1799.9, 1800), true);
    assert.equal(M.isRequestedPlayPositionInRange(1800, 1800), false);
    assert.equal(M.isRequestedPlayPositionInRange(-1, 1800), false);
    assert.equal(M.isRequestedPlayPositionInRange(10, NaN), false);
    assert.equal(M.isRequestedPlayPositionInRange(10, 0), false);
    assert.equal(M.isRequestedPlayPositionInRange(10, Infinity), false);
});
