#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync, execSync } = require('child_process');
const { buildConfigHash, readCommitted, sha256 } = require('./ci/release-expected');

const args = process.argv.slice(2);
const outputIndex = args.indexOf('--output');
const mirakurunIndex = args.indexOf('--mirakurun-dir');
const json = args.includes('--json');
const outputPath = outputIndex >= 0 ? args[outputIndex + 1] : json ? 'build-manifest.json' : 'build-manifest.txt';
const mirakurunDir = mirakurunIndex >= 0 ? args[mirakurunIndex + 1] : path.join('..', 'Mirakurun');

if (!outputPath || !mirakurunDir) {
    throw new Error('Usage: create-build-manifest.js [--output path] [--mirakurun-dir path]');
}

/**
 * 指定した Git リポジトリの HEAD を取得する。
 *
 * @param {string} repositoryPath リポジトリのパス
 * @return {string} commit SHA
 */
function getRevision(repositoryPath) {
    return execFileSync('git', ['-C', repositoryPath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}

/**
 * lockfile の SHA-256 を取得する。
 *
 * @param {string} lockfilePath lockfile のパス
 * @return {string} SHA-256
 */
function getFileHash(lockfilePath) {
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(lockfilePath, 'r');
    try {
        const buffer = Buffer.allocUnsafe(1024 * 1024);
        let bytes;
        while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, bytes));
    } finally {
        fs.closeSync(fd);
    }
    return hash.digest('hex');
}

const repositoryPath = path.resolve(__dirname, '..');
const commit = getRevision(repositoryPath);
const mirakurun = getRevision(path.resolve(repositoryPath, mirakurunDir));
// lock とビルド設定は HEAD の blob から求める。作業ツリーの改行変換 (Windows) で値が変わらず、
// 検証側 (release-expected.js) が tree から計算する値と同じになる。
const lockHashes = {
    'package-lock.json': sha256(readCommitted(repositoryPath, 'HEAD', 'package-lock.json')),
    'client/package-lock.json': sha256(readCommitted(repositoryPath, 'HEAD', 'client/package-lock.json')),
};

if (json) {
    const mirakurunLock = path.resolve(repositoryPath, mirakurunDir, 'package-lock.json');
    if (fs.existsSync(mirakurunLock)) lockHashes['Mirakurun/package-lock.json'] = getFileHash(mirakurunLock);
    const archiveIndex = args.indexOf('--archives');
    const archivePaths = archiveIndex < 0 ? [] : args.slice(archiveIndex + 1).slice(0, (() => {
        const next = args.slice(archiveIndex + 1).findIndex(arg => arg.startsWith('--'));
        return next < 0 ? undefined : next;
    })());
    if (archiveIndex >= 0 && archivePaths.length === 0) throw new Error('--archives requires at least one path');
    const archives = {};
    for (const archivePath of archivePaths) {
        const name = path.basename(archivePath);
        if (Object.hasOwn(archives, name)) throw new Error(`Duplicate archive name: ${name}`);
        archives[name] = getFileHash(path.resolve(repositoryPath, archivePath));
    }
    const manifest = {
        schemaVersion: 1,
        deterministic: {
            commit, mirakurun,
            os: process.env.RUNNER_OS || process.platform,
            arch: process.env.RUNNER_ARCH || process.arch,
            node: process.version,
            npm: execSync('npm --version', { encoding: 'utf8' }).trim(),
            lockHashes,
            buildConfigHash: buildConfigHash(name => readCommitted(repositoryPath, 'HEAD', name)),
            toolVersions: { git: execFileSync('git', ['--version'], { encoding: 'utf8' }).trim() },
            archives,
        },
        nondeterministic: { timestamp: new Date().toISOString(), runId: process.env.GITHUB_RUN_ID || null },
    };
    fs.writeFileSync(path.resolve(repositoryPath, outputPath), `${JSON.stringify(manifest, null, 2)}\n`);
    process.exit(0);
}

const manifest = [
    `EPGStation commit: ${commit}`,
    `Mirakurun revision: ${mirakurun}`,
    `EPGStation package-lock.json SHA-256: ${lockHashes['package-lock.json']}`,
    `EPGStation client/package-lock.json SHA-256: ${lockHashes['client/package-lock.json']}`,
    '',
].join('\n');

fs.writeFileSync(path.resolve(repositoryPath, outputPath), manifest);
