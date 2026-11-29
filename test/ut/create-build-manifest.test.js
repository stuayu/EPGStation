'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { expectedManifest } = require('../../scripts/ci/release-expected');

const script = path.resolve(__dirname, '../../scripts/create-build-manifest.js');
function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '-q', dir]);
    execFileSync('git', ['-C', dir, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture']);
    return dir;
}

test('従来形式の4行を維持する', t => {
    const dir = fixture(t);
    const output = path.join(dir, 'manifest.txt');
    execFileSync(process.execPath, [script, '--mirakurun-dir', dir, '--output', output]);
    const lines = fs.readFileSync(output, 'utf8').trimEnd().split('\n');
    assert.equal(lines.length, 4);
    assert.match(lines[0], /^EPGStation commit: [a-f0-9]{40}$/);
    assert.match(lines[1], /^Mirakurun revision: [a-f0-9]{40}$/);
    assert.match(lines[2], /^EPGStation package-lock.json SHA-256: [a-f0-9]{64}$/);
    assert.match(lines[3], /^EPGStation client\/package-lock.json SHA-256: [a-f0-9]{64}$/);
});

test('JSON は検証可能な値と実行ごとの値を分けアーカイブのハッシュを記録する', t => {
    const dir = fixture(t);
    const archive = path.join(dir, 'test.7z');
    const output = path.join(dir, 'manifest.json');
    fs.writeFileSync(archive, 'archive');
    execFileSync(process.execPath, [script, '--json', '--mirakurun-dir', dir, '--output', output, '--archives', archive], { env: { ...process.env, GITHUB_RUN_ID: '12345' } });
    const manifest = JSON.parse(fs.readFileSync(output, 'utf8'));
    assert.equal(manifest.schemaVersion, 1);
    assert.match(manifest.deterministic.commit, /^[a-f0-9]{40}$/);
    assert.match(manifest.deterministic.mirakurun, /^[a-f0-9]{40}$/);
    for (const key of ['os', 'arch', 'node', 'npm', 'buildConfigHash']) assert.ok(manifest.deterministic[key]);
    assert.match(manifest.deterministic.lockHashes['package-lock.json'], /^[a-f0-9]{64}$/);
    assert.match(manifest.deterministic.lockHashes['client/package-lock.json'], /^[a-f0-9]{64}$/);
    assert.ok(manifest.deterministic.toolVersions.git);
    assert.equal(manifest.deterministic.archives['test.7z'], crypto.createHash('sha256').update('archive').digest('hex'));
    assert.equal(manifest.nondeterministic.runId, '12345');
    assert.ok(!Number.isNaN(Date.parse(manifest.nondeterministic.timestamp)));
});

test('同一入力の決定的な情報は実行 ID に依存しない', t => {
    const dir = fixture(t);
    const a = path.join(dir, 'a.json');
    const b = path.join(dir, 'b.json');
    for (const [output, runId] of [[a, '1'], [b, '2']]) {
        execFileSync(process.execPath, [script, '--json', '--mirakurun-dir', dir, '--output', output], { env: { ...process.env, GITHUB_RUN_ID: runId } });
    }
    assert.deepEqual(JSON.parse(fs.readFileSync(a)).deterministic, JSON.parse(fs.readFileSync(b)).deterministic);
});

test('同じ名前のアーカイブを曖昧なまま出力しない', t => {
    const dir = fixture(t);
    const subdir = path.join(dir, 'other');
    fs.mkdirSync(subdir);
    fs.writeFileSync(path.join(dir, 'same.7z'), 'one');
    fs.writeFileSync(path.join(subdir, 'same.7z'), 'two');
    assert.throws(() => execFileSync(process.execPath, [script, '--json', '--mirakurun-dir', dir, '--output', path.join(dir, 'output'), '--archives', path.join(dir, 'same.7z'), path.join(subdir, 'same.7z')], { stdio: 'pipe' }), /Duplicate archive name/);
});

test('lock とビルド設定の hash は HEAD の blob から求め、検証側の期待値と一致する', t => {
    const dir = fixture(t);
    const output = path.join(dir, 'manifest.json');
    const archive = path.join(dir, 'EPGStation-test.7z');
    fs.writeFileSync(archive, 'archive');
    execFileSync(process.execPath, [script, '--json', '--mirakurun-dir', dir, '--output', output, '--archives', archive], { env: { ...process.env, GITHUB_RUN_ID: '' } });
    const manifest = JSON.parse(fs.readFileSync(output, 'utf8'));
    const repo = path.resolve(__dirname, '..', '..');
    const expected = expectedManifest({ repoDir: repo, sha: manifest.deterministic.commit, label: 'ubuntu-latest' });
    assert.equal(manifest.deterministic.lockHashes['package-lock.json'], expected.lockHashes['package-lock.json']);
    assert.equal(manifest.deterministic.lockHashes['client/package-lock.json'], expected.lockHashes['client/package-lock.json']);
    assert.equal(manifest.deterministic.buildConfigHash, expected.buildConfigHash);
    assert.deepEqual(Object.keys(manifest.deterministic.archives), ['EPGStation-test.7z']);
});
