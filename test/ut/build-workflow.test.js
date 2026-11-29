'use strict';
// _build.yml の run を実際に bash で実行し、workspace 直下の配置 (manifest・アーカイブ・SHA256SUMS) と
// artifact-verify が通ることを固定する。Windows の bash 固有の確認はここでは行えない (報告に書く)。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { verifyArtifact } = require('../../scripts/ci/artifact-verify');
const { matchesManifest, nodeMajorOf } = require('../../scripts/ci/artifact-resolve');
const { expectedManifest } = require('../../scripts/ci/release-expected');
const { repoRoot, sevenZip, EPG_FILES } = require('./release-fixture');

const workflow = fs.readFileSync(path.join(repoRoot, '.github/workflows/_build.yml'), 'utf8');

/**
 * 指定 step の run 本文を取り出す (YAML の run: | ブロックまたは単一行)。
 */
function extractRun(name) {
    const lines = workflow.split('\n');
    const start = lines.findIndex(line => line === `      - name: ${name}`);
    assert.ok(start >= 0, `step not found: ${name}`);
    const body = [];
    for (let i = start + 1; i < lines.length && !/^      - /.test(lines[i]); i++) body.push(lines[i]);
    const block = body.findIndex(line => line === '        run: |');
    if (block >= 0) {
        const out = [];
        for (let i = block + 1; i < body.length && (body[i] === '' || body[i].startsWith('          ')); i++) out.push(body[i].slice(10));
        return out.join('\n');
    }
    const single = body.find(line => line.startsWith('        run: '));
    assert.ok(single, `run not found: ${name}`);
    return single.slice('        run: '.length);
}

function git(dir, args) {
    return execFileSync('git', ['-C', dir, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], { encoding: 'utf8' }).trim();
}

function write(root, files) {
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
        fs.writeFileSync(path.join(root, name), content);
    }
}

test('_build.yml の Archive と text manifest を workspace 配置のまま実行し、artifact-verify を通す', t => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'build-workflow-'));
    t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
    const shim = path.join(workspace, 'shim');
    fs.mkdirSync(shim);
    if (sevenZip === '7z') fs.symlinkSync(execFileSync('which', ['7z'], { encoding: 'utf8' }).trim(), path.join(shim, '7z'));
    else fs.symlinkSync(execFileSync('which', [sevenZip], { encoding: 'utf8' }).trim(), path.join(shim, '7z'));

    // Mirakurun (revision となる commit を持つ別リポジトリ)
    const mirakurun = path.join(workspace, 'Mirakurun');
    write(mirakurun, { 'package.json': '{}', 'node_modules/pkg/index.js': 'm', 'package-lock.json': '{}' });
    git(mirakurun, ['init', '-q']);
    git(mirakurun, ['add', '-A']);
    git(mirakurun, ['commit', '-qm', 'mirakurun']);
    const revision = git(mirakurun, ['rev-parse', 'HEAD']);

    // EPGStation (workflow の checkout 先。text manifest は scripts/ を使うので同じものを置く)
    const epg = path.join(workspace, 'EPGStation');
    for (const name of ['package-lock.json', 'client/package-lock.json', '.npmrc', 'package.json', 'client/package.json', 'tsconfig.json', 'client/tsconfig.json']) {
        write(epg, { [name]: fs.readFileSync(path.join(repoRoot, name)) });
    }
    // EPG_FILES は EPGStation/ 接頭辞付き。リポジトリ相対に直して置く。
    write(epg, { ...Object.fromEntries(Object.entries(EPG_FILES).map(([name, content]) => [name.replace(/^EPGStation\//, ''), content])), '.github/mirakurun-revision': `${revision}\n` });
    write(epg, { 'scripts/create-build-manifest.js': fs.readFileSync(path.join(repoRoot, 'scripts/create-build-manifest.js')), 'scripts/ci/release-expected.js': fs.readFileSync(path.join(repoRoot, 'scripts/ci/release-expected.js')) });
    git(epg, ['init', '-q']);
    git(epg, ['add', '-A']);
    git(epg, ['commit', '-qm', 'epgstation']);
    const sha = git(epg, ['rev-parse', 'HEAD']);

    const env = {
        ...process.env,
        PATH: `${shim}${path.delimiter}${process.env.PATH}`,
        OS_NAME: 'ubuntu-latest',
        RUNNER_OS: 'Linux',
        RUNNER_ARCH: 'X64',
        GITHUB_OUTPUT: path.join(workspace, 'github-output.txt'),
    };
    delete env.GITHUB_RUN_ID;
    const run = (cwd, body) => {
        const result = spawnSync('bash', ['-c', `set -eo pipefail\n${body}`], { cwd, env, encoding: 'utf8' });
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    };

    // 1. text manifest (EPGStation/ 直下に作られ、この後のアーカイブへ入る)
    run(epg, extractRun('Write build manifest text'));
    assert.ok(fs.existsSync(path.join(epg, 'build-manifest.txt')));
    assert.equal(fs.readFileSync(path.join(epg, 'build-manifest.txt'), 'utf8').trimEnd().split('\n').length, 4);

    // 2. Archive (workspace 直下で実行)
    run(workspace, extractRun('Archive'));
    for (const name of ['EPGStation-ubuntu-latest.7z', 'Mirakurun-ubuntu-latest.7z', 'build-manifest.json', 'SHA256SUMS']) {
        assert.ok(fs.existsSync(path.join(workspace, name)), `${name} must be in the workspace root`);
    }
    assert.equal(fs.existsSync(path.join(epg, 'build-manifest.json')), false, 'JSON manifest must not be written inside EPGStation/');

    const manifest = JSON.parse(fs.readFileSync(path.join(workspace, 'build-manifest.json'), 'utf8'));
    assert.deepEqual(Object.keys(manifest.deterministic.archives).sort(), ['EPGStation-ubuntu-latest.7z', 'Mirakurun-ubuntu-latest.7z']);
    const sums = fs.readFileSync(path.join(workspace, 'SHA256SUMS'), 'utf8').trim().split('\n').map(line => line.split('  ')[1]);
    assert.deepEqual(sums.sort(), ['EPGStation-ubuntu-latest.7z', 'Mirakurun-ubuntu-latest.7z', 'build-manifest.json']);

    // 3. upload 対象と同じ 4 ファイルで artifact-verify
    const artifact = path.join(workspace, 'artifact');
    fs.mkdirSync(artifact);
    for (const name of ['EPGStation-ubuntu-latest.7z', 'Mirakurun-ubuntu-latest.7z', 'build-manifest.json', 'SHA256SUMS']) fs.copyFileSync(path.join(workspace, name), path.join(artifact, name));
    assert.equal(verifyArtifact(artifact), true);

    // 4. 期待値 (tree から計算) と manifest の決定的な値が一致する。node の版は記録のみなのでメジャーだけ合わせる
    const expected = expectedManifest({ repoDir: epg, sha, label: 'ubuntu-latest' });
    assert.equal(matchesManifest({ schemaVersion: 1, deterministic: manifest.deterministic }, { ...expected, nodeMajor: nodeMajorOf(manifest.deterministic.node) }), true);
});
