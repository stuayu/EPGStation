'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { decide, verifyRelease, summarize } = require('../../scripts/ci/release-reuse');
const { makeCandidate, repoRoot } = require('./release-fixture');
const { NODE_MAJOR } = require('../../scripts/ci/release-expected');
const { execFileSync } = require('node:child_process');

const sha = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

test('期待値と一致する候補は再利用し、node の patch と npm の版は記録だけにする', t => {
    const { root } = makeCandidate(t, { patch: (label, d) => ({ ...d, node: `v${NODE_MAJOR}.0.5`, npm: '9.0.0' }) });
    const result = decide({ root, sha, repoDir: repoRoot });
    assert.equal(result.reusable, true);
    assert.equal(result.records['ubuntu-latest'].npm, '9.0.0');
    assert.equal(result.records['ubuntu-latest'].node, `v${NODE_MAJOR}.0.5`);
    assert.match(summarize(result), /Reusable: true/);
});
test('node のメジャー違いは条件不一致として再ビルドにする (失敗ではない)', t => {
    const { root } = makeCandidate(t, { patch: (label, d) => (label === 'windows-latest' ? { ...d, node: 'v25.0.0' } : d) });
    const result = decide({ root, sha, repoDir: repoRoot });
    assert.equal(result.reusable, false);
    assert.match(result.reason, /condition mismatch: windows-latest/);
});
test('lock・ビルド設定 hash・arch の不一致は再ビルドにする', t => {
    for (const patch of [d => ({ ...d, lockHashes: { ...d.lockHashes, 'package-lock.json': 'f'.repeat(64) } }), d => ({ ...d, buildConfigHash: 'f'.repeat(64) }), d => ({ ...d, arch: 'X64-other' })]) {
        const { root } = makeCandidate(t, { patch: (label, d) => (label === 'macOS-latest' ? patch(d) : d) });
        assert.equal(decide({ root, sha, repoDir: repoRoot }).reusable, false);
    }
});
test('アーカイブの改変はチェックサム不一致として失敗にする', t => {
    const { root } = makeCandidate(t);
    fs.appendFileSync(path.join(root, 'release-ubuntu-latest', 'EPGStation-ubuntu-latest.7z'), 'changed');
    assert.throws(() => decide({ root, sha, repoDir: repoRoot }), /Checksum mismatch/);
});
test('manifest の commit が対象と違うものは改竄の疑いとして失敗にする', t => {
    const { root } = makeCandidate(t, { patch: (label, d) => (label === 'ubuntu-latest' ? { ...d, commit: 'b'.repeat(40) } : d) });
    assert.throws(() => decide({ root, sha, repoDir: repoRoot }), /commit differs/);
});
test('Docker digest の形式不正と欠損は失敗にする', t => {
    const { root } = makeCandidate(t);
    fs.writeFileSync(path.join(root, 'docker-digest-alpine-arm64', 'digest.txt'), 'not-a-digest');
    assert.throws(() => decide({ root, sha, repoDir: repoRoot }), /Invalid docker digest/);
    fs.rmSync(path.join(root, 'docker-digest-alpine-arm64'), { recursive: true });
    assert.throws(() => decide({ root, sha, repoDir: repoRoot }), /Missing docker digest/);
});
test('OS の成果物が欠けていれば再ビルドにする', t => {
    const { root } = makeCandidate(t);
    fs.rmSync(path.join(root, 'release-windows-latest'), { recursive: true });
    assert.deepEqual(decide({ root, sha, repoDir: repoRoot }).reason, 'missing artifact: release-windows-latest');
});
test('再ビルドした成果物は期待値と完全一致しなければ verify で失敗する', t => {
    const { root } = makeCandidate(t, { patch: (label, d) => ({ ...d, node: 'v25.1.0' }) });
    assert.throws(() => verifyRelease({ dir: path.join(root, 'release-ubuntu-latest'), label: 'ubuntu-latest', sha, repoDir: repoRoot }), /does not match/);
    const ok = makeCandidate(t);
    assert.equal(verifyRelease({ dir: path.join(ok.root, 'release-ubuntu-latest'), label: 'ubuntu-latest', sha, repoDir: repoRoot }).npm, '11.6.0');
});
