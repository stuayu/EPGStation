'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { BUILD_TARGETS, NODE_MAJOR, expectedManifest, sha256 } = require('../../scripts/ci/release-expected');

const repo = path.resolve(__dirname, '..', '..');
const sha = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

test('期待値は対象 commit の tree から求め、作業ツリーの未コミット変更に依存しない', () => {
    const expected = expectedManifest({ repoDir: repo, sha, label: 'ubuntu-latest' });
    const committedLock = execFileSync('git', ['-C', repo, 'show', `${sha}:package-lock.json`]);
    assert.equal(expected.lockHashes['package-lock.json'], sha256(committedLock));
    assert.equal(expected.commit, sha);
    assert.match(expected.mirakurun, /^[a-f0-9]{40}$/);
    assert.deepEqual({ os: expected.os, arch: expected.arch, nodeMajor: expected.nodeMajor }, { os: 'Linux', arch: 'X64', nodeMajor: NODE_MAJOR });
});
test('未知の OS 名は期待値を作らない', () => {
    assert.throws(() => expectedManifest({ repoDir: repo, sha, label: 'freebsd' }), /Unknown build target/);
});
test('期待値の OS・arch は _build.yml の matrix と一致する', () => {
    const yaml = fs.readFileSync(path.join(repo, '.github/workflows/_build.yml'), 'utf8');
    const pairs = [...yaml.matchAll(/- os: (\S+)\n\s+arch: (\S+)/g)].map(m => [m[1], m[2]]);
    assert.deepEqual(pairs.sort(), Object.entries(BUILD_TARGETS).map(([os, t]) => [os, t.arch]).sort());
});
test('node メジャーは node-install の固定値と一致する', () => {
    const action = fs.readFileSync(path.join(repo, '.github/actions/node-install/action.yml'), 'utf8');
    assert.match(action, new RegExp(`node-version: ${NODE_MAJOR}\\.x`));
});
