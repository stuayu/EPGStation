'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveRun, matchesManifest, nodeMajorOf, REQUIRED_ARTIFACTS } = require('../../scripts/ci/artifact-resolve');
const run = { id: 1, head_sha: 'abc', event: 'push', head_branch: 'main', status: 'completed', conclusion: 'success', head_repository: { full_name: 'owner/repo' }, path: '.github/workflows/ci.yml@refs/heads/main' };
const jobs = { jobs: [{ name: 'CI Gate', conclusion: 'success', steps: [{ name: 'Check required jobs including governance and UI', conclusion: 'success' }] }] };
const artifacts = { artifacts: REQUIRED_ARTIFACTS.map(name => ({ name, expired: false })) };
const decide = (overrides = {}) => resolveRun({ run, jobs, artifacts, sha: 'abc', repository: 'owner/repo', ...overrides });

test('同一 SHA の main 成功 run・CI Gate・成果物 (release と docker digest) が揃えば候補となる', () => assert.equal(decide().reusable, true));
test('異なる SHA・fork・失敗・ci.yml 以外の workflow・gate 欠損・期限切れ・docker digest 欠損は再ビルドする', () => {
    const expired = { artifacts: artifacts.artifacts.map(x => ({ ...x, expired: true })) };
    const missingDigest = { artifacts: artifacts.artifacts.filter(x => !x.name.startsWith('docker-digest-')) };
    for (const bad of [
        { run: { ...run, head_sha: 'other' } },
        { run: { ...run, head_repository: { full_name: 'fork/repo' } } },
        { run: { ...run, conclusion: 'failure' } },
        { run: { ...run, path: '.github/workflows/release.yml' } },
        { jobs: { jobs: [] } },
        { jobs: { jobs: [{ name: 'CI Gate', conclusion: 'success' }] } },
        { artifacts: expired },
        { artifacts: missingDigest },
    ]) assert.equal(decide(bad).reusable, false, JSON.stringify(Object.keys(bad)));
});
test('node の版はメジャーだけを比べる', () => {
    assert.equal(nodeMajorOf('v24.22.1'), '24');
    assert.equal(nodeMajorOf('25.0.0'), '25');
    assert.equal(nodeMajorOf(undefined), null);
});

const expected = { commit: 'abc', mirakurun: 'rev', os: 'Linux', arch: 'X64', nodeMajor: 24, lockHashes: { 'package-lock.json': 'h1', 'client/package-lock.json': 'h2' }, buildConfigHash: 'bc' };
const manifestOf = (overrides = {}) => ({
    schemaVersion: 1,
    deterministic: { commit: 'abc', mirakurun: 'rev', os: 'Linux', arch: 'X64', node: 'v24.22.1', npm: '11.6.0', lockHashes: { 'package-lock.json': 'h1', 'client/package-lock.json': 'h2', 'Mirakurun/package-lock.json': 'h3' }, buildConfigHash: 'bc', toolVersions: { git: 'git version 2' }, archives: {}, ...overrides },
});
test('一致必須の項目が揃えば再利用でき、node の patch と npm の版の差は影響しない', () => {
    assert.equal(matchesManifest(manifestOf(), expected), true);
    assert.equal(matchesManifest(manifestOf({ node: 'v24.0.1', npm: '99.0.0', toolVersions: { git: 'other' } }), expected), true);
});
test('node のメジャー・os・arch・lock・ビルド設定・revision の不一致は再利用しない', () => {
    for (const overrides of [{ node: 'v25.0.0' }, { os: 'Windows' }, { arch: 'ARM64' }, { lockHashes: { 'package-lock.json': 'x', 'client/package-lock.json': 'h2' } }, { buildConfigHash: 'x' }, { mirakurun: 'other' }]) {
        assert.equal(matchesManifest(manifestOf(overrides), expected), false, JSON.stringify(overrides));
    }
    assert.equal(matchesManifest(manifestOf(), { ...expected, lockHashes: {} }), false);
    assert.equal(matchesManifest({ schemaVersion: 2, deterministic: manifestOf().deterministic }, expected), false);
});
