'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');

const clientRequire = createRequire(path.resolve(__dirname, '../../client/package.json'));
const ts = clientRequire('typescript');
const source = fs.readFileSync(path.resolve(__dirname, '../../client/src/util/RecordedWatchIdUtil.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputText)(clientRequire, loaded, loaded.exports);
const { parsePositiveIdParam } = loaded.exports;

test('正の整数の ID は数値で返す (文字列・数値どちらも)', () => {
    assert.equal(parsePositiveIdParam('12'), 12);
    assert.equal(parsePositiveIdParam(' 3 '), 3);
    assert.equal(parsePositiveIdParam(7), 7);
    assert.equal(parsePositiveIdParam('007'), 7);
});

test('無効な videoId (数字以外・小数・0・負数・指数・空・範囲外) は null (NaN を URL へ流さない)', () => {
    for (const value of ['abc', '1.5', '0', '-1', '1e3', 'NaN', '', '12px', '9007199254740993', undefined, null, [], {}, 0, -5, 1.5, NaN, Infinity]) {
        assert.equal(parsePositiveIdParam(value), null, String(value));
    }
});
