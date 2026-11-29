'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { verifyArtifact, isForbiddenPath } = require('../../scripts/ci/artifact-verify');
const { makeRelease, repoRoot } = require('./release-fixture');
const { execFileSync } = require('node:child_process');

const sha = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
function fixture(t, options = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-verify-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const dir = makeRelease({ root, label: 'ubuntu-latest', sha, ...options });
    return { dir, manifestPath: path.join(dir, 'build-manifest.json'), sumsPath: path.join(dir, 'SHA256SUMS') };
}

test('正しい manifest・SHA256SUMS・配布物を受け入れる', t => {
    const { dir } = fixture(t);
    assert.equal(verifyArtifact(dir), true);
});
test('アーカイブの変更は checksum 不一致として拒否する', t => {
    const { dir } = fixture(t);
    fs.appendFileSync(path.join(dir, 'EPGStation-ubuntu-latest.7z'), 'changed');
    assert.throws(() => verifyArtifact(dir), /checksum/i);
});
test('禁止物を階層に応じて判定する', () => {
    for (const value of ['EPGStation/.git/config', 'EPGStation/config/config.yml', 'EPGStation/data/x', 'EPGStation/logs/a.log', 'EPGStation/recorded/a.ts', 'a/key.pem', 'a/.env', 'EPGStation/client/node_modules/x/index.js', 'a/data/file']) {
        assert.equal(isForbiddenPath(value), true, value);
    }
    for (const value of ['EPGStation/config/config.yml.template', 'EPGStation/config/config-win.yml.template', 'EPGStation/node_modules/pkg/data/x.json', 'EPGStation/node_modules/pkg/test/key.pem', 'EPGStation/node_modules/pkg/.env', 'EPGStation/client/dist/index.html']) {
        assert.equal(isForbiddenPath(value), false, value);
    }
});
test('アーカイブ内の禁止物 (.env・client/node_modules) を検出する', t => {
    for (const file of ['EPGStation/.env', 'EPGStation/client/node_modules/x/index.js']) {
        const { dir } = fixture(t, { archiveFiles: { [file]: 'secret' } });
        assert.throws(() => verifyArtifact(dir), /forbidden/i, file);
    }
});
test('node_modules 内の data や pem は配布物として許容する', t => {
    const { dir } = fixture(t, { archiveFiles: { 'EPGStation/node_modules/pkg/data/x.json': '{}', 'EPGStation/node_modules/pkg/test/key.pem': 'pem' } });
    assert.equal(verifyArtifact(dir), true);
});
test('実行に必要な配布物 (dist・client/dist・node_modules・テンプレート・build-manifest.txt) が欠けたら拒否する', t => {
    for (const file of ['EPGStation/dist/index.js', 'EPGStation/client/dist/index.html', 'EPGStation/api.yml', 'EPGStation/config/config.yml.template', 'EPGStation/build-manifest.txt']) {
        const { dir } = fixture(t, { omitFiles: [file] });
        assert.throws(() => verifyArtifact(dir), /Missing distribution entry/, file);
    }
    const { dir } = fixture(t, { omitFiles: ['EPGStation/node_modules/pkg/index.js'] });
    assert.throws(() => verifyArtifact(dir), /Missing distribution directory/);
});
test('欠損や重複するチェックサムを拒否する', t => {
    const { dir, sumsPath } = fixture(t);
    const original = fs.readFileSync(sumsPath, 'utf8');
    fs.writeFileSync(sumsPath, original + original);
    assert.throws(() => verifyArtifact(dir), /duplicate/i);
    fs.writeFileSync(sumsPath, '');
    assert.throws(() => verifyArtifact(dir), /checksum/i);
});
test('manifest の版・必須情報・二種類のアーカイブが欠ければ拒否する', t => {
    const { dir, manifestPath } = fixture(t);
    const original = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    for (const mutate of [m => { m.schemaVersion = 2; }, m => { delete m.deterministic.commit; }, m => { delete m.deterministic.archives['Mirakurun-ubuntu-latest.7z']; }]) {
        const broken = JSON.parse(JSON.stringify(original));
        mutate(broken);
        fs.writeFileSync(manifestPath, JSON.stringify(broken));
        assert.throws(() => verifyArtifact(dir));
    }
});
