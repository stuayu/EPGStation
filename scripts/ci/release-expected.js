'use strict';
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

// _build.yml の matrix と .github/actions/node-install (node-version: 24.x) が固定する値。
// 期待値はここだけで持つ。runner image の更新で変わりうる node / npm の patch は含めない (記録のみ)。
const BUILD_TARGETS = Object.freeze({
    'ubuntu-latest': Object.freeze({ os: 'Linux', arch: 'X64' }),
    'windows-latest': Object.freeze({ os: 'Windows', arch: 'X64' }),
    'macOS-latest': Object.freeze({ os: 'macOS', arch: 'ARM64' }),
});
const NODE_MAJOR = 24;
// Mirakurun の lock は .github/mirakurun-revision で決まるため、ここでは EPGStation 側の 2 つだけを扱う。
const LOCK_FILES = Object.freeze(['package-lock.json', 'client/package-lock.json']);
const BUILD_CONFIG_FILES = Object.freeze(['.npmrc', 'package.json', 'client/package.json', 'tsconfig.json', 'client/tsconfig.json']);
const DOCKER_TARGETS = Object.freeze(['debian-amd64', 'debian-arm64', 'alpine-amd64', 'alpine-arm64']);

/**
 * データの SHA-256 (16 進) を返す。
 *
 * @param {Buffer|string} data
 * @return {string}
 */
function sha256(data) {
    return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * ビルド設定 hash を計算する。ファイル名・長さ・内容を順に入れ、名前の付け替えで衝突しないようにする。
 *
 * @param {(name: string) => Buffer} read 相対パスからファイル内容を返す関数
 * @return {string}
 */
function buildConfigHash(read) {
    const hash = crypto.createHash('sha256');
    for (const name of BUILD_CONFIG_FILES) {
        const data = read(name);
        hash.update(`${name}\0${data.length}\0`);
        hash.update(data);
    }
    return hash.digest('hex');
}

/**
 * コミットに記録された内容 (blob) を読む。作業ツリーの改行変換 (Windows の autocrlf 等) の影響を受けない。
 *
 * @param {string} repoDir リポジトリのパス
 * @param {string} rev コミット SHA または HEAD
 * @param {string} file リポジトリ相対パス
 * @return {Buffer}
 */
function readCommitted(repoDir, rev, file) {
    return execFileSync('git', ['-C', repoDir, 'show', `${rev}:${file}`], { maxBuffer: 64 * 1024 * 1024 });
}

/**
 * 対象 commit と OS 名から、manifest の期待値を tree だけで求める。
 * build-manifest.json の一致判定 (artifact-resolve.matchesManifest) の入力になる。
 *
 * @param {{ repoDir: string, sha: string, label: string }} option label は matrix の OS 名
 * @return {{ commit: string, mirakurun: string, os: string, arch: string, nodeMajor: number, lockHashes: Record<string, string>, buildConfigHash: string }}
 */
function expectedManifest({ repoDir, sha, label }) {
    const target = BUILD_TARGETS[label];
    if (!target) throw new Error(`Unknown build target: ${label}`);
    const read = file => readCommitted(repoDir, sha, file);
    return {
        commit: sha,
        mirakurun: read('.github/mirakurun-revision').toString('utf8').trim(),
        os: target.os,
        arch: target.arch,
        nodeMajor: NODE_MAJOR,
        lockHashes: Object.fromEntries(LOCK_FILES.map(file => [file, sha256(read(file))])),
        buildConfigHash: buildConfigHash(read),
    };
}

module.exports = {
    BUILD_TARGETS,
    NODE_MAJOR,
    LOCK_FILES,
    BUILD_CONFIG_FILES,
    DOCKER_TARGETS,
    sha256,
    buildConfigHash,
    readCommitted,
    expectedManifest,
};
