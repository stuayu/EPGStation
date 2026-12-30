'use strict';
// Release 系 UT 用の成果物 fixture。7z を実際に作り、artifact-verify と同じ形の manifest を書く。
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { NODE_MAJOR } = require('../../scripts/ci/release-expected');
const { BUILD_TARGETS, DOCKER_TARGETS, expectedManifest } = require('../../scripts/ci/release-expected');

const repoRoot = path.resolve(__dirname, '..', '..');
const sevenZip = ['7z', '7zz', '7za'].find(cmd => !spawnSync(cmd, ['i']).error);
if (!sevenZip) throw new Error('7z executable is required');

const EPG_FILES = {
    'EPGStation/dist/index.js': 'index',
    'EPGStation/client/dist/index.html': '<html></html>',
    'EPGStation/package.json': '{}',
    'EPGStation/api.yml': 'openapi: 3.0.1',
    'EPGStation/config/config.yml.template': 'x: 1',
    'EPGStation/config/config-win.yml.template': 'x: 1',
    'EPGStation/build-manifest.txt': 'manifest',
    'EPGStation/node_modules/pkg/index.js': 'module',
};
const MIRAKURUN_FILES = {
    'Mirakurun/package.json': '{}',
    'Mirakurun/node_modules/pkg/index.js': 'module',
};

function sha256(data) {
    return crypto.createHash('sha256').update(data).digest('hex');
}

function writeFiles(root, files) {
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
        fs.writeFileSync(path.join(root, name), content);
    }
}

/**
 * files を top 配下へ置いて 7z にする。
 *
 * @return {string} 作成したアーカイブのパス
 */
function makeArchive(target, name, top, files) {
    const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'release-fixture-'));
    try {
        writeFiles(staging, files);
        const archive = path.join(target, name);
        execFileSync(sevenZip, ['a', '-t7z', archive, top], { cwd: staging, stdio: 'ignore' });
        return archive;
    } finally {
        fs.rmSync(staging, { recursive: true, force: true });
    }
}

/**
 * 1 OS 分の release-<label> ディレクトリを作る。
 *
 * @param {object} option
 * @param {string} option.root 出力先 (artifact 展開先)
 * @param {string} option.label matrix の OS 名
 * @param {string} option.sha 対象 commit
 * @param {string} [option.repoDir] 期待値を計算するリポジトリ (既定はこのリポジトリ)
 * @param {(d: object) => object} [option.patch] deterministic の値を書き換える
 * @param {Record<string, string>} [option.archiveFiles] EPGStation 側の追加ファイル
 * @param {string[]} [option.omitFiles] EPGStation 側から外すファイル
 * @return {string} 作成したディレクトリ
 */
function makeRelease({ root, label, sha, repoDir = repoRoot, patch = d => d, archiveFiles = {}, omitFiles = [] }) {
    const dir = path.join(root, `release-${label}`);
    fs.mkdirSync(dir, { recursive: true });
    const epg = `EPGStation-${label}.7z`;
    const mir = `Mirakurun-${label}.7z`;
    const epgFiles = Object.fromEntries(Object.entries({ ...EPG_FILES, ...archiveFiles }).filter(([name]) => !omitFiles.includes(name)));
    makeArchive(dir, epg, 'EPGStation', epgFiles);
    makeArchive(dir, mir, 'Mirakurun', MIRAKURUN_FILES);
    const expected = expectedManifest({ repoDir, sha, label });
    const archives = Object.fromEntries([epg, mir].map(name => [name, sha256(fs.readFileSync(path.join(dir, name)))]));
    const deterministic = patch({
        ...expected,
        node: `v${NODE_MAJOR}.15.1`,
        npm: '11.6.0',
        toolVersions: { git: 'git version 2.50.0' },
        archives,
    });
    const manifest = { schemaVersion: 1, deterministic, nondeterministic: { timestamp: '2026-01-01T00:00:00.000Z', runId: null } };
    fs.writeFileSync(path.join(dir, 'build-manifest.json'), JSON.stringify(manifest));
    const lines = [...Object.entries(archives), ['build-manifest.json', sha256(fs.readFileSync(path.join(dir, 'build-manifest.json')))]];
    fs.writeFileSync(path.join(dir, 'SHA256SUMS'), lines.map(([name, hash]) => `${hash}  ${name}\n`).join(''));
    return dir;
}

/**
 * 全 OS と Docker digest の成果物を含む候補ディレクトリを作る。
 *
 * @return {string} root
 */
function makeCandidate(t, options = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-candidate-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const sha = options.sha || execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    for (const label of Object.keys(BUILD_TARGETS)) {
        makeRelease({ root, label, sha, patch: options.patch && (d => options.patch(label, d)) });
    }
    for (const target of DOCKER_TARGETS) {
        const dir = path.join(root, `docker-digest-${target}`);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'digest.txt'), `sha256:${'a'.repeat(64)}\n`);
    }
    return { root, sha };
}

module.exports = { repoRoot, sevenZip, sha256, makeArchive, makeRelease, makeCandidate, EPG_FILES, MIRAKURUN_FILES };
