'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { scripts } = require('../../package.json');
const { compilerOptions } = require('../../tsconfig.json');

test('CI 用スクリプトは検査と修正を分離し、テストのカバレッジを維持する', () => {
    assert.doesNotMatch(scripts.lint, /--fix/);
    assert.match(scripts['lint:fix'], /--fix/);
    assert.match(scripts['format:check'], /--check/);
    assert.doesNotMatch(scripts['format:check'], /--write/);
    assert.doesNotMatch(scripts['build-server'], /\b(?:lint|format)\b/);
    assert.equal(compilerOptions.noEmitOnError, true);
    for (const suite of ['ut', 'ita', 'itb']) {
        assert.match(scripts[`test:${suite}`], new RegExp(`npm run compile && npm run test:${suite}:run`));
        assert.doesNotMatch(scripts[`test:${suite}:run`], /compile/);
    }
    assert.match(scripts['test:ut:run'], /--test-coverage-lines=80/);
});
